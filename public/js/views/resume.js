// Step 1 — the master resume: upload/paste once, structure with AI, verify, reuse forever.
import { api } from '../api.js';
import { readResumeFile } from '../extract.js';
import { dateRange, normalizeResume, resumeStats, cleanUrl } from '../resume-model.js';
import { download, fmtDate, h, icon, toast } from '../util.js';
import { confirmDialog, currentAI, modelPicker, openModal, progressPanel } from './components.js';

export function renderResumeStep(root, ctx) {
  const { store } = ctx;
  if (store.pending) return renderPending(root, ctx);
  if (!store.master || ctx.replacing) return renderUpload(root, ctx);
  return renderMaster(root, ctx);
}

function pageHead(title, sub, ...actions) {
  return h('div', { class: 'page-head' }, h('div', null, h('h1', { class: 'page-title' }, title), sub ? h('p', { class: 'page-sub' }, sub) : null), actions.length ? h('div', { class: 'page-actions' }, actions) : null);
}

// ---------------------------------------------------------------------------------------------
function renderUpload(root, ctx) {
  const { store } = ctx;
  const fileInput = h('input', { type: 'file', accept: '.pdf,.docx,.txt,.md,.json,application/pdf', hidden: true });
  const status = h('div', { class: 'dz-status', role: 'status' });

  const handleFile = async (file) => {
    if (!file) return;
    status.textContent = `Reading ${file.name}…`;
    drop.classList.add('busy');
    try {
      const out = await readResumeFile(file);
      if (out.kind === 'json') {
        const data = out.data;
        if (data?.app === 'resume-tailor') {
          store.importAll(data);
          toast('Backup imported.', { type: 'success' });
        } else {
          const r = normalizeResume(data.resume || data);
          if (!r.experience.length && !r.education.length) throw new Error("That JSON doesn't look like a resume exported from this app.");
          store.setMaster(r, { fileName: file.name });
          toast('Master resume loaded.', { type: 'success' });
        }
        ctx.replacing = false;
        ctx.render();
        return;
      }
      store.pending = { text: out.text, fileName: file.name };
      ctx.render();
    } catch (e) {
      status.textContent = '';
      toast(e.message, { type: 'error', timeout: 8000 });
    } finally {
      drop.classList.remove('busy');
    }
  };
  fileInput.addEventListener('change', () => handleFile(fileInput.files[0]));

  const drop = h('div', {
    class: 'dropzone',
    tabindex: '0',
    role: 'button',
    'aria-label': 'Upload your resume file',
    onclick: () => fileInput.click(),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
    ondragover: (e) => { e.preventDefault(); drop.classList.add('drag'); },
    ondragleave: () => drop.classList.remove('drag'),
    ondrop: (e) => { e.preventDefault(); drop.classList.remove('drag'); handleFile(e.dataTransfer.files[0]); },
  },
  h('div', { class: 'dz-icon' }, icon('upload', 28)),
  h('div', { class: 'dz-title' }, 'Drop your full, detailed resume'),
  h('div', { class: 'dz-sub' }, 'PDF, DOCX, TXT or Markdown — or a JSON / backup exported from this app'),
  h('span', { class: 'btn btn-primary btn-sm' }, 'Choose a file'),
  status);

  const paste = h('textarea', { class: 'textarea mono', rows: 12, placeholder: 'Paste the full text of your resume here…' });
  const pasteBox = h('details', { class: 'paste-box' },
    h('summary', null, 'Or paste the text instead'),
    paste,
    h('div', { class: 'row-end' }, h('button', {
      class: 'btn btn-primary btn-sm',
      type: 'button',
      onclick: () => {
        if (paste.value.trim().length < 80) return toast('That looks too short to be a full resume.', { type: 'error' });
        store.pending = { text: paste.value.trim(), fileName: 'Pasted text' };
        ctx.render();
      },
    }, 'Use this text')));

  root.replaceChildren(h('div', { class: 'page page-narrow' },
    pageHead(ctx.replacing ? 'Replace your master resume' : 'Start with your master resume',
      'Upload your long, detailed resume once. It becomes the source of truth: every tailored version is rewritten from it, and company names, titles, dates, education and contact details are always copied from it word for word.',
      ctx.replacing ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { ctx.replacing = false; ctx.render(); } }, 'Cancel') : null),
    h('div', { class: 'card' }, h('div', { class: 'card-body' }, drop, fileInput, pasteBox)),
    h('p', { class: 'fine' }, icon('lock', 14), ' Your file is read in this browser. Only its text is sent (through your server) to the AI provider you choose.')));
}

