// Cursor plan provider: sends prompts through Cursor's official SDK (@cursor/sdk), billed to the Cursor
// (now Grok Build) plan that owns CURSOR_API_KEY. The app uses it only while USE_CURSOR_PLAN is on.
//
// Each request runs a throwaway local SDK agent locked down to a plain model call: no tools (the model
// can only answer with text), an empty in-memory file tree instead of this computer's files, and no
// rules, skills or hooks from ~/.cursor. The SDK's working files go to the system temp folder and are
// deleted when the request ends, because they hold the resume text.
//
// The app's instructions go at the top of the message, not in the SDK's `systemPrompt`: Cursor enables
// custom system prompts per account on request, and an account without them only finds out after a
// failed ~20 s round trip.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ApiError } from './errors.js';

/** USE_CURSOR_PLAN=on (or 1/true/yes): every AI call uses the Cursor plan; the other provider keys are ignored. */
export function cursorPlanOn(env) {
  return /^(1|true|on|yes)$/i.test(String(env?.USE_CURSOR_PLAN ?? '').trim());
}

// Only Cursor's own models, Composer and Grok, are offered and accepted on the Cursor plan; the plan's
// other models (GPT, Claude, Gemini, …) are hidden and refused. public/js/views/components.js mirrors this.
const ALLOWED_MODELS = /^(composer|grok)-/i;
export const cursorModelAllowed = (id) => ALLOWED_MODELS.test(String(id || ''));

const ROOT = path.join(os.tmpdir(), 'resume-tailor-cursor');
let loader = () => import('@cursor/sdk');
let sdkPromise = null;
let catalog = null; // Promise<Map<model id, catalog entry>>

/** For tests: swap in a fake SDK. */
export function setCursorSdkLoader(fn) {
  loader = fn;
  sdkPromise = null;
  catalog = null;
}

function loadSdk() {
  // The SDK writes transcripts under CURSOR_DATA_DIR (default ~/.cursor); keep ours in the temp folder.
  process.env.CURSOR_DATA_DIR ||= path.join(ROOT, 'data');
  sdkPromise ||= loader().catch((e) => {
    sdkPromise = null;
    const missing = /cannot find (package|module)/i.test(e?.message || '');
    throw new ApiError(missing ? 'The Cursor SDK is not installed on the server. Run "npm install" there and restart.' : `Could not load the Cursor SDK: ${e?.message}`, 500);
  });
  return sdkPromise;
}

/** The plan's Composer and Grok model ids, in Cursor's order. */
export async function cursorModels(key) {
  const { Cursor } = await loadSdk();
  let list;
  try {
    list = await Cursor.models.list({ apiKey: key });
  } catch (e) {
    throw toApiError(e);
  }
  catalog = Promise.resolve(toCatalog(list));
  return [...new Set((list || []).map((m) => m?.id).filter((id) => typeof id === 'string' && cursorModelAllowed(id)))];
}

const toCatalog = (list) => new Map((list || []).filter((m) => m?.id).map((m) => [m.id, m]));

/**
 * The model at its standard speed. Cursor's default variant is often "Fast", which bills the plan 2–6x
 * more per token and was not faster for a tailoring run (Composer 2.5: 40 s fast vs 41 s standard).
 */
async function modelSelection(sdk, key, model) {
  try {
    catalog ||= sdk.Cursor.models.list({ apiKey: key }).then(toCatalog);
    const fast = (await catalog).get(model)?.parameters?.find((p) => p.id === 'fast');
    if (fast?.values?.some((v) => v.value === 'false')) return { id: model, params: [{ id: 'fast', value: 'false' }] };
  } catch {
    catalog = null; // no catalog: let Cursor pick the variant
  }
  return { id: model };
}

/** One prompt → the model's text reply. `user` must already ask for JSON (there is no JSON-schema mode). */
export async function cursorGenerate({ key, model, system, user, signal, progress }) {
  if (!cursorModelAllowed(model)) throw new ApiError(`"${model}" isn't available here: the Cursor plan only uses Composer and Grok models. Pick one in Settings.`, 400);
  const sdk = await loadSdk();
  await fs.mkdir(ROOT, { recursive: true });
  const dir = await fs.mkdtemp(path.join(ROOT, 'run-'));
  try {
    return await runAgent({ sdk, key, model, message: `${system}\n\n${user}`, dir, signal, progress });
  } finally {
    await removeRunFiles(dir);
  }
}

