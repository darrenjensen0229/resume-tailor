// Step 2 — paste the job description, choose options, tailor.
import { api } from '../api.js';
import { debounce, h, icon, mount, toast } from '../util.js';
import { checkbox, currentAI, modelPicker, progressPanel, recommendedBadge, segmented } from './components.js';

export const LENGTH_OPTIONS = [
  { value: 'tight', label: '1 page · tight' },
  { value: 'standard', label: '1 page · full' },
  { value: 'two', label: '2 pages' },
];

export function renderJobStep(root, ctx) {
  const { store } = ctx;
  const job = store.job;
  const o = job.options;
  const saveJob = debounce(() => store.saveJob(), 300);

  const count = h('span', { class: 'hint' });
  const jd = h('textarea', {
    class: 'textarea jd',
    rows: 22,
    value: job.jd,
    placeholder: 'Paste the full job description: title, responsibilities, requirements, nice-to-haves…',
    'aria-label': 'Job description',
  });
  const updateCount = () => {
    const words = jd.value.trim() ? jd.value.trim().split(/\s+/).length : 0;
    count.textContent = `${words.toLocaleString()} words`;
  };
  jd.addEventListener('input', () => { job.jd = jd.value; updateCount(); saveJob(); });
  jd.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') run(); });
  updateCount();

  const instructions = h('textarea', {
    class: 'textarea',
    rows: 3,
    value: o.instructions,
    placeholder: 'Optional, e.g. "Emphasize leadership and payments work. Keep UK spelling."',
    'aria-label': 'Extra instructions',
  });
  instructions.addEventListener('input', () => { o.instructions = instructions.value; saveJob(); });

  const runBtn = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', onclick: () => run() }, icon('sparkles'), 'Tailor my resume');
  const runArea = h('div', { class: 'run-area' }, runBtn, h('div', { class: 'hint center' }, 'Ctrl + Enter from the job description also works.'));

  const modelNow = h('span', { class: 'model-now' });
  const showAI = () => {
    const ai = currentAI(store);
    mount(modelNow,
      h('span', { class: 'hint model-now-text' }, ai ? `${ai.providerLabel} · ${ai.model}${ai.effort ? ` · ${ai.effort}` : ''}` : 'Not configured'),
      ai?.recommended ? recommendedBadge() : null);
  };
  showAI();

  const last = store.current();
  const lastLink = last && last.jd.trim() === job.jd.trim() && job.jd.trim()
    ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => ctx.go('review') }, icon('history'), 'Open the version you already made for this job')
    : null;

  async function run() {
    if (runBtn.disabled) return;
    if (!store.master) return ctx.go('resume');
    if (jd.value.trim().length < 60) {
      toast('Paste the full job description first.', { type: 'error' });
      jd.focus();
      return;
    }
    const ai = currentAI(store);
    if (!ai) return toast('No AI provider is configured on the server.', { type: 'error' });
    const ac = new AbortController();
    const progress = progressPanel({ title: 'Tailoring your resume', providerLabel: `${ai.providerLabel} · ${ai.model}`, onCancel: () => ac.abort() });
    runBtn.disabled = true;
    jd.readOnly = true;
    runArea.replaceChildren(progress.el);
    try {
      const options = { ...o };
      const result = await api.tailor(
        { master: store.master, jd: jd.value, options, provider: ai.provider, model: ai.model, effort: ai.effort },
        { onProgress: progress.update, signal: ac.signal },
      );
      store.createDoc(result, { jd: jd.value, options, provider: ai.provider, model: ai.model });
      toast('Tailored! Review, pick a template, and download.', { type: 'success' });
      ctx.go('review');
    } catch (e) {
      if (e.name === 'AbortError') toast('Cancelled.');
      else toast(e.message, { type: 'error', timeout: 12000 });
      runBtn.disabled = false;
      jd.readOnly = false;
      runArea.replaceChildren(runBtn);
    } finally {
      progress.stop();
    }
  }

  root.replaceChildren(h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', null, h('h1', { class: 'page-title' }, 'Job description'), h('p', { class: 'page-sub' }, 'The AI rewrites and shortens your master resume for this posting. It never changes companies, titles, dates or contact details, and it flags anything it can’t trace back to your master resume.')),
      h('div', { class: 'page-actions' }, lastLink)),
    h('div', { class: 'job-grid' },
      h('div', { class: 'card' },
        h('div', { class: 'card-body' }, jd, h('div', { class: 'row-between' }, count,
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { jd.value = ''; job.jd = ''; updateCount(); store.saveJob(); jd.focus(); } }, 'Clear')))),
      h('div', { class: 'stack' },
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'Options')),
          h('div', { class: 'card-body stack-sm' },
            h('div', { class: 'field' }, h('span', { class: 'label' }, 'Target length'), segmented(LENGTH_OPTIONS, o.length, (v) => { o.length = v; store.saveJob(); }, 'Target length')),
            checkbox('Keep every job (no gaps — older roles just get fewer bullets)', o.keepAllJobs, (v) => { o.keepAllJobs = v; store.saveJob(); }),
            checkbox('Write a summary tailored to this job', o.includeSummary, (v) => { o.includeSummary = v; store.saveJob(); }),
            checkbox('Tailor the headline under my name', o.aiHeadline, (v) => { o.aiHeadline = v; store.saveJob(); }, 'Otherwise the headline from your master resume is kept'),
            h('label', { class: 'field' }, h('span', { class: 'label' }, 'Extra instructions'), instructions))),
        h('details', { class: 'card card-details' },
          h('summary', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'AI model'), modelNow),
          h('div', { class: 'card-body' }, modelPicker(store, { onChange: () => { showAI(); ctx.renderShell(); } }))),
        runArea))));
  if (!job.jd) jd.focus();
}
