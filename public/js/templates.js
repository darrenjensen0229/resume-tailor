// Resume templates: one semantic HTML renderer + per-template CSS (public/css/resume.css).
// Switching template = re-rendering the same JSON with a different class, so it's instant.
import { h } from './util.js';
import { cleanUrl, dateRange, sectionTitle } from './resume-model.js';

export const TEMPLATES = [
  { id: 'classic', name: 'Classic', note: 'Serif · centered · ruled', accent: '#1f3a5f', entry: 'org' },
  { id: 'modern', name: 'Modern', note: 'Clean sans · accent', accent: '#2563eb', entry: 'role' },
  { id: 'compact', name: 'Compact', note: 'Dense · fits more', accent: '#0f766e', entry: 'inline' },
  { id: 'elegant', name: 'Elegant', note: 'Garamond · refined', accent: '#7c2d12', entry: 'role' },
  { id: 'executive', name: 'Executive', note: 'Header band · bold', accent: '#1e293b', entry: 'org' },
];

export const ACCENTS = ['#1f3a5f', '#2563eb', '#0f766e', '#7c2d12', '#6d28d9', '#be123c', '#1e293b', '#4b5563'];
export const PAPERS = { letter: { label: 'US Letter', w: 8.5, h: 11 }, a4: { label: 'A4', w: 8.27, h: 11.69 } };
export const MARGINS = {
  narrow: { label: 'Narrow', y: 0.4, x: 0.45 },
  normal: { label: 'Normal', y: 0.55, x: 0.62 },
  wide: { label: 'Wide', y: 0.75, x: 0.85 },
};
const PX = 96; // CSS px per inch (also what Chrome uses when printing)

export function guessPaper() {
  const lang = navigator.language || 'en-US';
  return /-(US|CA|MX|PH)$/i.test(lang) || lang === 'en' ? 'letter' : 'a4';
}

export function defaultDesign(settings = {}) {
  const tpl = TEMPLATES.find((t) => t.id === settings.template) || TEMPLATES[0];
  return { template: tpl.id, accent: tpl.accent, scale: 1, spacing: 1, margins: 'normal', paper: settings.paper || guessPaper() };
}

export function pageMetrics(design) {
  const p = PAPERS[design.paper] || PAPERS.letter;
  const m = MARGINS[design.margins] || MARGINS.normal;
  return { width: p.w * PX, height: p.h * PX, padY: m.y * PX, padX: m.x * PX, contentHeight: (p.h - 2 * m.y) * PX };
}

export function renderResume(res, design) {
  const tpl = TEMPLATES.find((t) => t.id === design.template) || TEMPLATES[0];
  const p = PAPERS[design.paper] || PAPERS.letter;
  const m = MARGINS[design.margins] || MARGINS.normal;
  const root = h('article', {
    class: `rt-resume tpl-${tpl.id}`,
    style: {
      '--accent': design.accent || tpl.accent,
      '--scale': design.scale ?? 1,
      '--spacing': design.spacing ?? 1,
      '--page-w': `${p.w}in`,
      '--pad-y': `${m.y}in`,
      '--pad-x': `${m.x}in`,
    },
  });
  root.append(renderHeader(res.basics));
  for (const key of res.sectionOrder) {
    if (res.hiddenSections?.includes(key)) continue;
    const body = sectionBody(key, res, tpl);
    if (!body) continue;
    root.append(h('section', { class: `r-section r-${key.startsWith('other:') ? 'other' : key}` }, h('h2', { class: 'r-h' }, sectionTitle(res, key)), h('div', { class: 'r-body' }, body)));
  }
  return root;
}

