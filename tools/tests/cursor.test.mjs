import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { handleApi } from '../../server/api.js';
import { setCursorSdkLoader } from '../../server/cursor.js';
import { RECOMMENDED, availableProviders, generateJSON, listModels, providerNotice } from '../../server/llm.js';
import { mockGenerate } from '../../server/mock.js';

const KEYS = { OPENAI_API_KEY: 'sk-test', XAI_API_KEY: 'xai-test', CURSOR_API_KEY: 'crsr-test' };
const PLAN = { ...KEYS, USE_CURSOR_PLAN: 'on' };

/**
 * A stand-in for @cursor/sdk. Each send() streams `deltas`, then finishes with `reply`, unless `fail` says
 * otherwise for that call number. `hang: true` keeps the run going until it is cancelled.
 */
function fakeSdk({ reply = '{"ok":true}', models = ['composer-2.5', 'grok-4.7'], deltas = [], fail = {}, hang = false } = {}) {
  const runs = [];
  const invalidKey = () => Object.assign(new Error('Invalid User API Key'), { status: 401, isRetryable: false });
  const sdk = {
    runs,
    emptyFs: () => ({ empty: true }),
    JsonlLocalAgentStore: class { constructor(dir) { this.dir = dir; } },
    Cursor: {
      models: {
        list: async ({ apiKey }) => {
          if (apiKey !== 'crsr-test') throw invalidKey();
          return models.map((m) => (typeof m === 'string' ? { id: m, displayName: m } : m));
        },
      },
    },
    Agent: {
      create: async (opts) => {
        if (opts.apiKey !== 'crsr-test') throw invalidKey();
        const rec = { opts, message: null, cancelled: false, disposed: false };
        runs.push(rec);
        // The real SDK writes the agent's state here; it must be gone after the request.
        fs.mkdirSync(opts.local.store.dir, { recursive: true });
        fs.writeFileSync(path.join(opts.local.store.dir, 'agents.ndjson'), '{"resume":"private"}\n');
        const failure = fail[runs.length];
        return {
          async send(message, { onDelta } = {}) {
            rec.message = message;
            for (const update of deltas) await onDelta?.({ update });
            let settle;
            const done = new Promise((resolve) => { settle = resolve; });
            if (!hang) settle(failure ? { status: 'error', error: { message: failure } } : { status: 'finished', result: reply });
            return {
              wait: () => done,
              async cancel() { rec.cancelled = true; settle({ status: 'cancelled' }); },
            };
          },
          async [Symbol.asyncDispose]() { rec.disposed = true; },
        };
      },
    },
  };
  return sdk;
}

let sdk;
function useSdk(options) {
  sdk = fakeSdk(options);
  setCursorSdkLoader(async () => sdk);
  return sdk;
}
beforeEach(() => useSdk());

const ask = (extra = {}) => generateJSON({
  provider: 'cursor', model: 'composer-2.5', effort: '', env: PLAN,
  system: 'You are a resume writer.', user: 'Tailor this.', schema: { type: 'object' }, schemaName: 'x', ...extra,
});

test('USE_CURSOR_PLAN switches between the Cursor plan and your own keys', () => {
  const ids = (env) => availableProviders(env).map((p) => p.id);
  assert.deepEqual(ids(KEYS), ['openai', 'xai']);
  assert.deepEqual(ids({ ...KEYS, USE_CURSOR_PLAN: 'off' }), ['openai', 'xai']);
  for (const on of ['on', 'ON', '1', 'true', 'yes', ' on ']) assert.deepEqual(ids({ ...KEYS, USE_CURSOR_PLAN: on }), ['cursor'], on);
  assert.deepEqual(ids({ ...PLAN, MOCK_LLM: '1' }), ['cursor', 'mock']);
  assert.deepEqual(ids({ OPENAI_API_KEY: 'sk-test', USE_CURSOR_PLAN: 'on' }), [], 'on without a Cursor key: nothing, not OpenAI');
  const cursor = availableProviders({ ...PLAN, CURSOR_MODEL: 'grok-4.7' })[0];
  assert.equal(cursor.label, 'Cursor plan');
  assert.equal(cursor.defaultModel, 'grok-4.7');
  assert.equal(availableProviders(PLAN)[0].recommendedModel, RECOMMENDED.cursor);
});

