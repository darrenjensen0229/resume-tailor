import { api } from '../api.js';
import { autosize, h, icon, mount } from '../util.js';

// ---------- modal dialogs ----------
export function openModal({ title, body, actions = [], wide = false, onClose }) {
  const dlg = h('dialog', { class: `modal${wide ? ' modal-wide' : ''}`, 'aria-label': title });
  const close = (value = '') => { if (dlg.open) dlg.close(value); };
  dlg.append(
    h('div', { class: 'modal-head' }, h('h2', null, title), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('x'))),
    h('div', { class: 'modal-body' }, body),
    actions.length
      ? h('div', { class: 'modal-foot' }, actions.map((a) =>
        h('button', {
          class: `btn ${a.class || 'btn-ghost'}`,
          type: 'button',
          onclick: async () => {
            const keepOpen = (await a.onClick?.(close)) === false;
            if (!keepOpen) close(a.value || a.label);
          },
        }, a.icon ? icon(a.icon) : null, a.label)))
      : null,
  );
  dlg.addEventListener('close', () => { onClose?.(dlg.returnValue); dlg.remove(); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); }); // click on backdrop
  document.body.append(dlg);
  dlg.showModal();
  return { dlg, close };
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let ok = false;
    openModal({
      title,
      body: h('p', { class: 'modal-text' }, message),
      actions: [
        { label: 'Cancel' },
        { label: confirmLabel, class: danger ? 'btn-danger' : 'btn-primary', onClick: () => { ok = true; } },
      ],
      onClose: () => resolve(ok),
    });
  });
}

// ---------- progress for long AI jobs ----------
export function progressPanel({ title, providerLabel, onCancel }) {
  const phase = h('div', { class: 'progress-phase' }, `Connecting to ${providerLabel}…`);
  const meta = h('div', { class: 'progress-meta' }, '0 s');
  const el = h('div', { class: 'progress-card', role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'progress-top' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('strong', null, title)),
    phase,
    h('div', { class: 'progress-bar' }, h('span')),
    h('div', { class: 'progress-row' }, meta, onCancel ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: onCancel }, 'Cancel') : null));
  const started = Date.now();
  let chars = 0;
  const tick = () => {
    const s = Math.round((Date.now() - started) / 1000);
    meta.textContent = `${s} s${chars ? ` · ${chars.toLocaleString()} characters` : ''}`;
  };
  const timer = setInterval(tick, 500);
  return {
    el,
    update(p) {
      if (p.phase === 'starting') phase.textContent = `Waiting for ${providerLabel}…`;
      else if (p.phase === 'thinking') phase.textContent = 'The model is thinking…';
      else if (p.phase === 'writing') { chars = p.chars || chars; phase.textContent = 'Writing…'; }
      else if (p.phase === 'retry') phase.textContent = p.note || 'Retrying…';
      tick();
    },
    stop() { clearInterval(timer); },
  };
}

// ---------- provider / model / effort picker ----------
// Each provider has a default model: the server's recommended one (the cheapest that still does this
// job well). It is used until the user picks another model, which is then remembered per provider in
// settings.modelPicks. Picking the default model again goes back to following the default.
const modelCache = new Map(); // provider -> Promise<{ models, default, recommended }>
const modelLists = new Map(); // provider -> the loaded list, for synchronous reads
function getModels(provider) {
  if (!modelCache.has(provider)) {
    const p = api.models(provider)
      .then((list) => { modelLists.set(provider, list); return list; })
      .catch((e) => { modelCache.delete(provider); throw e; });
    modelCache.set(provider, p);
  }
  return modelCache.get(provider);
}

// The Cursor plan only takes Composer and Grok models (the server enforces this in server/cursor.js).
const MODEL_PREFIX = { openai: /^(gpt-|o\d|chatgpt-|ft:)/, xai: /^grok/, anthropic: /^claude-/, cursor: /^(composer|grok)-/i };
/** Guards against a model id from one provider being sent to another. */
function belongsTo(providerId, model) {
  const re = MODEL_PREFIX[providerId];
  return !re || re.test(model);
}

