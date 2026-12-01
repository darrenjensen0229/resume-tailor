// LLM provider adapters. The OpenAI, xAI and Anthropic ones use only fetch and web streams; the Cursor
// plan one (cursor.js) uses Cursor's Node SDK. API keys come from server env vars.
import { ApiError } from './errors.js';
import { cursorGenerate, cursorModelAllowed, cursorModels, cursorPlanOn } from './cursor.js';
import { schemaHint } from './prompts.js';

export { ApiError, cursorPlanOn };

const OPENAI = 'https://api.openai.com/v1';
const XAI = 'https://api.x.ai/v1';
const ANTHROPIC = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2026-10-21';
// Models that accept Anthropic's server-side refusal fallback ("fallbacks": "default").
const ANTHROPIC_FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5-5|opus-5|sonnet-5-5)$/;

// Default model per provider: the cheapest one that still tailors well. Picked in Dec 2026 from the
// providers' price lists and side-by-side runs on the sample resume (gpt-6-luna: $0.10/$0.50 per 1M
// tokens vs $2/$10 for gpt-6.2-sol; grok-4.3: $1.25/$2.50 vs $2/$6 for grok-4.7, and ~4x faster).
// Cursor plan: composer-2.5, Cursor's own model on the plan's included usage ($0.50/$2.50 beyond it, vs
// $2/$6 for Grok 4.5–4.7); it kept every fact and tailored the sample about as well as gpt-6-luna.
// The app marks it "Recommended". A model picked in the app, or OPENAI_MODEL / XAI_MODEL / CURSOR_MODEL, wins.
export const RECOMMENDED = { openai: 'gpt-6-luna', xai: 'grok-4.3', cursor: 'composer-2.5', mock: 'mock' };