test('the app is told why no provider is usable', () => {
  assert.equal(providerNotice(KEYS), '');
  assert.equal(providerNotice(PLAN), '');
  assert.match(providerNotice({ OPENAI_API_KEY: 'sk-test', USE_CURSOR_PLAN: 'on' }), /CURSOR_API_KEY is not set/);
  assert.match(providerNotice({ CURSOR_API_KEY: 'crsr-test' }), /USE_CURSOR_PLAN is off/);
  assert.match(providerNotice({}), /No AI provider keys/);
});

test('a Cursor run is a locked-down plain model call, and its files are deleted afterwards', async () => {
  useSdk({ reply: 'Sure!\n```json\n{"ok":true}\n```', deltas: [{ type: 'thinking-delta', text: 'hm' }, { type: 'thinking-delta', text: 'm' }, { type: 'text-delta', text: '{"ok"' }, { type: 'text-delta', text: ':true}' }] });
  const events = [];
  assert.deepEqual(await ask({ progress: (p) => events.push(p) }), { ok: true });
  const [run] = sdk.runs;
  assert.equal(run.opts.apiKey, 'crsr-test');
  assert.deepEqual(run.opts.model, { id: 'composer-2.5' });
  assert.deepEqual(run.opts.tools, []);
  assert.equal('systemPrompt' in run.opts, false, 'custom system prompts are off on most accounts');
  assert.deepEqual(run.opts.local.fs, { empty: true });
  assert.deepEqual(run.opts.local.settingSources, []);
  assert.match(run.message, /^You are a resume writer\.\n\nTailor this\.\n\nReturn ONLY a JSON object/, 'instructions first, then the task and a JSON request');
  assert.deepEqual(events, [{ phase: 'thinking' }, { phase: 'writing', chars: 5 }, { phase: 'writing', chars: 11 }]);
  assert.equal(run.disposed, true);
  assert.equal(fs.existsSync(run.opts.local.cwd), false, 'the run folder is deleted');
});

test('Cursor errors become clear API errors; a bad key is not retried', async () => {
  await assert.rejects(ask({ env: { ...PLAN, CURSOR_API_KEY: 'bad' } }), (e) => e.status === 401 && /CURSOR_API_KEY/.test(e.message));
  await assert.rejects(listModels('cursor', { ...PLAN, CURSOR_API_KEY: 'bad' }), (e) => e.status === 401);
  useSdk({ fail: { 1: 'Model "grok-9" is not available on your plan' } });
  await assert.rejects(ask({ model: 'grok-9' }), (e) => e.status === 404 && /another model/.test(e.message));
  assert.equal(sdk.runs.length, 1);
  useSdk({ fail: { 1: "You've hit your usage limit. Switch to a different model or set a Spend Limit to continue with this model." } });
  await assert.rejects(ask({ model: 'grok-4.7' }), (e) => e.status === 402 && /usage limit/.test(e.message));
  assert.equal(sdk.runs.length, 1, 'a used-up allowance is not retried');
});

test('models run at standard speed, not the pricier Fast variant', async () => {
  const fastParam = { id: 'fast', values: [{ value: 'false' }, { value: 'true' }] };
  useSdk({ models: [{ id: 'composer-2.5', displayName: 'Composer 2.5', parameters: [fastParam] }, { id: 'grok-4.5', displayName: 'Grok 4.5', parameters: [] }] });
  await ask();
  assert.deepEqual(sdk.runs[0].opts.model, { id: 'composer-2.5', params: [{ id: 'fast', value: 'false' }] });
  await ask({ model: 'grok-4.5' });
  assert.deepEqual(sdk.runs[1].opts.model, { id: 'grok-4.5' }, 'no fast option: left as is');
});

