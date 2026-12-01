// Step 3 — review & edit the tailored resume, switch template, fit the page, export.
import { copyText, debounce, download, fileSafe, fmtDate, h, icon, mount, toast } from '../util.js';
import { cleanUrl, containsTerm, dateRange, factCheck, keywordCoverage, resumePlainText, sectionTitle } from '../resume-model.js';
import { ACCENTS, MARGINS, PAPERS, TEMPLATES, defaultDesign, pageMetrics, renderResume } from '../templates.js';
import { fitDesign, measure, printResume, trimToFit } from '../preview.js';
import { checkbox, confirmDialog, openModal, segmented, splitItems, textarea } from './components.js';

const THUMB_W = 92;
const FONT_FAMILIES = ['Source Serif 4', 'Inter', 'Source Sans 3', 'EB Garamond'];
let fontsPreloaded;
function preloadFonts() {
  fontsPreloaded ||= Promise.all(FONT_FAMILIES.flatMap((f) => [`400 12px "${f}"`, `700 12px "${f}"`, `italic 400 12px "${f}"`, `600 12px "${f}"`].map((spec) => document.fonts.load(spec).catch(() => null))));
  return fontsPreloaded;
}

export function renderReviewStep(root, ctx) {
  const { store } = ctx;
  const doc = store.current();
  if (!doc) return renderEmpty(root, ctx);

  doc.design = { ...defaultDesign(store.settings), ...doc.design };
  if (!doc.design.targetPages) doc.design.targetPages = doc.options?.length === 'two' ? 2 : 1;
  const source = store.master || doc.aiResume; // facts are checked against your master resume
  let undo = null;

  const save = debounce(() => store.touch(doc), 400);
  const warnEls = new Map();

  // ---------------- layout ----------------
  const editor = h('div', { class: 'editor-col' });
  const matchHost = h('div');
  const sheet = h('div', { class: 'sheet' });
  const sheetWrap = h('div', { class: 'sheet-wrap' }, sheet);
  const status = h('div', { class: 'page-status' });
  const gallery = h('div', { class: 'tpl-gallery', role: 'radiogroup', 'aria-label': 'Template' });
  const designHost = h('div');
  const undoBtn = h('button', { class: 'btn btn-ghost', type: 'button', hidden: true, onclick: doUndo }, icon('undo'), 'Undo');

  const defaultFileName = () => [doc.resume.basics.name, doc.company, doc.role].filter(Boolean).join(' - ') || 'Resume';
  const fileNameInput = h('input', { class: 'input filename', value: doc.fileName || defaultFileName(), spellcheck: 'false', 'aria-label': 'PDF file name' });
  fileNameInput.addEventListener('input', () => { doc.fileName = fileNameInput.value; save(); });
  const currentFileName = () => fileSafe(fileNameInput.value) || 'Resume';

  const title = [doc.company, doc.role].filter(Boolean).join(' — ') || 'Tailored resume';
  root.replaceChildren(h('div', { class: 'page page-wide' },
    h('div', { class: 'review-top' },
      h('div', { class: 'review-title' },
        h('h1', { class: 'page-title' }, title),
        h('div', { class: 'page-sub' }, `${fmtDate(doc.createdAt)} · ${doc.model || doc.provider}`)),
      h('div', { class: 'review-actions' },
        undoBtn,
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: resetToAI, title: 'Discard your edits' }, icon('refresh'), 'Reset'),
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: retailor, title: 'Edit the job description or options and run again' }, icon('sparkles'), 'Re-tailor'),
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: copyAsText, title: 'Copy as plain text for application forms' }, icon('copy'), 'Copy text'),
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: downloadJson, title: 'Download this version as JSON' }, icon('code'), 'JSON'))),
    h('div', { class: 'review-grid' },
      editor,
      h('aside', { class: 'preview-col', 'aria-label': 'Preview and export' },
        h('div', { class: 'preview-sticky' },
          h('div', { class: 'export-bar' },
            h('label', { class: 'filename-wrap' }, h('span', { class: 'label' }, 'File name'), fileNameInput, h('span', { class: 'hint' }, '.pdf')),
            h('button', { class: 'btn btn-primary', type: 'button', onclick: downloadPdf }, icon('download'), 'Download PDF')),
          h('div', { class: 'label' }, 'Template'),
          gallery,
          designHost,
          status,
          sheetWrap)))));

  // ---------------- helpers ----------------
  const card = (heading, body, { sub, actions, cls } = {}) => h('section', { class: `card ${cls || ''}`.trim() },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, heading), sub ? h('span', { class: 'hint' }, sub) : null, actions ? h('div', { class: 'card-actions' }, actions) : null),
    h('div', { class: 'card-body' }, body));

  const warnLine = (key) => {
    const el = h('div', { class: 'warn-line', hidden: true });
    warnEls.set(key, el);
    return el;
  };

  const iconBtn = (name, label, onclick, disabled) => h('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, disabled, onclick }, icon(name, 16));

  const addFromSelect = (placeholder, values, onPick) => {
    const sel = h('select', { class: 'select select-sm', 'aria-label': placeholder },
      h('option', { value: '' }, placeholder), values.map((v, i) => h('option', { value: String(i) }, v.length > 110 ? `${v.slice(0, 107)}…` : v)));
    sel.addEventListener('change', () => { if (sel.value !== '') onPick(values[Number(sel.value)]); });
    return sel;
  };

  const renderMatchSoon = debounce(() => renderMatch(), 250);
  const updateWarningsSoon = debounce(() => updateWarnings(), 250);
  const previewSoon = debounce(() => renderPreview(), 120);
  const gallerySoon = debounce(() => renderGallery(), 700);

  function changed({ rebuild = false } = {}) {
    save();
    if (rebuild) buildEditor();
    else { renderMatchSoon(); updateWarningsSoon(); }
    previewSoon();
    gallerySoon();
  }

  function snapshot() {
    undo = { resume: JSON.parse(JSON.stringify(doc.resume)), design: { ...doc.design } };
    undoBtn.hidden = false;
  }

  function doUndo() {
    if (!undo) return;
    doc.resume = undo.resume;
    doc.design = undo.design;
    undo = null;
    undoBtn.hidden = true;
    save();
    buildEditor();
    buildDesign();
    renderPreview();
    renderGallery();
  }

  // ---------------- editor ----------------
  function buildEditor() {
    warnEls.clear();
    const y = window.scrollY;
    mount(editor, matchHost, headerCard(), summaryCard(), skillsCard(), entriesCard('experience'), entriesCard('projects'), educationCard(), certsCard(), otherCards(), sectionsCard());
    renderMatch();
    updateWarnings();
    window.scrollTo({ top: y });
  }

  function headerCard() {
    const b = doc.resume.basics;
    const contact = [b.name, b.email, b.phone, b.location, ...b.links.map((l) => cleanUrl(l.url))].filter(Boolean).join(' · ');
    const masterBasics = store.master?.basics;
    const outOfSync = masterBasics && JSON.stringify({ ...masterBasics, headline: '' }) !== JSON.stringify({ ...b, headline: '' });
    const headline = h('input', { class: 'input', value: b.headline, placeholder: 'Professional headline (optional)', 'aria-label': 'Headline' });
    headline.addEventListener('input', () => { b.headline = headline.value; changed(); });
    return card('Header', [
      h('div', { class: 'locked-info' }, icon('lock', 14), h('span', null, contact || 'No contact details'),
        outOfSync ? h('button', { class: 'link', type: 'button', onclick: () => { doc.resume.basics = { ...masterBasics, headline: b.headline }; changed({ rebuild: true }); } }, 'Update from master') : null),
      h('label', { class: 'field' }, h('span', { class: 'label' }, 'Headline'), headline),
      warnLine('headline'),
    ]);
  }

  function summaryCard() {
    const r = doc.resume;
    const words = h('span', { class: 'hint' });
    const count = () => { words.textContent = `${r.summary.trim() ? r.summary.trim().split(/\s+/).length : 0} words`; };
    const ta = textarea(r.summary, { rows: 3, placeholder: 'No summary (the section is hidden when empty)', label: 'Summary', onInput: (v) => { r.summary = v; count(); changed(); } });
    count();
    return card('Summary', [ta, warnLine('summary')], { sub: words });
  }

  function skillsCard() {
    const groups = doc.resume.skills;
    const used = new Set(groups.flatMap((g) => g.items.map((s) => s.toLowerCase())));
    const unused = (source.skills || []).flatMap((g) => g.items).filter((s) => !used.has(s.toLowerCase()));
    const rows = groups.map((g, gi) => {
      const cat = h('input', { class: 'input input-sm skill-cat', value: g.category, placeholder: 'Category', 'aria-label': 'Skill category' });
      cat.addEventListener('input', () => { g.category = cat.value; changed(); });
      return h('div', { class: 'skill-edit' },
        cat,
        textarea(g.items.join(', '), { rows: 1, label: 'Skills, comma separated', onInput: (v) => { g.items = splitItems(v); changed(); } }),
        iconBtn('x', 'Remove group', () => { groups.splice(gi, 1); changed({ rebuild: true }); }));
    });
    const addSkill = (skill) => {
      const masterCat = (source.skills || []).find((g) => g.items.includes(skill))?.category;
      let target = groups.find((g) => g.category && g.category === masterCat) || groups[groups.length - 1];
      if (!target) { target = { category: masterCat || '', items: [] }; groups.push(target); }
      target.items.push(skill);
      changed({ rebuild: true });
    };
    return card('Skills', [
      rows,
      h('div', { class: 'row-start' },
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { groups.push({ category: '', items: [] }); changed({ rebuild: true }); } }, icon('plus'), 'Add group'),
        unused.length ? addFromSelect(`Add a skill from your master (${unused.length})…`, unused, addSkill) : null),
    ], { sub: 'Comma separated' });
  }

  function bulletRow(entry, j, key) {
    const ta = textarea(entry.bullets[j], { rows: 1, className: 'bullet-text', label: `Bullet ${j + 1}`, onInput: (v) => { entry.bullets[j] = v; changed(); } });
    return h('div', { class: 'bullet-row' },
      h('span', { class: 'bullet-dot', 'aria-hidden': 'true' }, '•'),
      h('div', { class: 'bullet-main' }, ta, warnLine(key)),
      h('div', { class: 'bullet-tools' },
        iconBtn('up', 'Move up', () => { [entry.bullets[j - 1], entry.bullets[j]] = [entry.bullets[j], entry.bullets[j - 1]]; changed({ rebuild: true }); }, j === 0),
        iconBtn('down', 'Move down', () => { [entry.bullets[j + 1], entry.bullets[j]] = [entry.bullets[j], entry.bullets[j + 1]]; changed({ rebuild: true }); }, j === entry.bullets.length - 1),
        iconBtn('trash', 'Remove bullet', () => { entry.bullets.splice(j, 1); changed({ rebuild: true }); })));
  }

  function entriesCard(kind) {
    const list = doc.resume[kind];
    if (!list.length) return null;
    const srcList = source[kind] || [];
    const prefix = kind === 'experience' ? 'exp' : 'proj';
    const cards = list.map((e) => {
      const src = srcList.find((s) => s.id === e.id);
      const include = h('input', { type: 'checkbox', checked: !e.hidden, 'aria-label': 'Include in resume' });
      include.addEventListener('change', () => {
        if (include.checked) delete e.hidden;
        else e.hidden = true;
        changed({ rebuild: true });
      });
      const head = kind === 'experience'
        ? [h('strong', null, e.title || '—'), h('span', null, ` — ${e.company}`)]
        : [h('strong', null, e.name), e.subtitle ? h('span', null, ` — ${e.subtitle}`) : null];
      const meta = [dateRange(e), kind === 'experience' ? e.location : e.link ? cleanUrl(e.link) : ''].filter(Boolean).join(' · ');
      const unusedOriginal = (src?.bullets || []).filter((b) => !e.bullets.includes(b));
      return h('div', { class: `entry-card${e.hidden ? ' is-hidden' : ''}` },
        h('div', { class: 'entry-head' },
          h('label', { class: 'entry-include', title: 'Include in resume' }, include),
          h('div', { class: 'entry-title' }, h('div', null, head), h('div', { class: 'entry-meta' }, icon('lock', 12), ` ${meta || 'no dates'}`)),
          h('span', { class: 'badge', title: 'Bullets' }, String(e.bullets.length))),
        e.hidden ? null : h('div', { class: 'bullets' }, e.bullets.map((_, j) => bulletRow(e, j, `${prefix}:${e.id}:${j}`))),
        e.hidden ? null : h('div', { class: 'entry-tools' },
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { e.bullets.push(''); changed({ rebuild: true }); } }, icon('plus'), 'Add bullet'),
          unusedOriginal.length ? addFromSelect(`Add an original bullet (${unusedOriginal.length})…`, unusedOriginal, (b) => { e.bullets.push(b); changed({ rebuild: true }); }) : null));
    });
    return card(kind === 'experience' ? 'Experience' : 'Projects', cards, { sub: kind === 'experience' ? 'Company, title, dates and location are locked' : 'Untick to leave a project out' });
  }

  function educationCard() {
    const list = doc.resume.education;
    if (!list.length) return null;
    return card('Education', list.map((e) => h('div', { class: `entry-card${e.hidden ? ' is-hidden' : ''}` },
      h('div', { class: 'entry-head' },
        h('label', { class: 'entry-include', title: 'Include in resume' }, (() => {
          const c = h('input', { type: 'checkbox', checked: !e.hidden, 'aria-label': 'Include in resume' });
          c.addEventListener('change', () => { if (c.checked) delete e.hidden; else e.hidden = true; changed({ rebuild: true }); });
          return c;
        })()),
        h('div', { class: 'entry-title' }, h('div', null, h('strong', null, e.degree || e.institution), e.degree ? ` — ${e.institution}` : ''), h('div', { class: 'entry-meta' }, icon('lock', 12), ` ${[dateRange(e), e.location].filter(Boolean).join(' · ')}`))),
      e.details.length && !e.hidden ? checkbox(`Show details (${e.details.join(' · ')})`, !e.hideDetails, (v) => { if (v) delete e.hideDetails; else e.hideDetails = true; changed(); }) : null)),
    { sub: 'Locked — include or hide only' });
  }

  function certsCard() {
    const list = doc.resume.certifications;
    if (!list.length) return null;
    return card('Certifications', list.map((c) => checkbox([c.name, c.issuer, c.date].filter(Boolean).join(' — '), !c.hidden, (v) => { if (v) delete c.hidden; else c.hidden = true; changed(); })), { sub: 'Locked — include or hide only' });
  }

  function otherCards() {
    return doc.resume.other.map((sec) => {
      const all = (source.other || []).find((o) => o.id === sec.id)?.items || sec.items;
      return card(sec.title, [
        checkbox('Include this section', !sec.hidden, (v) => { if (v) delete sec.hidden; else sec.hidden = true; changed({ rebuild: true }); }),
        sec.hidden ? null : h('div', { class: 'stack-sm indent' }, all.map((it) => checkbox(it, sec.items.includes(it), (v) => {
          const keep = new Set(sec.items);
          if (v) keep.add(it);
          else keep.delete(it);
          sec.items = all.filter((x) => keep.has(x));
          changed();
        }))),
      ], { sub: 'Verbatim items' });
    });
  }

  function sectionsCard() {
    const r = doc.resume;
    const rows = r.sectionOrder.map((key, i) => h('div', { class: 'order-row' },
      checkbox(sectionTitle(r, key), !r.hiddenSections.includes(key), (v) => {
        r.hiddenSections = v ? r.hiddenSections.filter((k) => k !== key) : [...r.hiddenSections, key];
        changed();
      }),
      h('div', { class: 'grow' }),
      iconBtn('up', 'Move section up', () => { [r.sectionOrder[i - 1], r.sectionOrder[i]] = [r.sectionOrder[i], r.sectionOrder[i - 1]]; changed({ rebuild: true }); }, i === 0),
      iconBtn('down', 'Move section down', () => { [r.sectionOrder[i + 1], r.sectionOrder[i]] = [r.sectionOrder[i], r.sectionOrder[i + 1]]; changed({ rebuild: true }); }, i === r.sectionOrder.length - 1)));
    return card('Sections', rows, { sub: 'Order and visibility' });
  }

  // ---------------- checks ----------------
  function updateWarnings() {
    const { issues } = factCheck(source, doc.resume);
    for (const [key, el] of warnEls) {
      const msgs = issues[key];
      el.hidden = !msgs;
      el.replaceChildren(...(msgs ? [icon('alert', 13), h('span', null, `Check: ${msgs.join('; ')}.`)] : []));
    }
  }

  function renderMatch() {
    const cov = keywordCoverage(doc.keywords, source, doc.resume);
    const fc = factCheck(source, doc.resume);
    const suggestBox = h('div', { class: 'suggest-box', hidden: true });
    const groups = [
      ['covered', 'In your resume'],
      ['unverified', 'Not found in your master resume — make sure it’s true'],
      ['available', 'In your master but cut from this version — click to add back'],
      ['missing', 'Not in your background (don’t add unless true)'],
    ];
    const chip = (row) => (row.status === 'available'
      ? h('button', { class: 'kchip k-available', type: 'button', onclick: () => suggest(row.keyword, suggestBox) }, icon('plus', 12), row.keyword)
      : h('span', { class: `kchip k-${row.status}` }, row.status === 'covered' ? icon('check', 12) : row.status === 'unverified' ? icon('alert', 12) : null, row.keyword));
    matchHost.replaceChildren(card('Job match', [
      h('div', { class: 'match-top' },
        h('div', { class: 'score', style: { '--p': cov.score }, role: 'img', 'aria-label': `${cov.score}% keyword match` }, h('span', null, `${cov.score}%`)),
        h('div', null,
          h('div', { class: 'match-label' }, cov.total ? `${cov.covered} of ${cov.total} job keywords appear in this version` : 'No keywords returned for this job'),
          doc.notes ? h('p', { class: 'match-notes' }, doc.notes) : null)),
      groups.map(([status, label]) => {
        const rows = cov.rows.filter((r) => r.status === status);
        return rows.length ? h('div', { class: 'kgroup' }, h('div', { class: 'label' }, label), h('div', { class: 'chips' }, rows.map(chip))) : null;
      }),
      suggestBox,
      fc.count ? h('div', { class: 'warn-box' }, icon('alert', 16), h('span', null, `${fc.count} line${fc.count === 1 ? ' mentions' : 's mention'} numbers that aren't in your master resume — see the highlighted bullets.`)) : null,
      doc.warnings?.length ? h('ul', { class: 'note-list' }, doc.warnings.map((w) => h('li', null, w.message))) : null,
    ], { cls: 'match-card' }));
  }

  function suggest(keyword, box) {
    const hits = [];
    for (const kind of ['experience', 'projects']) {
      for (const e of source[kind] || []) {
        for (const b of e.bullets) if (containsTerm(b, keyword)) hits.push({ kind, id: e.id, label: kind === 'experience' ? `${e.title} — ${e.company}` : e.name, bullet: b });
      }
    }
    const skill = (source.skills || []).flatMap((g) => g.items).find((s) => containsTerm(s, keyword));
    box.hidden = false;
    mount(box,
      h('div', { class: 'row-between' }, h('strong', null, `Where “${keyword}” appears in your master resume`), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => { box.hidden = true; } }, icon('x', 16))),
      skill ? h('div', { class: 'suggest-row' }, h('span', null, `Skill: ${skill}`), h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { (doc.resume.skills[0] ||= { category: '', items: [] }).items.push(skill); doc.resume.skills = doc.resume.skills.filter(Boolean); changed({ rebuild: true }); } }, icon('plus'), 'Add to skills')) : null,
      hits.slice(0, 6).map((hit) => h('div', { class: 'suggest-row' },
        h('div', null, h('div', { class: 'hint' }, hit.label), h('div', null, hit.bullet)),
        h('button', {
          class: 'btn btn-ghost btn-sm',
          type: 'button',
          onclick: () => {
            const target = doc.resume[hit.kind].find((x) => x.id === hit.id);
            if (!target) return;
            delete target.hidden;
            if (!target.bullets.includes(hit.bullet)) target.bullets.push(hit.bullet);
            changed({ rebuild: true });
            toast(`Added to ${hit.label}.`, { type: 'success' });
          },
        }, icon('plus'), 'Add'))),
      !hits.length && !skill ? h('div', { class: 'hint' }, 'It only appears in a section that is already included.') : null);
  }

  // ---------------- design + preview ----------------
  function buildDesign() {
    const d = doc.design;
    const colorInput = h('input', { type: 'color', class: 'color-input', value: d.accent, 'aria-label': 'Custom accent color' });
    colorInput.addEventListener('input', () => { d.accent = colorInput.value; d.accentCustom = true; designChanged(); });
    const range = (label, min, max, value, onInput) => {
      const out = h('span', { class: 'range-val' }, `${value}%`);
      const input = h('input', { type: 'range', min, max, step: 1, value, 'aria-label': label });
      input.addEventListener('input', () => { out.textContent = `${input.value}%`; onInput(Number(input.value)); });
      return h('label', { class: 'range-field' }, h('span', { class: 'label' }, label), input, out);
    };
    designHost.replaceChildren(h('div', { class: 'design-panel' },
      h('div', { class: 'design-row' },
        h('span', { class: 'label' }, 'Accent'),
        h('div', { class: 'swatches' }, ACCENTS.map((c) => h('button', {
          class: `swatch${d.accent.toLowerCase() === c ? ' active' : ''}`,
          type: 'button',
          style: { '--c': c },
          'aria-label': `Accent ${c}`,
          onclick: () => { d.accent = c; d.accentCustom = true; designChanged(true); },
        })), colorInput)),
      h('div', { class: 'design-row' },
        range('Text size', 80, 110, Math.round(d.scale * 100), (v) => { d.scale = v / 100; designChanged(); }),
        range('Spacing', 50, 150, Math.round(d.spacing * 100), (v) => { d.spacing = v / 100; designChanged(); })),
      h('div', { class: 'design-row' },
        h('div', { class: 'field-inline' }, h('span', { class: 'label' }, 'Margins'), segmented(Object.entries(MARGINS).map(([value, m]) => ({ value, label: m.label })), d.margins, (v) => { d.margins = v; designChanged(); }, 'Margins')),
        h('div', { class: 'field-inline' }, h('span', { class: 'label' }, 'Paper'), segmented(Object.entries(PAPERS).map(([value, p]) => ({ value, label: p.label })), d.paper, (v) => { d.paper = v; designChanged(); }, 'Paper size')))));
  }

  function designChanged(rebuildControls = false) {
    save();
    if (rebuildControls) buildDesign();
    renderPreview();
    gallerySoon();
  }

  function renderGallery() {
    gallery.replaceChildren(...TEMPLATES.map((t) => {
      const design = { ...doc.design, template: t.id, accent: doc.design.accentCustom ? doc.design.accent : t.accent };
      const pm = pageMetrics(design);
      const scale = THUMB_W / pm.width;
      const inner = renderResume(doc.resume, design);
      inner.style.transform = `scale(${scale})`;
      const thumb = h('div', { class: 'tpl-thumb', style: { height: `${Math.round(pm.height * scale)}px` } }, inner);
      const active = doc.design.template === t.id;
      return h('button', {
        class: `tpl-card${active ? ' active' : ''}`,
        type: 'button',
        role: 'radio',
        'aria-checked': String(active),
        title: `${t.name} — ${t.note}`,
        onclick: () => {
          doc.design.template = t.id;
          if (!doc.design.accentCustom) doc.design.accent = t.accent;
          store.settings.template = t.id;
          store.saveSettings();
          designChanged(true);
          renderGallery();
        },
      }, thumb, h('span', { class: 'tpl-name' }, t.name));
    }));
  }

  function scaleSheet() {
    const pm = pageMetrics(doc.design);
    const s = Math.min(1, sheetWrap.clientWidth / pm.width);
    sheet.style.transform = `scale(${s})`;
    sheetWrap.style.height = `${Math.ceil(sheet.offsetHeight * s)}px`;
  }

  function renderPreview() {
    const pm = pageMetrics(doc.design);
    const el = renderResume(doc.resume, doc.design);
    sheet.style.width = `${pm.width}px`;
    sheet.style.minHeight = `${pm.height}px`;
    sheet.replaceChildren(el);
    const m = measure(el, doc.design);
    for (let k = 1; k < m.pages - 0.003; k++) {
      sheet.append(h('div', { class: 'page-guide', style: { top: `${pm.padY + k * pm.contentHeight}px` } }, h('span', null, `Page ${k + 1} starts here`)));
    }
    if (m.pages > 1.003) sheet.style.minHeight = `${pm.height * Math.ceil(m.pages - 0.003)}px`;
    scaleSheet();
    renderStatus(m);
  }

  function renderStatus(m) {
    const target = doc.design.targetPages;
    const fits = m.pages <= target + 0.003;
    mount(status,
      h('span', { class: `status-pill ${fits ? 'ok' : 'over'}` }, icon(fits ? 'check' : 'alert', 14),
        fits ? `Fits on ${m.pageCount} page${m.pageCount > 1 ? 's' : ''} (${Math.round((m.pages / m.pageCount) * 100)}% of the last page used)` : `${m.pages.toFixed(2)} pages — over your ${target}-page target`),
      h('div', { class: 'grow' }),
      segmented([{ value: 1, label: '1 page' }, { value: 2, label: '2 pages' }], target, (v) => { doc.design.targetPages = v; save(); renderPreview(); }, 'Target length'),
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: autoFit, title: 'Pick the largest text size and spacing that fits the target' }, icon('fit', 15), 'Auto-fit'),
      fits ? null : h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: trim, title: 'Remove the least important bullets until it fits' }, icon('scissors', 15), 'Trim bullets'));
  }

  function autoFit() {
    const r = fitDesign(doc.resume, doc.design, doc.design.targetPages);
    snapshot();
    doc.design.scale = r.scale;
    doc.design.spacing = r.spacing;
    designChanged(true);
    if (r.fits) toast(`Fitted: text ${Math.round(r.scale * 100)}%, spacing ${Math.round(r.spacing * 100)}%.`, { type: 'success' });
    else toast(`Still ${r.pages.toFixed(2)} pages at the smallest readable size — try “Trim bullets” or narrow margins.`, { type: 'error', timeout: 7000 });
  }

  function trim() {
    const r = trimToFit(doc.resume, doc.design, doc.design.targetPages);
    if (!r.removed) return toast('Nothing left to trim automatically — hide a section or role instead.', { type: 'error' });
    snapshot();
    doc.resume = r.resume;
    changed({ rebuild: true });
    toast(`Removed ${r.removed} lower-priority bullet${r.removed > 1 ? 's' : ''}${r.fits ? ' — it fits now' : ''}. Use Undo to restore.`, { type: r.fits ? 'success' : 'info', timeout: 6000 });
  }

  // ---------------- actions ----------------
  async function resetToAI() {
    if (!(await confirmDialog({ title: 'Reset to the AI version?', message: 'Your edits to this version will be replaced by the original AI output. You can undo right after.', confirmLabel: 'Reset' }))) return;
    snapshot();
    doc.resume = JSON.parse(JSON.stringify(doc.aiResume));
    changed({ rebuild: true });
  }

  function retailor() {
    store.job.jd = doc.jd;
    store.job.options = { ...store.job.options, ...doc.options };
    store.saveJob();
    ctx.go('job');
  }

  async function copyAsText() {
    const ok = await copyText(resumePlainText(doc.resume, { visibleOnly: true }));
    toast(ok ? 'Copied as plain text.' : 'Copy failed — your browser blocked clipboard access.', { type: ok ? 'success' : 'error' });
  }

  function downloadJson() {
    const data = { app: 'resume-tailor', kind: 'tailored-resume', company: doc.company, role: doc.role, createdAt: doc.createdAt, resume: doc.resume, design: doc.design };
    download(`${currentFileName()}.json`, JSON.stringify(data, null, 2), 'application/json');
  }

  async function downloadPdf() {
    if (!store.settings.pdfTipSeen) {
      const proceed = await new Promise((resolve) => {
        let ok = false;
        openModal({
          title: 'Save as PDF',
          body: [
            h('p', null, 'Your browser’s print dialog opens next. Choose:'),
            h('ul', { class: 'tips' },
              h('li', null, h('strong', null, 'Destination: '), '“Save as PDF” (or “Microsoft Print to PDF”)'),
              h('li', null, h('strong', null, 'Margins: '), 'Default, and ', h('strong', null, 'Scale: '), 'Default / 100%'),
              h('li', null, 'The file name is already filled in for you')),
            h('p', { class: 'hint' }, 'The PDF keeps real, selectable text — exactly what applicant tracking systems need. This tip only shows once.'),
          ],
          actions: [{ label: 'Cancel' }, { label: 'Open print dialog', class: 'btn-primary', onClick: () => { ok = true; } }],
          onClose: () => resolve(ok),
        });
      });
      if (!proceed) return;
      store.settings.pdfTipSeen = true;
      store.saveSettings();
    }
    printResume(doc.resume, doc.design, currentFileName());
  }

  // ---------------- mount ----------------
  buildEditor();
  buildDesign();
  renderPreview();
  renderGallery();
  new ResizeObserver(() => scaleSheet()).observe(sheetWrap);
  preloadFonts().then(() => { if (document.body.contains(sheet)) { renderPreview(); renderGallery(); } });
  const onFonts = () => {
    if (!document.body.contains(sheet)) { document.fonts.removeEventListener('loadingdone', onFonts); return; }
    previewSoon();
  };
  document.fonts.addEventListener('loadingdone', onFonts);
}

function renderEmpty(root, ctx) {
  root.replaceChildren(h('div', { class: 'page page-narrow' }, h('div', { class: 'card empty' },
    h('div', { class: 'empty-icon' }, icon('file', 28)),
    h('h1', { class: 'page-title' }, 'No tailored resume yet'),
    h('p', { class: 'page-sub' }, 'Paste a job description and tailor your master resume to it — the result shows up here.'),
    h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.go(ctx.store.master ? 'job' : 'resume') }, ctx.store.master ? 'Go to job description' : 'Add your master resume'))));
}