export const PROVIDERS = {
  openai: { label: 'OpenAI', keyEnv: 'OPENAI_API_KEY', modelEnv: 'OPENAI_MODEL', fallbackModel: RECOMMENDED.openai, efforts: ['minimal', 'low', 'medium', 'high'] },
  xai: { label: 'xAI Grok', keyEnv: 'XAI_API_KEY', modelEnv: 'XAI_MODEL', fallbackModel: RECOMMENDED.xai, efforts: ['low', 'high'] },
  anthropic: { label: 'Anthropic Claude', keyEnv: 'ANTHROPIC_API_KEY', modelEnv: 'ANTHROPIC_MODEL', fallbackModel: 'claude-opus-5-5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  cursor: { label: 'Cursor plan', keyEnv: 'CURSOR_API_KEY', modelEnv: 'CURSOR_MODEL', fallbackModel: RECOMMENDED.cursor, efforts: [] },
  mock: { label: 'Mock (offline test)', keyEnv: 'MOCK_LLM', modelEnv: null, fallbackModel: 'mock', efforts: [] },
};

/**
 * Providers the server can use. USE_CURSOR_PLAN is the switch between the two setups: on → only the
 * Cursor plan (the OpenAI / xAI / Anthropic keys are ignored, so nothing bills them); off → only those keys.
 */
export function availableProviders(env) {
  const cursorPlan = cursorPlanOn(env);
  return Object.entries(PROVIDERS)
    .filter(([id, p]) => {
      if (id === 'mock') return env.MOCK_LLM === '1';
      if ((id === 'cursor') !== cursorPlan) return false;
      return Boolean(env[p.keyEnv]?.trim());
    })
    .map(([id, p]) => {
      const envModel = p.modelEnv && env[p.modelEnv]?.trim();
      return {
        id,
        label: p.label,
        defaultModel: (envModel && modelAllowed(id, envModel) ? envModel : '') || p.fallbackModel,
        recommendedModel: RECOMMENDED[id] || '',
        efforts: p.efforts,
        customModels: id !== 'cursor', // whether the app may send a typed model id that isn't in the list
      };
    });
}

/** Whether `model` may be used with `provider`: the Cursor plan only takes Composer and Grok models. */
export function modelAllowed(provider, model) {
  return provider !== 'cursor' || cursorModelAllowed(model);
}

/** What to tell the user when no real provider is usable; '' when one is. */
export function providerNotice(env) {
  if (availableProviders(env).some((p) => p.id !== 'mock')) return '';
  if (cursorPlanOn(env)) return 'USE_CURSOR_PLAN is on, but CURSOR_API_KEY is not set on the server.';
  if (env.CURSOR_API_KEY?.trim()) return 'CURSOR_API_KEY is set, but USE_CURSOR_PLAN is off. Set USE_CURSOR_PLAN=on to use your Cursor plan.';
  return 'No AI provider keys are configured on the server yet.';
}

function keyFor(provider, env) {
  const p = PROVIDERS[provider];
  const key = p && env[p.keyEnv]?.trim();
  if (!key) throw new ApiError(`${p?.label || provider} is not configured on the server.`, 400);
  return key;
}

function anthropicHeaders(key, beta) {
  return {
    'x-api-key': key,
    'anthropic-version': ANTHROPIC_VERSION,
    'content-type': 'application/json',
    ...(beta ? { 'anthropic-beta': beta } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Model listing (so new models show up without code changes).

// OpenAI: version numbers are monotonic (gpt-6.2 > gpt-6.1), so rank by version, then release date.
function scoreOpenAI(id) {
  if (!/^(gpt-|o\d|chatgpt-)/.test(id)) return null;
  if (/(audio|realtime|transcribe|tts|image|embed|moderation|search|instruct|computer|whisper|dall|codex|oss|deep-research|preview|live)/.test(id)) return null;
  const g = id.match(/^gpt-(\d+(?:\.\d+)?)/);
  const o = id.match(/^o(\d+)/);
  let s = g ? parseFloat(g[1]) * 100 : o ? 400 + Number(o[1]) * 10 : 0;
  if (/-\d{4}-\d{2}-\d{2}$/.test(id)) s -= 3;
  if (/(mini|nano)/.test(id)) s -= 60;
  if (/-pro\b/.test(id)) s -= 40;
  if (/(healthcare|medical|legal|finance)/.test(id)) s -= 50; // domain-specialised variants
  if (/chat-latest|^chatgpt-/.test(id)) s -= 30;
  return s;
}

// xAI: version numbers are NOT monotonic (grok-4.20 shipped before grok-4.7), so rank by release date.
const DAY = 86400;
function scoreXai(id, created) {
  if (!/^grok/.test(id)) return null;
  if (/(image|imagine|vision|video|embed|code|tts|voice|multi-agent)/.test(id)) return null;
  let s = created;
  if (!s) {
    const m = id.match(/^grok-(\d+)(?:[.-](\d+))?/);
    s = m ? Number(m[1]) * 100 + (m[2] && m[2].length <= 2 ? Number(m[2]) : 0) : 0;
  }
  if (/mini/.test(id)) s -= 120 * DAY;
  if (/non-reasoning/.test(id)) s -= 45 * DAY;
  return s;
}

function rankModels(provider, entries) {
  if (provider === 'anthropic') {
    const claude = entries.map((m) => m.id).filter((id) => id.startsWith('claude-'));
    return [...claude.filter((id) => id === 'claude-opus-5-5'), ...claude.filter((id) => id !== 'claude-opus-5-5')];
  }
  const scorer = provider === 'openai' ? scoreOpenAI : scoreXai;
  return entries
    .map((m) => ({ id: m.id, created: m.created, s: scorer(m.id, m.created) }))
    .filter((x) => x.s !== null)
    .sort((a, b) => b.s - a.s || b.created - a.created || a.id.length - b.id.length || a.id.localeCompare(b.id))
    .map((x) => x.id);
}

/**
 * The recommended model (if the account offers it) and the default: a listed OPENAI_MODEL / XAI_MODEL /
 * ANTHROPIC_MODEL, else the recommended model, else the top-ranked one.
 */
export function pickDefault(provider, models, env = {}) {
  const recommended = models.includes(RECOMMENDED[provider]) ? RECOMMENDED[provider] : '';
  const configured = PROVIDERS[provider]?.modelEnv && env[PROVIDERS[provider].modelEnv]?.trim();
  const def = (configured && models.includes(configured) ? configured : recommended || models[0]) || PROVIDERS[provider]?.fallbackModel || '';
  return { default: def, recommended };
}

export async function listModels(provider, env, signal) {
  if (provider === 'mock') return { models: ['mock'], default: 'mock', recommended: 'mock' };
  const key = keyFor(provider, env);
  if (provider === 'cursor') {
    const models = await cursorModels(key);
    return { models, ...pickDefault(provider, models, env) };
  }
  const url = provider === 'anthropic' ? `${ANTHROPIC}/models?limit=1000` : `${provider === 'openai' ? OPENAI : XAI}/models`;
  const headers = provider === 'anthropic' ? anthropicHeaders(key) : { authorization: `Bearer ${key}` };
  const res = await fetch(url, { headers, signal });
  if (!res.ok) throw await providerError(res, provider);
  const json = await res.json();
  const seen = new Set();
  const entries = (json.data || json.models || [])
    .filter((m) => m?.id && !seen.has(m.id) && seen.add(m.id))
    .map((m) => ({ id: m.id, created: Number(m.created) || (m.created_at ? Math.floor(Date.parse(m.created_at) / 1000) : 0) || 0 }));
  const models = rankModels(provider, entries);
  return { models, ...pickDefault(provider, models, env) };
}

// ---------------------------------------------------------------------------------------------
// Generation

/**
 * Ask a model for JSON matching `schema`. Tries strict JSON-schema output first, then degrades
 * (JSON mode → plain prompt) if the model rejects it. Transient errors are retried.
 */
export async function generateJSON(opts) {
  if (opts.provider === 'mock') {
    const { mockGenerate } = await import('./mock.js');
    return mockGenerate(opts);
  }
  if (opts.provider === 'cursor') {
    // The Cursor SDK has no JSON-schema output mode: ask for JSON in the prompt and parse the reply.
    const key = keyFor('cursor', opts.env);
    const text = await withRetry(() => cursorGenerate({ ...opts, key, user: opts.user + schemaHint(opts.schema) }), opts);
    return parseJSONLoose(text);
  }
  const call = { openai: callOpenAI, xai: callXai, anthropic: callAnthropic }[opts.provider];
  if (!call) throw new ApiError(`Unknown provider "${opts.provider}".`, 400);
  const key = keyFor(opts.provider, opts.env);
  const modes = opts.provider === 'anthropic' ? ['schema', 'plain'] : ['schema', 'json', 'plain'];
  let lastErr;
  for (const mode of modes) {
    try {
      const text = await withRetry(() => call({ ...opts, key, mode }), opts);
      return parseJSONLoose(text);
    } catch (e) {
      lastErr = e;
      if (opts.signal?.aborted) throw e;
      const formatRejected = e.status === 400 && /response_format|json_schema|json_object|text\.format|output_config|structured|schema|format/i.test(e.message);
      if (!formatRejected) throw e;
      opts.progress?.({ phase: 'retry', note: 'This model does not support strict JSON output — retrying in compatibility mode.' });
    }
  }
  throw lastErr;
}

const RETRY_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529]);

async function withRetry(fn, { signal, progress }) {
  const delays = [2000, 6000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (signal?.aborted || attempt >= delays.length) throw e;
      const network = e instanceof TypeError; // fetch network failure
      const transient = network || RETRY_STATUS.has(e.status);
      if (!transient || /quota|billing|credit|insufficient/i.test(e.message) || (e.retryAfter || 0) > 30) throw e;
      const wait = Math.max(delays[attempt], (e.retryAfter || 0) * 1000);
      progress?.({ phase: 'retry', note: `${network ? 'Network error' : `Provider error ${e.status}`} — retrying in ${Math.round(wait / 1000)}s…` });
      await sleep(wait, signal);
    }
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason || new Error('Aborted')); }, { once: true });
  });
}

