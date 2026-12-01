#!/usr/bin/env node
// Checks your .env and each AI provider using the same code the server uses. Never prints your keys.
//
//   npm run check                        config + model list (free) + a tiny structured-output request (< $0.01)
//   npm run check -- --full              also tailors the bundled FICTIONAL sample resume (a few cents)
//   npm run check -- --provider=xai      only one provider (openai | xai | anthropic | cursor)
//
// Only fictional sample data is sent — never your own resume.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDERS, availableProviders, cursorPlanOn, generateJSON, listModels, modelAllowed, providerNotice } from '../server/llm.js';
import { EXTRACT_SYSTEM, MASTER_SCHEMA, TAILOR_SCHEMA, TAILOR_SYSTEM, extractUserPrompt, tailorUserPrompt } from '../server/prompts.js';
import { factCheck, keywordCoverage, mergeTailored, normalizeResume } from '../public/js/resume-model.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const args = process.argv.slice(2);
const full = args.includes('--full');
const only = (args.find((a) => a.startsWith('--provider=')) || '').split('=')[1] || '';

let failures = 0;
let warnings = 0;
const ok = (m) => console.log(`  ✔ ${m}`);
const bad = (m) => { failures++; console.log(`  ✖ ${m}`); };
const warn = (m) => { warnings++; console.log(`  ! ${m}`); };
const info = (m) => console.log(`      ${m}`);
const secs = (t0) => `${((Date.now() - t0) / 1000).toFixed(1)} s`;

const TINY_RESUME = `Alex Example
alex@example.com | Springfield, IL

EXPERIENCE
Acme Corp — Software Engineer — Jan 2020 – Present
• Built an internal billing dashboard used by 40 analysts.
• Reduced build times by 30% by caching dependencies.

EDUCATION
State University — B.S. Computer Science — 2016 – 2020`;

const KEY_SHAPES = {
  openai: { re: /^sk-(?!ant-)/, hint: 'sk-' },
  xai: { re: /^xai-/, hint: 'xai-' },
  anthropic: { re: /^sk-ant-/, hint: 'sk-ant-' },
};

/** Run fn while showing a live "waiting … s" counter. */
async function withTimer(label, fn) {
  const t0 = Date.now();
  const tty = process.stdout.isTTY;
  let phase = 'waiting';
  const timer = tty ? setInterval(() => process.stdout.write(`\r      ${label}: ${phase} ${secs(t0)}   `), 250) : null;
  try {
    return await fn((p) => {
      if (p.phase === 'thinking') phase = 'model is thinking…';
      else if (p.phase === 'writing') phase = `writing (${p.chars || 0} chars)…`;
      else if (p.phase === 'retry') phase = p.note || 'retrying…';
    });
  } finally {
    if (timer) { clearInterval(timer); process.stdout.write('\r\x1b[2K'); }
  }
}

