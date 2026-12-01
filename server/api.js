// The whole backend: one Web-standard handler, handleApi(Request, env) → Response.
// Used by server.mjs (local / self-hosted Node) and by the Vercel adapters in /api.
//
//   POST /api/login     { password, remember }      → sets session cookie
//   POST /api/logout
//   GET  /api/session                                → { authenticated, providers, notice }
//   GET  /api/models?provider=openai                 → { models, default }
//   POST /api/extract   { text, provider, model, effort }              → NDJSON stream → { resume }
//   POST /api/tailor    { master, jd, options, provider, model, effort } → NDJSON stream → { resume, warnings, keywords, notes }
import { ApiError, PROVIDERS, availableProviders, generateJSON, listModels, modelAllowed, providerNotice } from './llm.js';
import { EXTRACT_SYSTEM, LENGTHS, MASTER_SCHEMA, TAILOR_SCHEMA, TAILOR_SYSTEM, extractUserPrompt, tailorUserPrompt } from './prompts.js';
import { mergeTailored, normalizeResume } from '../public/js/resume-model.js';
import * as auth from './auth.js';

const LIMITS = { resumeText: 120_000, jd: 40_000, masterJson: 400_000, body: 600_000 };

export async function handleApi(request, env) {
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '')}`;
  try {
    const handler = ROUTES[route];
    if (!handler) return json({ error: 'Not found' }, 404);
    if (!env.APP_PASSWORD || env.APP_PASSWORD.length < 10) {
      return json({ error: 'Server not configured: set APP_PASSWORD (10+ characters) and at least one API key in the environment.', code: 'NOT_CONFIGURED' }, 503);
    }
    if (request.method === 'POST') {
      if (!(request.headers.get('content-type') || '').includes('application/json')) return json({ error: 'Expected JSON' }, 415);
      const origin = request.headers.get('origin');
      if (origin && new URL(origin).host !== (request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host)) {
        return json({ error: 'Cross-origin request blocked' }, 403);
      }
    }
    if (!PUBLIC_ROUTES.has(route) && !(await auth.verifySession(auth.readSessionCookie(request), env))) {
      return json({ error: 'Not signed in', code: 'AUTH' }, 401);
    }
    return await handler(request, env, url);
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 500;
    if (!(e instanceof ApiError)) console.error('[api]', route, e);
    return json({ error: e.message || 'Server error' }, status >= 400 && status < 600 ? status : 500);
  }
}

const PUBLIC_ROUTES = new Set(['POST login', 'GET session', 'POST logout']);

const ROUTES = {
  'POST login': login,
  'POST logout': logout,
  'GET session': session,
  'GET models': models,
  'POST extract': extract,
  'POST tailor': tailor,
};

// ---------------------------------------------------------------------------------------------

async function login(request, env) {
  const ip = clientIp(request);
  const locked = auth.lockedForSeconds(ip);
  if (locked) return json({ error: `Too many attempts. Try again in ${Math.ceil(locked / 60)} min.` }, 429);
  const body = await readJson(request, 4_000);
  if (!(await auth.passwordMatches(typeof body.password === 'string' ? body.password : '', env))) {
    auth.recordFailure(ip);
    await new Promise((r) => setTimeout(r, 900));
    return json({ error: 'Wrong password' }, 401);
  }
  auth.clearFailures(ip);
  const remember = body.remember === true;
  const token = await auth.createSession(env, remember ? 24 * 30 : 12);
  const cookie = auth.sessionCookie(token, { secure: isHttps(request), maxAgeSeconds: remember ? 30 * 86400 : 0 });
  return json(signedIn(env), 200, { 'set-cookie': cookie });
}

function signedIn(env) {
  return { authenticated: true, providers: availableProviders(env), notice: providerNotice(env) };
}

async function logout(request) {
  return json({ authenticated: false }, 200, { 'set-cookie': auth.clearSessionCookie(isHttps(request)) });
}

async function session(request, env) {
  const ok = await auth.verifySession(auth.readSessionCookie(request), env);
  return json(ok ? signedIn(env) : { authenticated: false });
}

async function models(request, env, url) {
  const provider = checkProvider(url.searchParams.get('provider'), env);
  return json(await listModels(provider, env, request.signal));
}

async function extract(request, env) {
  const body = await readJson(request, LIMITS.body);
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (text.length < 80) throw new ApiError('The resume text is too short to process.', 400);
  if (text.length > LIMITS.resumeText) throw new ApiError(`The resume text is too long (${text.length.toLocaleString()} characters).`, 413);
  const ai = aiOptions(body, env);
  return streamJob(request, env, `extract ${ai.provider}/${ai.model}`, async ({ signal, progress }) => {
    const raw = await generateJSON({
      ...ai, env, signal, progress,
      system: EXTRACT_SYSTEM,
      user: extractUserPrompt(text),
      schema: MASTER_SCHEMA,
      schemaName: 'master_resume',
      mock: { kind: 'extract', text },
    });
    const resume = normalizeResume(raw);
    if (!resume.experience.length && !resume.education.length) throw new ApiError('Could not find any experience or education in that text.', 422);
    return { resume };
  });
}

async function tailor(request, env) {
  const body = await readJson(request, LIMITS.body);
  const jd = typeof body.jd === 'string' ? body.jd.trim() : '';
  if (jd.length < 60) throw new ApiError('Paste the full job description (it looks too short).', 400);
  if (jd.length > LIMITS.jd) throw new ApiError('The job description is too long.', 413);
  if (!body.master || typeof body.master !== 'object') throw new ApiError('Missing master resume.', 400);
  if (JSON.stringify(body.master).length > LIMITS.masterJson) throw new ApiError('The master resume is too large.', 413);
  const master = normalizeResume(body.master);
  if (!master.experience.length) throw new ApiError('Your master resume has no experience entries.', 400);
  const o = body.options || {};
  const options = {
    length: LENGTHS[o.length] ? o.length : 'standard',
    keepAllJobs: o.keepAllJobs !== false,
    includeSummary: o.includeSummary !== false,
    aiHeadline: o.aiHeadline === true,
    instructions: typeof o.instructions === 'string' ? o.instructions.slice(0, 2000) : '',
  };
  const ai = aiOptions(body, env);
  return streamJob(request, env, `tailor ${ai.provider}/${ai.model}`, async ({ signal, progress }) => {
    const raw = await generateJSON({
      ...ai, env, signal, progress,
      system: TAILOR_SYSTEM,
      user: tailorUserPrompt({ master, jd, options }),
      schema: TAILOR_SCHEMA,
      schemaName: 'tailored_resume',
      mock: { kind: 'tailor', master, jd, options },
    });
    const { resume, warnings } = mergeTailored(master, raw, options);
    return {
      resume,
      warnings,
      keywords: Array.isArray(raw.jdKeywords) ? raw.jdKeywords.filter((k) => typeof k === 'string').slice(0, 40) : [],
      notes: typeof raw.notes === 'string' ? raw.notes : '',
      target: resume.target || { company: '', title: '' },
    };
  });
}

// ---------------------------------------------------------------------------------------------

function checkProvider(id, env) {
  const ok = availableProviders(env).some((p) => p.id === id);
  if (!ok) throw new ApiError(`Provider "${id}" is not configured on the server.`, 400);
  return id;
}

function aiOptions(body, env) {
  const provider = checkProvider(body.provider, env);
  const conf = availableProviders(env).find((p) => p.id === provider);
  const model = typeof body.model === 'string' && /^[\w.:\-/@]{1,100}$/.test(body.model) ? body.model : conf.defaultModel;
  if (!modelAllowed(provider, model)) throw new ApiError(`"${model}" isn't available here: the Cursor plan only uses Composer and Grok models. Pick one in Settings.`, 400);
  const effort = PROVIDERS[provider].efforts.includes(body.effort) ? body.effort : '';
  return { provider, model, effort };
}