async function postStream(url, headers, body, signal, provider) {
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok) throw await providerError(res, provider);
  if (!res.body) throw new ApiError(`${PROVIDERS[provider].label} returned an empty response.`, 502);
  return res.body;
}

/** OpenAI Responses API (works for all current OpenAI text models). */
async function callOpenAI({ key, model, effort, system, user, schema, schemaName, mode, signal, progress }) {
  const body = { model, instructions: system, input: mode === 'schema' ? user : user + schemaHint(schema), stream: true, store: false };
  if (mode === 'schema') body.text = { format: { type: 'json_schema', name: schemaName, schema, strict: true } };
  else if (mode === 'json') body.text = { format: { type: 'json_object' } };
  if (effort) body.reasoning = { effort };
  const stream = await postStream(`${OPENAI}/responses`, { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body, signal, 'openai');
  let text = '';
  let refusal = '';
  for await (const { event, data } of readSSE(stream)) {
    if (data === '[DONE]') break;
    const ev = safeJSON(data);
    if (!ev) continue;
    const type = ev.type || event;
    if (type === 'response.output_text.delta') {
      text += ev.delta || '';
      progress?.({ phase: 'writing', chars: text.length });
    } else if (type === 'response.refusal.delta') {
      refusal += ev.delta || '';
    } else if (type?.startsWith('response.reasoning')) {
      progress?.({ phase: 'thinking' });
    } else if (type === 'response.incomplete') {
      throw new ApiError(`OpenAI stopped before finishing (${ev.response?.incomplete_details?.reason || 'incomplete'}).`, 422);
    } else if (type === 'response.failed') {
      throw new ApiError(`OpenAI: ${ev.response?.error?.message || 'the request failed'}`, 502);
    } else if (type === 'error') {
      throw new ApiError(`OpenAI: ${ev.message || ev.error?.message || 'stream error'}`, 502);
    }
  }
  if (!text && refusal) throw new ApiError(`The model declined: ${refusal}`, 422);
  return text;
}

/** xAI Grok via the OpenAI-compatible Chat Completions API. */
async function callXai({ key, model, effort, system, user, schema, schemaName, mode, signal, progress }) {
  const body = {
    model,
    stream: true,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: mode === 'schema' ? user : user + schemaHint(schema) },
    ],
  };
  if (mode === 'schema') body.response_format = { type: 'json_schema', json_schema: { name: schemaName, schema, strict: true } };
  else if (mode === 'json') body.response_format = { type: 'json_object' };
  if (effort) body.reasoning_effort = effort;
  const stream = await postStream(`${XAI}/chat/completions`, { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body, signal, 'xai');
  let text = '';
  let refusal = '';
  let finish = null;
  for await (const { data } of readSSE(stream)) {
    if (data === '[DONE]') break;
    const ev = safeJSON(data);
    if (!ev) continue;
    if (ev.error) throw new ApiError(`xAI: ${ev.error.message || ev.error}`, 502);
    const choice = ev.choices?.[0];
    if (!choice) continue;
    if (choice.delta?.content) {
      text += choice.delta.content;
      progress?.({ phase: 'writing', chars: text.length });
    } else if (choice.delta?.reasoning_content) {
      progress?.({ phase: 'thinking' });
    }
    if (choice.delta?.refusal) refusal += choice.delta.refusal;
    if (choice.finish_reason) finish = choice.finish_reason;
  }
  if (finish === 'length') throw new ApiError('The model ran out of output tokens before finishing. Try again or choose another model.', 422);
  if (!text && refusal) throw new ApiError(`The model declined: ${refusal}`, 422);
  return text;
}