// ---------------------------------------------------------------------------------------------
function renderPending(root, ctx) {
  const { store } = ctx;
  const pending = store.pending;
  const count = h('span', { class: 'hint' });
  const ta = h('textarea', { class: 'textarea mono extracted', rows: 22, value: pending.text, spellcheck: 'false', 'aria-label': 'Extracted resume text' });
  const updateCount = () => { count.textContent = `${ta.value.length.toLocaleString()} characters`; pending.text = ta.value; };
  ta.addEventListener('input', updateCount);
  updateCount();

  const foot = h('div', { class: 'card-foot' });
  const picker = modelPicker(store, { onChange: () => ctx.renderShell() });
  const run = async () => {
    const ai = currentAI(store);
    if (!ai) return toast('No AI provider is configured on the server.', { type: 'error' });
    const ac = new AbortController();
    const progress = progressPanel({ title: 'Building your master resume', providerLabel: ai.providerLabel, onCancel: () => ac.abort() });
    foot.replaceChildren(progress.el);
    ta.readOnly = true;
    try {
      const { resume } = await api.extract({ text: ta.value, provider: ai.provider, model: ai.model, effort: ai.effort }, { onProgress: progress.update, signal: ac.signal });
      store.setMaster(resume, { fileName: pending.fileName });
      store.pending = null;
      ctx.replacing = false;
      toast('Master resume ready — check the locked facts below.', { type: 'success' });
      ctx.render();
    } catch (e) {
      if (e.name === 'AbortError') toast('Cancelled.');
      else toast(e.message, { type: 'error', timeout: 10000 });
      ta.readOnly = false;
      foot.replaceChildren(...footButtons());
    } finally {
      progress.stop();
    }
  };
  const footButtons = () => [
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { store.pending = null; ctx.render(); } }, 'Cancel'),
    h('div', { class: 'grow' }),
    h('button', { class: 'btn btn-primary', type: 'button', onclick: run }, icon('sparkles'), 'Structure with AI'),
  ];
  foot.replaceChildren(...footButtons());

  root.replaceChildren(h('div', { class: 'page page-narrow' },
    pageHead('Check the extracted text', `From “${pending.fileName}”. Fix anything garbled (two-column PDFs sometimes mix lines), then let the AI structure it. It keeps your wording and every fact (names, companies, titles, dates, numbers); it only fixes typos and extraction glitches, and may reorder bullets within a role.`),
    h('div', { class: 'card' },
      h('div', { class: 'card-body' }, ta, h('div', { class: 'row-between' }, count, h('span', { class: 'hint' }, 'Tip: you can also paste extra achievements here.'))),
      h('details', { class: 'card-sub' }, h('summary', null, 'AI model for this step'), picker),
      foot)));
  ta.focus();
}