console.log('\nResume Tailor — local check\n');
console.log('Config');
if (!fs.existsSync(path.join(root, '.env'))) warn('.env not found (copy .env.example to .env) — using only real environment variables');
else {
  const names = [...fs.readFileSync(path.join(root, '.env'), 'utf8').matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map((m) => m[1]);
  for (const name of new Set(names.filter((n, i) => names.indexOf(n) !== i))) warn(`${name} is in .env more than once — only the last one counts`);
}
const bom = Object.keys(env).find((k) => k.charCodeAt(0) === 0xfeff);
if (bom) bad(`.env was saved with an invisible BOM character before "${bom.slice(1)}" — re-save it as "UTF-8" (not "UTF-8 with BOM")`);
if (!env.APP_PASSWORD) bad('APP_PASSWORD is empty — set a password of 10+ characters');
else if (env.APP_PASSWORD.length < 10) bad(`APP_PASSWORD is only ${env.APP_PASSWORD.length} characters — use at least 10`);
else ok(`APP_PASSWORD is set (${env.APP_PASSWORD.length} characters)`);

const cursorPlan = cursorPlanOn(env);
info(cursorPlan
  ? 'USE_CURSOR_PLAN is on: AI calls use your Cursor plan (CURSOR_API_KEY); the other provider keys are ignored'
  : 'USE_CURSOR_PLAN is off: AI calls use your own provider keys');
for (const [id, p] of Object.entries(PROVIDERS)) {
  if (id === 'mock') continue;
  const key = env[p.keyEnv];
  const used = (id === 'cursor') === cursorPlan;
  if (!key || !key.trim()) { if (used) info(`${p.keyEnv} not set — ${p.label} disabled`); continue; }
  if (!used) { info(`${p.keyEnv} is set but not used while USE_CURSOR_PLAN is ${cursorPlan ? 'on' : 'off'}`); continue; }
  if (/^["']|["']$/.test(key) || key !== key.trim()) warn(`${p.keyEnv} has quotes or spaces around it — remove them`);
  const shape = KEY_SHAPES[id];
  if (shape && !shape.re.test(key.trim().replace(/^["']/, ''))) warn(`${p.keyEnv} doesn't look right: ${p.label} keys start with "${shape.hint}" — keys swapped?`);
}

const providers = availableProviders(env).filter((p) => (only ? p.id === only : p.id !== 'mock'));
if (!providers.length) {
  if (only) bad(`Provider "${only}" is not configured${(only === 'cursor') !== cursorPlan ? ` (USE_CURSOR_PLAN is ${cursorPlan ? 'on' : 'off'})` : ''}.`);
  else if (cursorPlan || env.CURSOR_API_KEY?.trim()) bad(providerNotice(env));
  else bad('No provider keys set — add OPENAI_API_KEY and/or XAI_API_KEY (ANTHROPIC_API_KEY optional) to .env, or use your Cursor plan (USE_CURSOR_PLAN=on plus CURSOR_API_KEY)');
}

for (const p of providers) {
  const conf = PROVIDERS[p.id];
  const verify = p.id !== 'mock';
  console.log(`\n${p.label}`);

  // 1) Key + model list (free)
  let model = p.defaultModel;
  try {
    const t0 = Date.now();
    const list = await listModels(p.id, env, AbortSignal.timeout(30_000));
    ok(`API key accepted — ${list.models.length} usable model${list.models.length === 1 ? '' : 's'} (${secs(t0)})`);
    const configured = conf.modelEnv && env[conf.modelEnv]?.trim();
    const allowed = !configured || modelAllowed(p.id, configured);
    model = configured && allowed ? configured : list.default;
    if (!allowed) warn(`${conf.modelEnv}=${configured} is ignored: the Cursor plan only uses Composer and Grok models`);
    else if (configured && !list.models.includes(configured)) warn(`${conf.modelEnv}=${configured} is not in your account's model list`);
    info(`will use: ${model}${configured && allowed ? ` (from ${conf.modelEnv})` : `${model === list.recommended ? ' (recommended default' : ' (default'}; pick another in the app’s Settings)`}`);
    if (list.models.length) info(`top models: ${list.models.slice(0, 6).join(', ')}`);
  } catch (e) {
    bad(`could not list models: ${e.message}`);
    continue;
  }

  // 2) Tiny structured-output round trip with the real master-resume schema
  try {
    const t0 = Date.now();
    const raw = await withTimer('structured output', (progress) => generateJSON({
      provider: p.id, model, effort: '', env, progress,
      signal: AbortSignal.timeout(180_000),
      system: EXTRACT_SYSTEM, user: extractUserPrompt(TINY_RESUME), schema: MASTER_SCHEMA, schemaName: 'master_resume',
      mock: { kind: 'extract', text: TINY_RESUME },
    }));
    const r = normalizeResume(raw);
    const e = r.experience[0];
    if (!verify) ok(`structured output works (${secs(t0)})`);
    else if (r.basics.name === 'Alex Example' && r.basics.email === 'alex@example.com' && e?.company === 'Acme Corp' && e?.title === 'Software Engineer' && /jan 2020/i.test(e?.start || '') && e?.bullets.length === 2) {
      ok(`structured output works (${secs(t0)})`);
      // Bullets may be reordered or lightly tidied now; numbers must survive untouched.
      const all = e.bullets.join(' ');
      if (!/\b40 analysts\b/.test(all) || !/\b30%/.test(all)) warn(`the model changed a number while extracting (“${e.bullets.join(' | ')}”) — check your master resume carefully`);
    } else {
      bad(`structured output came back wrong: ${JSON.stringify({ name: r.basics.name, first: e }).slice(0, 240)}`);
    }
  } catch (e) {
    bad(`structured-output request failed: ${e.message}`);
    continue;
  }

  // 3) Optional: full tailoring of the fictional sample
  if (!full) continue;
  try {
    const master = normalizeResume(JSON.parse(fs.readFileSync(path.join(root, 'samples/sample-master.json'), 'utf8')));
    const jd = fs.readFileSync(path.join(root, 'samples/sample-jd.txt'), 'utf8');
    const options = { length: 'standard', keepAllJobs: true, includeSummary: true, aiHeadline: false, instructions: '' };
    const t0 = Date.now();
    const raw = await withTimer('tailoring sample', (progress) => generateJSON({
      provider: p.id, model, effort: '', env, progress,
      signal: AbortSignal.timeout(285_000),
      system: TAILOR_SYSTEM, user: tailorUserPrompt({ master, jd, options }), schema: TAILOR_SCHEMA, schemaName: 'tailored_resume',
      mock: { kind: 'tailor', master, jd, options },
    }));
    const { resume, warnings: notes } = mergeTailored(master, raw, options);
    const bullets = resume.experience.reduce((n, x) => n + (x.hidden ? 0 : x.bullets.length), 0) + resume.projects.reduce((n, x) => n + (x.hidden ? 0 : x.bullets.length), 0);
    const cov = keywordCoverage(raw.jdKeywords, master, resume);
    const fc = factCheck(master, resume);
    ok(`tailoring works (${secs(t0)}): ${bullets} bullets (target 13–16), keyword match ${cov.score}%, ${fc.count} number warning${fc.count === 1 ? '' : 's'}`);
    for (const n of notes) info(`note: ${n.message}`);
    info(`company/role detected: ${resume.target.company || '—'} / ${resume.target.title || '—'}`);
    info(`summary: ${resume.summary || '(none)'}`);
    info(`first bullet: ${resume.experience[0]?.bullets[0] || '(none)'}`);
  } catch (e) {
    bad(`tailoring the sample failed: ${e.message}`);
  }
}

console.log(`\n${failures ? `✖ ${failures} problem${failures === 1 ? '' : 's'} found` : '✔ All good'}${warnings ? ` (${warnings} warning${warnings === 1 ? '' : 's'})` : ''}${!full && !failures ? ' — run "npm run check -- --full" to also test a full tailoring' : ''}\n`);
process.exit(failures ? 1 : 0);