/** Anthropic Messages API (adaptive thinking is on by default for current models; effort via output_config). */
async function callAnthropic(args, maxTokens = 64000) {
  const { key, model, effort, system, user, schema, mode, signal, progress } = args;
  const fallback = ANTHROPIC_FALLBACK_MODELS.test(model);
  const body = {
    model,
    max_tokens: maxTokens,
    stream: true,
    system,
    messages: [{ role: 'user', content: mode === 'schema' ? user : user + schemaHint(schema) }],
  };
  const outputConfig = {};
  if (mode === 'schema') outputConfig.format = { type: 'json_schema', schema };
  if (effort) outputConfig.effort = effort;
  if (Object.keys(outputConfig).length) body.output_config = outputConfig;
  if (fallback) body.fallbacks = 'default'; // re-run on a fallback model if a safety classifier declines
  let stream;
  try {
    stream = await postStream(`${ANTHROPIC}/messages`, anthropicHeaders(key, fallback ? 'server-side-fallback-2026-07-01' : null), body, signal, 'anthropic');
  } catch (e) {
    if (e.status === 400 && /max_tokens/i.test(e.message) && maxTokens > 16000) return callAnthropic(args, 16000);
    throw e;
  }
  let text = '';
  let stop = null;
  for await (const { data } of readSSE(stream)) {
    const ev = safeJSON(data);
    if (!ev) continue;
    if (ev.type === 'content_block_start') {
      if (ev.content_block?.type === 'fallback') text = ''; // a fallback model takes over: discard partial text
      else if (ev.content_block?.type === 'thinking') progress?.({ phase: 'thinking' });
    } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
      text += ev.delta.text;
      progress?.({ phase: 'writing', chars: text.length });
    } else if (ev.type === 'message_delta' && ev.delta?.stop_reason) {
      stop = ev.delta.stop_reason;
    } else if (ev.type === 'error') {
      throw new ApiError(`Anthropic: ${ev.error?.message || 'stream error'}`, ev.error?.type === 'overloaded_error' ? 529 : 502);
    }
  }
  if (stop === 'refusal') throw new ApiError('Claude declined this request. Try again or switch model.', 422);
  if (stop === 'max_tokens') throw new ApiError('Claude ran out of output tokens before finishing.', 422);
  return text;
}