async function runAgent({ sdk, key, model, message, dir, signal, progress }) {
  let agent;
  try {
    agent = await sdk.Agent.create({
      apiKey: key,
      name: 'Resume Tailor',
      model: await modelSelection(sdk, key, model),
      tools: [], // no built-in tools: the model can only answer with text
      local: {
        cwd: dir, // where the SDK keeps this agent's state
        store: new sdk.JsonlLocalAgentStore(path.join(dir, 'store')),
        fs: sdk.emptyFs(), // the model sees no files from this computer
        settingSources: [], // no rules, skills or hooks from ~/.cursor or a project
      },
    });
  } catch (e) {
    throw toApiError(e);
  }
  let run = null;
  const cancel = () => { run?.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    let chars = 0;
    let thinking = false;
    run = await agent.send(message, {
      onDelta: ({ update }) => {
        if (update?.type === 'text-delta') {
          chars += update.text?.length || 0;
          thinking = false;
          progress?.({ phase: 'writing', chars });
        } else if (update?.type === 'thinking-delta' && !thinking) {
          thinking = true;
          progress?.({ phase: 'thinking' });
        }
      },
    });
    if (signal?.aborted) cancel();
    const result = await run.wait();
    if (signal?.aborted) throw signal.reason;
    if (result.status === 'finished') return result.result || '';
    if (result.status === 'cancelled') throw new ApiError('Cursor cancelled the request.', 503);
    throw toApiError(result.error || { message: 'the request failed' });
  } catch (e) {
    throw signal?.aborted ? (signal.reason ?? e) : toApiError(e);
  } finally {
    signal?.removeEventListener('abort', cancel);
    try { await agent[Symbol.asyncDispose](); } catch { /* already closed */ }
  }
}

/** Delete the run's folder and the transcript folder the SDK names after it. */
async function removeRunFiles(dir) {
  const slug = dir.replace(/[^a-zA-Z0-9]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  const dataDirs = new Set([process.env.CURSOR_DATA_DIR, path.join(os.homedir(), '.cursor')].filter(Boolean));
  await Promise.allSettled([dir, ...[...dataDirs].map((d) => path.join(d, 'projects', slug))]
    .map((p) => fs.rm(p, { recursive: true, force: true, maxRetries: 3 })));
}

/** SDK errors (and failed runs) → ApiError with a status the app and the retry logic understand. */
function toApiError(e) {
  if (e instanceof ApiError) return e;
  const msg = String(e?.message || e || 'unknown error').replace(/\s+/g, ' ').trim().slice(0, 400);
  const status = Number(e?.status) || 0;
  let err;
  if (status === 401 || /invalid( user)? api key|unauthenticated|unauthorized/i.test(msg)) {
    err = new ApiError(`Cursor rejected the API key. Check CURSOR_API_KEY in the server's environment variables. (${msg})`, 401);
  } else if (/usage limit|spend limit/i.test(msg)) {
    // Not temporary, so not retried: e.g. the plan's allowance for outside models is used up this month.
    err = new ApiError(`Your Cursor plan's usage limit for this model is reached. Pick another model in Settings (Composer and Grok use the plan's included usage) or raise the spend limit in your Cursor dashboard. (${msg})`, 402);
  } else if (status === 429 || /rate.?limit|resource.?exhausted/i.test(msg)) {
    err = new ApiError(`Cursor: rate limit reached (429). ${msg}`, 429);
  } else if (/model/i.test(msg) && /not found|unknown|invalid|not available|unsupported|not allowed/i.test(msg)) {
    err = new ApiError(`Cursor: ${msg}. Pick another model in Settings.`, 404);
  } else if (e?.isRetryable || status >= 500 || /network|unavailable|ECONNRESET|ETIMEDOUT/i.test(msg)) {
    err = new ApiError(`Cursor error${status ? ` ${status}` : ''}: ${msg}`, status >= 500 ? status : 503);
  } else {
    err = new ApiError(`Cursor: ${msg}`, status >= 400 && status < 500 ? status : 422);
  }
  if (e?.retryAfterMs) err.retryAfter = Math.ceil(e.retryAfterMs / 1000);
  return err;
}
