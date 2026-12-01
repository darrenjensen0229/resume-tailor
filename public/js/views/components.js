import { api } from '../api.js';
import { autosize, h, icon } from '../util.js';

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
const modelCache = new Map();
function getModels(provider) {
  if (!modelCache.has(provider)) {
    const p = api.models(provider).catch((e) => { modelCache.delete(provider); throw e; });
    modelCache.set(provider, p);
  }
  return modelCache.get(provider);
}

const MODEL_PREFIX = { openai: /^(gpt-|o\d|chatgpt-|ft:)/, xai: /^grok/, anthropic: /^claude-/ };
/** Guards against a model id from one provider being sent to another. */
function belongsTo(providerId, model) {
  const re = MODEL_PREFIX[providerId];
  return !re || re.test(model);
}

/**
 * Make sure a concrete model is saved for the provider: the user's choice, else the live suggestion
 * from the provider's model list. Keeps the header chip and the model actually sent in sync.
 */
export async function ensureModel(store, providerId = store.settings.provider) {
  const saved = store.settings.models?.[providerId];
  if (!providerId || (saved && belongsTo(providerId, saved))) return false;
  try {
    const list = await getModels(providerId);
    const now = store.settings.models?.[providerId];
    if (!list.default || (now && belongsTo(providerId, now))) return false;
    store.settings.models = { ...store.settings.models, [providerId]: list.default };
    store.saveSettings();
    return true;
  } catch {
    return false;
  }
}

/** The AI settings to send with a job. */
export function currentAI(store) {
  const conf = store.providers.find((p) => p.id === store.settings.provider) || store.providers[0];
  if (!conf) return null;
  const saved = store.settings.models?.[conf.id];
  return {
    provider: conf.id,
    providerLabel: conf.label,
    model: saved && belongsTo(conf.id, saved) ? saved : conf.defaultModel,
    effort: store.settings.efforts?.[conf.id] || '',
  };
}

export function modelPicker(store, { onChange } = {}) {
  const providers = store.providers;
  if (!providers.some((p) => p.id === store.settings.provider)) store.settings.provider = providers[0]?.id || '';
  const providerSel = h('select', { class: 'select', 'aria-label': 'AI provider' }, providers.map((p) => h('option', { value: p.id }, p.label)));
  providerSel.value = store.settings.provider;
  const modelSel = h('select', { class: 'select', 'aria-label': 'Model' });
  const custom = h('input', { class: 'input', placeholder: 'Exact model id, e.g. gpt-5.6', hidden: true, spellcheck: 'false' });
  const effortSel = h('select', { class: 'select', 'aria-label': 'Reasoning effort' });
  const note = h('div', { class: 'hint' });

  const persist = () => {
    const pid = providerSel.value;
    store.settings.provider = pid;
    store.settings.models = { ...store.settings.models };
    store.settings.efforts = { ...store.settings.efforts, [pid]: effortSel.value };
    const model = modelSel.value === '__custom' ? custom.value.trim() : modelSel.value;
    if (model) store.settings.models[pid] = model;
    store.saveSettings();
    onChange?.();
  };

  async function load() {
    const pid = providerSel.value;
    const conf = providers.find((p) => p.id === pid);
    effortSel.replaceChildren(h('option', { value: '' }, 'Default'), ...(conf?.efforts || []).map((e) => h('option', { value: e }, e)));
    effortSel.value = store.settings.efforts?.[pid] || '';
    effortSel.disabled = !conf?.efforts?.length;
    modelSel.replaceChildren(h('option', { value: '' }, 'Loading models…'));
    modelSel.disabled = true;
    note.textContent = '';
    let list;
    try {
      list = await getModels(pid);
    } catch (e) {
      list = { models: [], default: conf?.defaultModel };
      note.textContent = `Couldn't load the model list (${e.message}). You can still type a model id.`;
    }
    if (providerSel.value !== pid) return; // switched meanwhile
    if (store.settings.models?.[pid] && !belongsTo(pid, store.settings.models[pid])) {
      store.settings.models = { ...store.settings.models, [pid]: '' }; // e.g. a gpt-* id saved under xAI
    }
    if (!store.settings.models?.[pid] && list.default) {
      store.settings.models = { ...store.settings.models, [pid]: list.default };
      store.saveSettings();
      onChange?.();
    }
    const current = store.settings.models?.[pid] || conf?.defaultModel || '';
    const ids = [...new Set([...(list.models.includes(current) ? [] : [current]), ...list.models])].filter(Boolean);
    modelSel.replaceChildren(
      ...ids.map((id) => h('option', { value: id }, id === list.default ? `${id} (suggested)` : id)),
      h('option', { value: '__custom' }, 'Other model id…'),
    );
    modelSel.value = current || '__custom';
    modelSel.disabled = false;
    custom.hidden = modelSel.value !== '__custom';
  }

  // Switching provider saves only the provider; load() then picks that provider's own model.
  providerSel.addEventListener('change', () => {
    store.settings.provider = providerSel.value;
    store.saveSettings();
    onChange?.();
    load();
  });
  modelSel.addEventListener('change', () => {
    custom.hidden = modelSel.value !== '__custom';
    if (!custom.hidden) custom.focus();
    else persist();
  });
  custom.addEventListener('change', persist);
  effortSel.addEventListener('change', persist);
  load();

  return h('div', { class: 'model-picker' },
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Provider'), providerSel),
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Model'), modelSel, custom),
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