/** Runs a long LLM job and streams NDJSON lines: progress…, ping…, then result | error. */
function streamJob(request, env, label, run) {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  const timeoutMs = Number(env.LLM_TIMEOUT_MS) || 285_000; // stays under Vercel's 300 s limit
  const signals = [abort.signal, AbortSignal.timeout(timeoutMs)];
  if (request.signal) signals.push(request.signal);
  const signal = AbortSignal.any(signals);
  const started = Date.now();
  let closed = false;
  let controller;
  let ping;
  let lastWriting = 0;
  const send = (obj) => {
    if (closed) return;
    try { controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`)); } catch { closed = true; }
  };
  const progress = (p) => {
    if (p.phase === 'writing') {
      const now = Date.now();
      if (now - lastWriting < 250) return;
      lastWriting = now;
    }
    send({ type: 'progress', ...p });
  };
  const stream = new ReadableStream({
    start(c) {
      controller = c;
      send({ type: 'progress', phase: 'starting' });
      ping = setInterval(() => send({ type: 'ping' }), 8000);
      Promise.resolve()
        .then(() => run({ signal, progress }))
        .then((data) => {
          console.log(`[api] ${label} ok in ${((Date.now() - started) / 1000).toFixed(1)}s`);
          send({ type: 'result', data });
        })
        .catch((e) => {
          const timedOut = signal.aborted && !abort.signal.aborted && !request.signal?.aborted;
          const message = timedOut
            ? `Timed out after ${Math.round(timeoutMs / 1000)} s. Try a faster model or a lower reasoning effort.`
            : e?.message || 'Generation failed';
          console.warn(`[api] ${label} failed after ${((Date.now() - started) / 1000).toFixed(1)}s: ${message}`);
          send({ type: 'error', message, status: e?.status || 500 });
        })
        .finally(() => {
          clearInterval(ping);
          if (!closed) {
            closed = true;
            try { c.close(); } catch { /* already closed */ }
          }
        });
    },
    cancel() {
      closed = true;
      clearInterval(ping);
      abort.abort();
    },
  });
  return new Response(stream, {
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' },
  });
}

async function readJson(request, maxChars) {
  const text = await request.text();
  if (text.length > maxChars) throw new ApiError('Request too large.', 413);
  try {
    const v = JSON.parse(text || '{}');
    if (!v || typeof v !== 'object') throw new Error();
    return v;
  } catch {
    throw new ApiError('Invalid JSON body.', 400);
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

function isHttps(request) {
  return new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
}

function clientIp(request) {
  return (
    request.headers.get('x-real-ip') ||
    (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
    request.headers.get('cf-connecting-ip') ||
    'local'
  );
}