/** The model the user picked by hand for this provider ('' = follow the default). */
function pickedModel(store, pid) {
  const m = store.settings.modelPicks?.[pid];
  return m && belongsTo(pid, m) ? m : '';
}

/** Default and recommended model: from the live model list once loaded, else the server's static values. */
function defaultsFor(store, pid) {
  const conf = store.providers.find((p) => p.id === pid);
  const list = modelLists.get(pid);
  return {
    model: list?.default || conf?.defaultModel || '',
    recommended: list ? list.recommended || '' : conf?.recommendedModel || '',
  };
}

function savePick(store, pid, model) {
  const picks = { ...store.settings.modelPicks };
  if (model && model !== defaultsFor(store, pid).model) picks[pid] = model;
  else delete picks[pid]; // the default model (or nothing) = follow the default
  store.settings.modelPicks = picks;
  store.saveSettings();
}

export function recommendedBadge() {
  return h('span', { class: 'badge badge-rec', title: 'The cheapest model that still does this job well' }, 'Recommended');
}

/** Load the current provider's model list so its live default is used. Resolves true if currentAI() changed. */
export async function loadModelList(store, providerId = store.settings.provider) {
  if (!providerId || modelLists.has(providerId)) return false;
  const before = JSON.stringify(currentAI(store));
  try { await getModels(providerId); } catch { return false; }
  return JSON.stringify(currentAI(store)) !== before;
}

/** The AI settings to send with a job; `recommended` says whether the model is the recommended one. */
export function currentAI(store) {
  const conf = store.providers.find((p) => p.id === store.settings.provider) || store.providers[0];
  if (!conf) return null;
  const d = defaultsFor(store, conf.id);
  const model = pickedModel(store, conf.id) || d.model;
  return {
    provider: conf.id,
    providerLabel: conf.label,
    model,
    recommended: Boolean(model) && model === d.recommended,
    effort: store.settings.efforts?.[conf.id] || '',
  };
}