// ---------------------------------------------------------------------------------------------
function renderMaster(root, ctx) {
  const { store } = ctx;
  const m = store.master;
  const st = resumeStats(m);

  const editJson = () => {
    const ta = h('textarea', { class: 'textarea mono json-editor', rows: 26, value: JSON.stringify(m, null, 2), spellcheck: 'false', 'aria-label': 'Master resume JSON' });
    const err = h('div', { class: 'form-error' });
    openModal({
      title: 'Edit master resume (JSON)',
      wide: true,
      body: [h('p', { class: 'hint' }, 'Fix any field the AI got wrong. Keep the "id" values — tailored versions refer to them.'), ta, err],
      actions: [
        { label: 'Cancel' },
        {
          label: 'Save',
          class: 'btn-primary',
          onClick: () => {
            try {
              const r = normalizeResume(JSON.parse(ta.value));
              if (!r.experience.length && !r.education.length) throw new Error('No experience or education found.');
              store.setMaster(r);
              toast('Master resume saved.', { type: 'success' });
              ctx.render();
              return true;
            } catch (e) {
              err.textContent = `Not saved: ${e.message}`;
              return false;
            }
          },
        },
      ],
    });
  };

  const lockedRow = (label, value) => (value ? h('div', { class: 'kv' }, h('span', { class: 'kv-k' }, label), h('span', { class: 'kv-v' }, value)) : null);

  const roleRows = m.experience.map((e) => h('details', { class: 'fact' },
    h('summary', null,
      h('span', { class: 'fact-main' }, h('strong', null, e.title || '—'), h('span', { class: 'muted' }, ` · ${e.company}`)),
      h('span', { class: 'fact-side' }, dateRange(e), e.location ? ` · ${e.location}` : '', h('span', { class: 'badge' }, `${e.bullets.length} bullets`))),
    h('ul', { class: 'fact-bullets' }, e.bullets.map((b) => h('li', null, b)))));

  const simpleRows = (items, fmt) => items.map((x) => h('div', { class: 'fact fact-flat' }, fmt(x)));

  root.replaceChildren(h('div', { class: 'page' },
    pageHead('Your master resume',
      `${m.basics.name || 'Unnamed'} · ${st.roles} roles · ${st.bullets} bullets · ${st.skills} skills · ~${st.words.toLocaleString()} words${store.masterMeta?.updatedAt ? ` · updated ${fmtDate(store.masterMeta.updatedAt)}` : ''}`,
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: editJson }, icon('code'), 'Edit JSON'),
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => download('master-resume.json', JSON.stringify(m, null, 2), 'application/json') }, icon('download'), 'Download'),
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { ctx.replacing = true; ctx.render(); } }, icon('upload'), 'Replace'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.go('job') }, 'Next: job description', icon('right'))),
    h('div', { class: 'callout' }, icon('lock', 16), h('span', null, 'Everything below is ', h('strong', null, 'locked'), ': tailoring rewrites and trims bullets, summary and skills, but always copies these companies, titles, dates, locations, education and contact details exactly as shown. Check them once.')),
    h('div', { class: 'master-grid' },
      h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'Experience')), h('div', { class: 'card-body facts' }, roleRows)),
      h('div', { class: 'stack' },
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'Contact')),
          h('div', { class: 'card-body' },
            lockedRow('Name', m.basics.name), lockedRow('Headline', m.basics.headline), lockedRow('Email', m.basics.email),
            lockedRow('Phone', m.basics.phone), lockedRow('Location', m.basics.location),
            m.basics.links.map((l) => lockedRow(l.label || 'Link', cleanUrl(l.url))))),
        m.education.length ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'Education')),
          h('div', { class: 'card-body facts' }, simpleRows(m.education, (e) => [h('strong', null, e.degree || e.institution), h('div', { class: 'muted' }, [e.institution, dateRange(e), e.location].filter(Boolean).join(' · '))]))) : null,
        m.projects.length ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'Projects')),
          h('div', { class: 'card-body facts' }, simpleRows(m.projects, (p) => [h('strong', null, p.name), h('div', { class: 'muted' }, [p.subtitle, dateRange(p)].filter(Boolean).join(' · '))]))) : null,
        m.certifications.length ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'Certifications')),
          h('div', { class: 'card-body facts' }, simpleRows(m.certifications, (c) => [h('strong', null, c.name), h('div', { class: 'muted' }, [c.issuer, c.date].filter(Boolean).join(' · '))]))) : null,
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'Skills')),
          h('div', { class: 'card-body' }, m.skills.map((g) => h('div', { class: 'skill-group' }, g.category ? h('div', { class: 'label' }, g.category) : null, h('div', { class: 'chips' }, g.items.map((s) => h('span', { class: 'chip' }, s))))))),
        m.other.length ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'Other sections')),
          h('div', { class: 'card-body facts' }, simpleRows(m.other, (o) => [h('strong', null, o.title), h('div', { class: 'muted' }, o.items.join(' · '))]))) : null,
        h('button', {
          class: 'btn btn-ghost btn-danger-text',
          type: 'button',
          onclick: async () => {
            if (await confirmDialog({ title: 'Delete master resume?', message: 'This removes it from this browser. Tailored versions in your history stay.', confirmLabel: 'Delete', danger: true })) {
              store.setMaster(null);
              ctx.render();
            }
          },
        }, icon('trash'), 'Delete master resume')))));
}