test('the Cursor plan offers and accepts only Composer and Grok models', async () => {
  useSdk({ models: ['default', 'grok-4.7', 'composer-2.5', 'gpt-5.6-luna', 'claude-opus-5-5', 'composer-2', 'gemini-4-neon'] });
  assert.deepEqual((await listModels('cursor', PLAN)).models, ['grok-4.7', 'composer-2.5', 'composer-2']);
  for (const model of ['gpt-5.6-luna', 'claude-opus-5-5', 'default']) {
    await assert.rejects(ask({ model }), (e) => e.status === 400 && /Composer and Grok/.test(e.message), model);
  }
  assert.equal(sdk.runs.length, 0, 'nothing reached Cursor');
  const [cursor] = availableProviders({ ...PLAN, CURSOR_MODEL: 'gpt-5.6-luna' });
  assert.equal(cursor.defaultModel, RECOMMENDED.cursor, 'a disallowed CURSOR_MODEL is ignored');
  assert.equal(cursor.customModels, false, 'no "Other model id" in the app');
  assert.equal(availableProviders(KEYS)[0].customModels, true);
});

test('cancelling stops the Cursor run and still cleans up', async () => {
  useSdk({ hang: true });
  const ac = new AbortController();
  const pending = ask({ signal: ac.signal });
  await new Promise((r) => setTimeout(r, 20));
  ac.abort(new Error('stopped by user'));
  await assert.rejects(pending, /stopped by user/);
  assert.equal(sdk.runs[0].cancelled, true);
  assert.equal(fs.existsSync(sdk.runs[0].opts.local.cwd), false);
});

test('Cursor models are listed live, with the recommended default', async () => {
  assert.deepEqual(await listModels('cursor', PLAN), { models: ['composer-2.5', 'grok-4.7'], default: 'composer-2.5', recommended: 'composer-2.5' });
  assert.equal((await listModels('cursor', { ...PLAN, CURSOR_MODEL: 'grok-4.7' })).default, 'grok-4.7');
  useSdk({ models: ['grok-4.7', 'grok-4.6'] });
  assert.deepEqual(await listModels('cursor', PLAN), { models: ['grok-4.7', 'grok-4.6'], default: 'grok-4.7', recommended: '' });
});

test('the API tailors through the Cursor plan only while the flag is on', async () => {
  const env = { ...PLAN, APP_PASSWORD: 'correct horse battery staple' };
  const BASE = 'http://localhost:8787';
  const login = await handleApi(new Request(`${BASE}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': '10.1.2.3' }, body: JSON.stringify({ password: env.APP_PASSWORD }) }), env);
  const session = await login.json();
  assert.deepEqual(session.providers.map((p) => p.id), ['cursor']);
  assert.equal(session.notice, '');
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const master = JSON.parse(fs.readFileSync(new URL('../../samples/sample-master.json', import.meta.url), 'utf8'));
  const jd = fs.readFileSync(new URL('../../samples/sample-jd.txt', import.meta.url), 'utf8');
  const options = { length: 'standard', keepAllJobs: true, includeSummary: true, aiHeadline: false, instructions: '' };
  useSdk({ reply: JSON.stringify(await mockGenerate({ mock: { kind: 'tailor', master, jd, options } })) });
  const post = (e, provider, model) => handleApi(new Request(`${BASE}/api/tailor`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ provider, model, master, jd, options }) }), e);

  const lines = (await (await post(env, 'cursor')).text()).trim().split('\n').map((l) => JSON.parse(l));
  const result = lines.find((l) => l.type === 'result');
  assert.ok(result, JSON.stringify(lines.find((l) => l.type === 'error')));
  assert.equal(result.data.resume.experience[0].company, 'Northwind Analytics');
  assert.equal(sdk.runs[0].opts.model.id, RECOMMENDED.cursor);

  assert.equal((await post({ ...env, USE_CURSOR_PLAN: 'off' }, 'cursor')).status, 400, 'flag off: the Cursor plan is not used');
  assert.equal((await post(env, 'openai')).status, 400, 'flag on: OpenAI is not used even with its key set');
  const refused = await post(env, 'cursor', 'claude-opus-5-5');
  assert.equal(refused.status, 400, 'only Composer and Grok on the Cursor plan');
  assert.match((await refused.json()).error, /Composer and Grok/);
});
