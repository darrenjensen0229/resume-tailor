import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { handleApi } from '../../server/api.js';
import { RECOMMENDED, pickDefault, readSSE, parseJSONLoose } from '../../server/llm.js';
import { createSession, verifySession } from '../../server/auth.js';
import { MASTER_SCHEMA, TAILOR_SCHEMA } from '../../server/prompts.js';

const ENV = { APP_PASSWORD: 'correct horse battery staple', MOCK_LLM: '1' };
const BASE = 'http://localhost:8787';
const master = JSON.parse(fs.readFileSync(new URL('../../samples/sample-master.json', import.meta.url), 'utf8'));
const jd = fs.readFileSync(new URL('../../samples/sample-jd.txt', import.meta.url), 'utf8');

const call = (path, { method = 'GET', body, cookie, env = ENV, headers = {} } = {}) =>
  handleApi(new Request(BASE + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  }), env);

async function readNdjson(res) {
  const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
  return { lines, result: lines.find((l) => l.type === 'result'), error: lines.find((l) => l.type === 'error') };
}

async function signIn() {
  const res = await call('/api/login', { method: 'POST', body: { password: ENV.APP_PASSWORD } });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie').split(';')[0];
}

test('refuses to run without a configured password', async () => {
  const res = await call('/api/session', { env: {} });
  assert.equal(res.status, 503);
});

test('login: wrong password is rejected, right password sets an HttpOnly cookie', async () => {
  const bad = await call('/api/login', { method: 'POST', body: { password: 'nope' }, headers: { 'x-real-ip': '10.0.0.9' } });
  assert.equal(bad.status, 401);
  assert.equal(bad.headers.get('set-cookie'), null);
  const good = await call('/api/login', { method: 'POST', body: { password: ENV.APP_PASSWORD, remember: true } });
  const cookie = good.headers.get('set-cookie');
  assert.match(cookie, /rt_session=.+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000/);
  const data = await good.json();
  assert.equal(data.authenticated, true);
  assert.deepEqual(data.providers.map((p) => p.id), ['mock']);
});

test('lockout after repeated failures from one IP', async () => {
  const ip = { 'x-real-ip': '10.9.9.9' };
  for (let i = 0; i < 8; i++) await call('/api/login', { method: 'POST', body: { password: 'x' }, headers: ip });
  const res = await call('/api/login', { method: 'POST', body: { password: ENV.APP_PASSWORD }, headers: ip });
  assert.equal(res.status, 429);
});

test('protected routes require a valid session; cross-origin and non-JSON posts are blocked', async () => {
  assert.equal((await call('/api/models?provider=mock')).status, 401);
  assert.equal((await call('/api/models?provider=mock', { cookie: 'rt_session=forged.token' })).status, 401);
  const cookie = await signIn();
  const ok = await call('/api/models?provider=mock', { cookie });
  assert.deepEqual(await ok.json(), { models: ['mock'], default: 'mock', recommended: 'mock' });
  const cross = await call('/api/tailor', { method: 'POST', body: {}, cookie, headers: { origin: 'https://evil.example', host: 'localhost:8787' } });
  assert.equal(cross.status, 403);
  const form = await handleApi(new Request(`${BASE}/api/tailor`, { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: '{}' }), ENV);
  assert.equal(form.status, 415);
});

test('the recommended model is the default unless the server names another listed model', () => {
  const openai = ['gpt-6.2-sol', 'gpt-6.1-terra', RECOMMENDED.openai, 'gpt-5-nano'];
  assert.deepEqual(pickDefault('openai', openai, {}), { default: RECOMMENDED.openai, recommended: RECOMMENDED.openai });
  assert.deepEqual(pickDefault('openai', openai, { OPENAI_MODEL: 'gpt-6.2-sol' }), { default: 'gpt-6.2-sol', recommended: RECOMMENDED.openai });
  assert.deepEqual(pickDefault('openai', openai, { OPENAI_MODEL: 'not-listed' }), { default: RECOMMENDED.openai, recommended: RECOMMENDED.openai });
  // Account without the recommended model: no badge, the top-ranked model is the default.
  assert.deepEqual(pickDefault('openai', ['gpt-6.2-sol', 'gpt-5-nano'], {}), { default: 'gpt-6.2-sol', recommended: '' });
  assert.deepEqual(pickDefault('xai', ['grok-4.7', 'grok-4.6', RECOMMENDED.xai], {}), { default: RECOMMENDED.xai, recommended: RECOMMENDED.xai });
  assert.deepEqual(pickDefault('anthropic', ['claude-opus-5-5', 'claude-sonnet-5-5'], {}), { default: 'claude-opus-5-5', recommended: '' });
  assert.deepEqual(pickDefault('openai', [], {}), { default: RECOMMENDED.openai, recommended: '' });
});