export function modelPicker(store, { onChange } = {}) {
  const providers = store.providers;
  if (!providers.some((p) => p.id === store.settings.provider)) store.settings.provider = providers[0]?.id || '';
  const providerSel = h('select', { class: 'select', 'aria-label': 'AI provider' }, providers.map((p) => h('option', { value: p.id }, p.label)));
  providerSel.value = store.settings.provider;
  const modelSel = h('select', { class: 'select', 'aria-label': 'Model' });
  const custom = h('input', { class: 'input', placeholder: 'Exact model id, e.g. gpt-6-luna', hidden: true, spellcheck: 'false', 'aria-label': 'Model id' });
  const badgeSlot = h('span', { class: 'field-badge' });
  const recNote = h('div', { class: 'hint', hidden: true });
  const effortSel = h('select', { class: 'select', 'aria-label': 'Reasoning effort' });
  const note = h('div', { class: 'hint' });

  // Badge when the model in use is the recommended one; otherwise a one-click way back to it.
  function showRecommendation() {
    const pid = providerSel.value;
    const d = defaultsFor(store, pid);
    const active = pickedModel(store, pid) || d.model;
    const isRec = Boolean(d.recommended) && active === d.recommended;
    mount(badgeSlot, isRec ? recommendedBadge() : null);
    const offer = Boolean(d.recommended) && !isRec && !modelSel.disabled;
    mount(recNote, offer ? [`Recommended: ${d.recommended}, the cheapest model that still does this job well. `, h('button', { class: 'link-btn', type: 'button', onclick: () => select(d.recommended) }, 'Use it')] : null);
    recNote.hidden = !offer;
  }

  function choose(model) {
    savePick(store, providerSel.value, model);
    showRecommendation();
    onChange?.();
  }

  function select(model) {
    modelSel.value = model;
    custom.hidden = true;
    choose(model);
  }

  async function load() {
    const pid = providerSel.value;
    const conf = providers.find((p) => p.id === pid);
    effortSel.replaceChildren(h('option', { value: '' }, 'Default'), ...(conf?.efforts || []).map((e) => h('option', { value: e }, e)));
    effortSel.value = store.settings.efforts?.[pid] || '';
    effortSel.disabled = !conf?.efforts?.length;
    modelSel.replaceChildren(h('option', { value: '' }, 'Loading models…'));
    modelSel.disabled = true;
    custom.hidden = true;
    note.textContent = '';
    showRecommendation();
    const before = JSON.stringify(currentAI(store));
    const typed = conf?.customModels !== false; // the Cursor plan only offers its listed models
    let models = [];
    try {
      ({ models } = await getModels(pid));
    } catch (e) {
      note.textContent = `Couldn't load the model list (${e.message}).${typed ? ' You can still type a model id.' : ''}`;
    }
    if (providerSel.value !== pid) return; // switched meanwhile
    if (store.settings.modelPicks?.[pid] && !pickedModel(store, pid)) savePick(store, pid, ''); // e.g. a gpt-* id saved under xAI
    const d = defaultsFor(store, pid);
    const current = pickedModel(store, pid) || d.model;
    const label = (id) => (id === d.recommended ? `${id} · Recommended` : id === d.model ? `${id} · Default` : id);
    const ids = [...new Set([d.recommended, current, ...models])].filter(Boolean);
    modelSel.replaceChildren(
      ...ids.map((id) => h('option', { value: id }, label(id))),
      ...(typed ? [h('option', { value: '__custom' }, 'Other model id…')] : []), // replaceChildren would print a null
    );
    modelSel.value = current || (typed ? '__custom' : ids[0] || '');
    modelSel.disabled = false;
    custom.hidden = modelSel.value !== '__custom';
    showRecommendation();
    if (JSON.stringify(currentAI(store)) !== before) onChange?.(); // the live default can differ from the static one
  }

  // Switching provider saves only the provider; load() then shows that provider's own model.
  providerSel.addEventListener('change', () => {
    store.settings.provider = providerSel.value;
    store.saveSettings();
    onChange?.();
    load();
  });
  modelSel.addEventListener('change', () => {
    custom.hidden = modelSel.value !== '__custom';
    if (!custom.hidden) custom.focus();
    else choose(modelSel.value);
  });
  custom.addEventListener('change', () => { if (custom.value.trim()) choose(custom.value.trim()); });
  effortSel.addEventListener('change', () => {
    store.settings.efforts = { ...store.settings.efforts, [providerSel.value]: effortSel.value };
    store.saveSettings();
    onChange?.();
  });
  load();

  return h('div', { class: 'model-picker' },
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Provider'), providerSel),
    h('div', { class: 'field' },
      h('div', { class: 'field-head' }, h('span', { class: 'label' }, 'Model'), badgeSlot),
      modelSel, custom, recNote),
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Reasoning effort'), effortSel),
    note);
}

// ---------- small form helpers ----------
export function textarea(value, { rows = 2, placeholder = '', onInput, className = '', label } = {}) {
  const ta = h('textarea', { class: `textarea ${className}`.trim(), rows, placeholder, value, spellcheck: 'true', 'aria-label': label || placeholder || undefined });
  ta.addEventListener('input', () => { autosize(ta); onInput?.(ta.value); });
  requestAnimationFrame(() => autosize(ta));
  return ta;
}

export function checkbox(label, checked, onChange, title) {
  const input = h('input', { type: 'checkbox', checked });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'check', title }, input, h('span', null, label));
}

export function segmented(options, value, onChange, label) {
  const wrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  const render = (v) => {
    wrap.replaceChildren(...options.map((o) => h('button', {
      type: 'button',
      role: 'radio',
      'aria-checked': String(o.value === v),
      class: o.value === v ? 'active' : '',
      onclick: () => { render(o.value); onChange(o.value); },
    }, o.label)));
  };
  render(value);
  return wrap;
}

/** Split "a, b (c, d), e" on top-level commas/semicolons only. */
export function splitItems(s) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of String(s)) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    if ((ch === ',' || ch === ';' || ch === '\n') && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