function href(url) {
  const m = String(url).trim().match(/^(https?):\/*(.*)$/i); // also repairs "https:/www…" typos
  return m ? `${m[1].toLowerCase()}://${m[2]}` : `https://${String(url).trim()}`;
}

function renderHeader(b) {
  const contact = [];
  if (b.email) contact.push(h('a', { href: `mailto:${b.email}` }, b.email));
  if (b.phone) contact.push(h('span', null, b.phone));
  if (b.location) contact.push(h('span', null, b.location));
  for (const l of b.links || []) contact.push(h('a', { href: href(l.url) }, cleanUrl(l.url)));
  return h(
    'header',
    { class: 'r-header' },
    h('div', { class: 'r-id' }, h('h1', { class: 'r-name' }, b.name || 'Your Name'), b.headline ? h('div', { class: 'r-headline' }, b.headline) : null),
    contact.length ? h('div', { class: 'r-contact' }, contact.map((c) => h('span', { class: 'r-ci' }, c))) : null,
  );
}

const visible = (arr) => (arr || []).filter((x) => !x.hidden);

function sectionBody(key, res, tpl) {
  if (key === 'summary') return res.summary ? h('p', { class: 'r-summary' }, res.summary) : null;
  if (key === 'skills') {
    if (!res.skills?.length) return null;
    return h('div', { class: 'r-skills' }, res.skills.map((g) =>
      h('div', { class: 'r-skill' }, g.category ? h('span', { class: 'r-skill-cat' }, `${g.category}: `) : null, h('span', { class: 'r-skill-items' }, g.items.join(', ')))));
  }
  if (key === 'experience') {
    const list = visible(res.experience);
    return list.length ? list.map((e) => entry(tpl.entry, { org: e.company, role: e.title, date: dateRange(e), loc: e.location, items: e.bullets })) : null;
  }
  if (key === 'projects') {
    const list = visible(res.projects);
    return list.length
      ? list.map((p) => entry('org', { org: p.name, role: p.subtitle, date: dateRange(p), loc: p.link ? cleanUrl(p.link) : '', locHref: p.link ? href(p.link) : '', items: p.bullets }))
      : null;
  }
  if (key === 'education') {
    const list = visible(res.education);
    return list.length
      ? list.map((e) => entry(tpl.entry, { org: e.institution, role: e.degree, date: dateRange(e), loc: e.location, items: e.hideDetails ? [] : e.details, cls: 'r-edu' }))
      : null;
  }
  if (key === 'certifications') {
    const list = visible(res.certifications);
    return list.length
      ? h('ul', { class: 'r-bullets r-list' }, list.map((c) => h('li', null, h('span', { class: 'r-cert' }, c.name), [c.issuer, c.date].filter(Boolean).length ? ` — ${[c.issuer, c.date].filter(Boolean).join(', ')}` : '')))
      : null;
  }
  if (key.startsWith('other:')) {
    const o = res.other.find((x) => `other:${x.id}` === key);
    return o && !o.hidden && o.items.length ? h('ul', { class: 'r-bullets r-list' }, o.items.map((it) => h('li', null, it))) : null;
  }
  return null;
}

/** One dated entry. style: 'org' (company line, then title), 'role' (title, company), 'inline' (one line). */
function entry(style, { org, role, date, loc, locHref, items, cls }) {
  const locEl = loc ? (locHref ? h('a', { class: 'r-loc', href: locHref }, loc) : h('span', { class: 'r-loc' }, loc)) : null;
  let head;
  if (style === 'inline') {
    head = h('div', { class: 'r-row' },
      h('span', { class: 'r-title' }, h('span', { class: 'r-org' }, org), role ? h('span', { class: 'r-sep' }, ' — ') : null, role ? h('span', { class: 'r-role' }, role) : null, loc ? h('span', { class: 'r-loc-inline' }, ` · ${loc}`) : null),
      date ? h('span', { class: 'r-date' }, date) : null);
  } else if (style === 'role' && role) {
    head = h('div', { class: 'r-row' },
      h('span', { class: 'r-title' }, h('span', { class: 'r-role' }, role), org ? h('span', { class: 'r-sep' }, ', ') : null, org ? h('span', { class: 'r-org' }, org) : null),
      locEl || date ? h('span', { class: 'r-right' }, locEl, locEl && date ? ' · ' : null, date ? h('span', { class: 'r-date' }, date) : null) : null);
  } else {
    head = [
      h('div', { class: 'r-row' }, h('span', { class: 'r-org' }, org), date ? h('span', { class: 'r-date' }, date) : null),
      role || locEl ? h('div', { class: 'r-row r-sub' }, h('span', { class: 'r-role' }, role || ''), locEl) : null,
    ];
  }
  const lines = (items || []).filter((t) => t && t.trim());
  return h('div', { class: `r-entry ${cls || ''}`.trim() }, head, lines.length ? h('ul', { class: 'r-bullets' }, lines.map((t) => h('li', null, t))) : null);
}