test('sessions expire and are invalidated when the password changes', async () => {
  const expired = await createSession(ENV, -1);
  assert.equal(await verifySession(expired, ENV), false);
  const valid = await createSession(ENV, 1);
  assert.equal(await verifySession(valid, ENV), true);
  assert.equal(await verifySession(valid, { APP_PASSWORD: 'a different password' }), false);
});

test('extract + tailor stream progress and return merged, locked results (mock provider)', async () => {
  const cookie = await signIn();
  const ex = await readNdjson(await call('/api/extract', { method: 'POST', cookie, body: { provider: 'mock', text: 'x'.repeat(200) } }));
  assert.ok(ex.lines.some((l) => l.type === 'progress'));
  assert.equal(ex.result.data.resume.experience.length, 5);

  const res = await call('/api/tailor', { method: 'POST', cookie, body: { provider: 'mock', master, jd, options: { length: 'standard' } } });
  assert.match(res.headers.get('content-type'), /ndjson/);
  const { result, error } = await readNdjson(res);
  assert.equal(error, undefined);
  const r = result.data.resume;
  assert.equal(r.experience.length, 5);
  assert.equal(r.experience[0].company, 'Northwind Analytics');
  assert.equal(result.data.target.company, 'Lumen Payments');
  assert.ok(result.data.keywords.includes('Kafka'));
  const total = r.experience.reduce((n, e) => n + e.bullets.length, 0);
  assert.ok(total <= 16, `bullet budget respected (${total})`);
});

test('tailor validates input', async () => {
  const cookie = await signIn();
  const short = await call('/api/tailor', { method: 'POST', cookie, body: { provider: 'mock', master, jd: 'too short' } });
  assert.equal(short.status, 400);
  const badProvider = await call('/api/tailor', { method: 'POST', cookie, body: { provider: 'openai', master, jd } });
  assert.equal(badProvider.status, 400);
});

test('readSSE parses multi-line data, CRLF and split chunks', async () => {
  const enc = new TextEncoder();
  const chunks = ['event: a\r\ndata: {"x":', '1}\r\n\r\n', 'data: line1\ndata: line2\n\n: comment\n\ndata: [DONE]\n\n'];
  const body = new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); } });
  const out = [];
  for await (const ev of readSSE(body)) out.push(ev);
  assert.deepEqual(out, [{ event: 'a', data: '{"x":1}' }, { event: 'message', data: 'line1\nline2' }, { event: 'message', data: '[DONE]' }]);
});

test('parseJSONLoose accepts fenced or chatty JSON and rejects garbage', () => {
  assert.deepEqual(parseJSONLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJSONLoose('Sure! {"a":{"b":2}} Hope that helps'), { a: { b: 2 } });
  assert.throws(() => parseJSONLoose('no json here'), /valid JSON/);
});

test('schemas are strict: every object closes additionalProperties and requires all keys', () => {
  const walk = (s, path) => {
    if (s.type === 'object') {
      assert.equal(s.additionalProperties, false, `${path} additionalProperties`);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), `${path} required`);
      for (const [k, v] of Object.entries(s.properties)) walk(v, `${path}.${k}`);
    } else if (s.type === 'array') walk(s.items, `${path}[]`);
  };
  walk(MASTER_SCHEMA, 'master');
  walk(TAILOR_SCHEMA, 'tailor');
});