// ---------------------------------------------------------------------------------------------

/** Minimal Server-Sent Events reader over a web ReadableStream. */
export async function* readSSE(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf = (buf + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const ev = parseEvent(buf.slice(0, i));
        buf = buf.slice(i + 2);
        if (ev) yield ev;
      }
    }
    buf += decoder.decode();
    const last = parseEvent(buf.trim());
    if (last) yield last;
  } finally {
    reader.cancel().catch(() => {});
  }
}

function parseEvent(chunk) {
  let event = 'message';
  const data = [];
  for (const line of chunk.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const idx = line.indexOf(':');
    const field = idx === -1 ? line : line.slice(0, idx);
    let val = idx === -1 ? '' : line.slice(idx + 1);
    if (val.startsWith(' ')) val = val.slice(1);
    if (field === 'event') event = val;
    else if (field === 'data') data.push(val);
  }
  return data.length ? { event, data: data.join('\n') } : null;
}

function safeJSON(s) {
  try { return JSON.parse(s); } catch { return null; }
}

async function providerError(res, provider) {
  const label = PROVIDERS[provider]?.label || provider;
  let detail = '';
  try {
    const raw = await res.text();
    const j = safeJSON(raw);
    detail = j?.error?.message || j?.message || (typeof j?.error === 'string' ? j.error : '') || raw;
  } catch { /* ignore */ }
  detail = String(detail || '').replace(/\s+/g, ' ').slice(0, 400);
  let msg = `${label} error ${res.status}${detail ? `: ${detail}` : ''}`;
  if (res.status === 401 || res.status === 403) msg = `${label} rejected the API key (${res.status}). Check the key in the server's environment variables.${detail ? ` ${detail}` : ''}`;
  else if (res.status === 404) msg = `${label}: model or endpoint not found (404) — pick another model in Settings.${detail ? ` ${detail}` : ''}`;
  else if (res.status === 429) msg = `${label}: rate limit or quota reached (429).${detail ? ` ${detail}` : ''}`;
  const err = new ApiError(msg, res.status);
  err.retryAfter = Number(res.headers.get('retry-after')) || 0;
  return err;
}

export function parseJSONLoose(text) {
  const t = String(text ?? '').trim();
  const candidates = [t];
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1].trim());
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a !== -1 && b > a) candidates.push(t.slice(a, b + 1));
  for (const c of candidates) {
    const v = safeJSON(c);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  }
  throw new ApiError('The model did not return valid JSON. Please try again or choose another model.', 422);
}
