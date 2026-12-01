// Resume data model — pure functions, no DOM (unit-tested with `npm test`).
//
// Key guarantee: the AI never writes locked facts. Tailoring output only carries bullets / summary /
// skill selections keyed by entry id; company, title, dates, location, education, certifications and
// contact details are always copied from the master resume here, in code.

export const BASE_SECTIONS = ['summary', 'skills', 'experience', 'projects', 'education', 'certifications'];
export const SECTION_TITLES = {
  summary: 'Summary',
  skills: 'Skills',
  experience: 'Experience',
  projects: 'Projects',
  education: 'Education',
  certifications: 'Certifications',
};

const list = (v) => (Array.isArray(v) ? v : []);

/** Collapse whitespace, strip zero-width chars. */
export function clean(v) {
  return (typeof v === 'string' ? v : v == null ? '' : String(v))
    .replace(/[​-‍﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** clean() + strip leading bullet glyphs and markdown emphasis. */
export function cleanBullet(v) {
  return clean(v)
    .replace(/^(?:[•·▪▫◦‣∙●○■□➢➤►✓✔*]|[-–—](?=\s))\s*/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .trim();
}

const strings = (v, fn = clean) => list(v).map(fn).filter(Boolean);

export function dateRange(e) {
  const s = clean(e?.start);
  const t = clean(e?.end);
  if (s && t) return s === t ? s : `${s} – ${t}`;
  return s || t;
}

/** Normalise any resume-shaped object (AI extraction, imported JSON, saved state) into the canonical shape. */
export function normalizeResume(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const b = r.basics && typeof r.basics === 'object' ? r.basics : {};
  const used = new Set();
  const idFor = (proposed, prefix, i) => {
    let id = clean(proposed).replace(/[^\w-]/g, '');
    if (!id || used.has(id)) {
      let n = i + 1;
      id = `${prefix}${n}`;
      while (used.has(id)) id = `${prefix}${++n}`;
    }
    used.add(id);
    return id;
  };
  const hidden = (x) => (x?.hidden ? { hidden: true } : {});

  const res = {
    basics: {
      name: clean(b.name),
      headline: clean(b.headline),
      email: clean(b.email),
      phone: clean(b.phone),
      location: clean(b.location),
      links: list(b.links).map((l) => ({ label: clean(l?.label), url: clean(l?.url) })).filter((l) => l.url),
    },
    summary: clean(r.summary),
    skills: list(r.skills).map((g) => ({ category: clean(g?.category), items: strings(g?.items) })).filter((g) => g.items.length),
    experience: list(r.experience)
      .map((e, i) => ({
        id: idFor(e?.id, 'exp', i),
        company: clean(e?.company),
        title: clean(e?.title),
        location: clean(e?.location),
        start: clean(e?.start),
        end: clean(e?.end),
        bullets: strings(e?.bullets, cleanBullet),
        ...hidden(e),
      }))
      .filter((e) => e.company || e.title),
    projects: list(r.projects)
      .map((p, i) => ({
        id: idFor(p?.id, 'proj', i),
        name: clean(p?.name),
        subtitle: clean(p?.subtitle),
        link: clean(p?.link),
        start: clean(p?.start),
        end: clean(p?.end),
        bullets: strings(p?.bullets, cleanBullet),
        ...hidden(p),
      }))
      .filter((p) => p.name),
    education: list(r.education)
      .map((e, i) => ({
        id: idFor(e?.id, 'edu', i),
        institution: clean(e?.institution),
        degree: clean(e?.degree),
        location: clean(e?.location),
        start: clean(e?.start),
        end: clean(e?.end),
        details: strings(e?.details, cleanBullet),
        ...hidden(e),
        ...(e?.hideDetails ? { hideDetails: true } : {}),
      }))
      .filter((e) => e.institution || e.degree),
    certifications: list(r.certifications)
      .map((c, i) => ({ id: idFor(c?.id, 'cert', i), name: clean(c?.name), issuer: clean(c?.issuer), date: clean(c?.date), ...hidden(c) }))
      .filter((c) => c.name),
    other: list(r.other)
      .map((o, i) => ({ id: idFor(o?.id, 'other', i), title: clean(o?.title) || 'Additional', items: strings(o?.items, cleanBullet), ...hidden(o) }))
      .filter((o) => o.items.length),
  };
  res.sectionOrder = normalizeOrder(r.sectionOrder, res);
  res.hiddenSections = strings(r.hiddenSections).filter((k) => res.sectionOrder.includes(k));
  if (r.target && typeof r.target === 'object') res.target = { company: clean(r.target.company), title: clean(r.target.title) };
  return res;
}

export function sectionKeys(res) {
  return [...BASE_SECTIONS, ...res.other.map((o) => `other:${o.id}`)];
}

/** Keep a valid, complete section order. Accepts "other:<id>" or "other:<title>" references. */
export function normalizeOrder(order, res) {
  const valid = sectionKeys(res);
  const out = [];
  for (const raw of list(order)) {
    let k = clean(raw);
    if (/^other:/i.test(k)) {
      const ref = k.slice(6).trim().toLowerCase();
      const sec = res.other.find((o) => o.id.toLowerCase() === ref) || res.other.find((o) => o.title.toLowerCase() === ref);
      k = sec ? `other:${sec.id}` : '';
    } else {
      k = k.toLowerCase();
    }
    if (valid.includes(k) && !out.includes(k)) out.push(k);
  }
  if (!out.includes('summary')) out.unshift('summary');
  for (const k of valid) if (!out.includes(k)) out.push(k);
  return out;
}

export function sectionTitle(res, key) {
  if (key.startsWith('other:')) return res.other.find((o) => `other:${o.id}` === key)?.title || 'Additional';
  return SECTION_TITLES[key] || key;
}

/** Compact master for the tailoring prompt. Contact details are deliberately left out — the model doesn't need them. */
export function masterForPrompt(m) {
  return {
    headline: m.basics.headline,
    summary: m.summary,
    skills: m.skills,
    experience: m.experience.map((e) => ({ id: e.id, company: e.company, title: e.title, dates: dateRange(e), bullets: e.bullets })),
    projects: m.projects.map((p) => ({ id: p.id, name: p.name, subtitle: p.subtitle, bullets: p.bullets })),
    education: m.education.map((e) => ({ institution: e.institution, degree: e.degree, dates: dateRange(e), details: e.details })),
    certifications: m.certifications.map((c) => ({ id: c.id, name: c.name, issuer: c.issuer })),
    other: m.other.map((o) => ({ id: o.id, title: o.title, items: o.items })),
  };
}

// ---------------------------------------------------------------------------------------------
// Term matching (keywords / skills). Case-insensitive, punctuation-aware ("C++", ".NET", "CI/CD"),
// tolerant of plurals, hyphen/space variants and a few common aliases.
const ALIAS_GROUPS = [
  ['javascript', 'js', 'ecmascript'],
  ['typescript', 'ts'],
  ['kubernetes', 'k8s'],
  ['postgresql', 'postgres'],
  ['amazon web services', 'aws'],
  ['google cloud platform', 'google cloud', 'gcp'],
  ['microsoft azure', 'azure'],
  ['machine learning', 'ml'],
  ['artificial intelligence', 'ai'],
  ['natural language processing', 'nlp'],
  ['large language models', 'large language model', 'llms', 'llm'],
  ['user experience', 'ux'],
  ['user interface', 'ui'],
  ['continuous integration', 'ci'],
  ['ci/cd', 'cicd', 'continuous delivery', 'continuous deployment'],
  ['node.js', 'nodejs', 'node'],
  ['react.js', 'reactjs', 'react'],
  ['vue.js', 'vuejs', 'vue'],
  ['next.js', 'nextjs'],
  ['c#', 'csharp'],
  ['.net', 'dotnet'],
  ['golang', 'go lang'],
  ['objective-c', 'objc'],
  ['sql server', 'mssql'],
  ['infrastructure as code', 'iac'],
  ['search engine optimization', 'seo'],
  ['key performance indicators', 'kpis', 'kpi'],
  ['quality assurance', 'qa'],
  ['product manager', 'product management', 'pm'],
];
const ALIAS_INDEX = new Map();
for (const g of ALIAS_GROUPS) for (const t of g) ALIAS_INDEX.set(t, g);

// One-directional: a resume saying "Golang" supports the keyword "Go", but a stray "go" (as in
// "go-to-market") must not support "Golang".
const ONE_WAY = {
  go: ['golang'],
  rest: ['restful'],
  'rest api': ['restful api'],
  'rest apis': ['restful apis', 'restful api'],
  'restful api': ['rest api'],
  'restful apis': ['rest apis', 'rest api'],
};

export function normText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ');
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const reCache = new Map();
const SEP = '[\\s\\-./]*';

/**
 * Pattern for one phrase. Word separators are flexible, so "Cosmos DB" ~ "CosmosDB" ~ "cosmos-db",
 * "Pub/Sub" ~ "PubSub", "CI/CD" ~ "CICD". A long last word is lightly stemmed, so "fault tolerance"
 * also matches "fault-tolerant". Whole-word boundaries are applied around the full pattern.
 */
function flexPattern(phrase) {
  const tokens = phrase.split(/\s+|(?<=[a-z0-9])[-./](?=[a-z0-9])/).filter(Boolean);
  if (!tokens.length) return null;
  return tokens
    .map((tok, i) => (i === tokens.length - 1 && /^[a-z]{8,}$/.test(tok) ? `${escapeRe(tok.slice(0, -3))}[a-z]{0,5}` : escapeRe(tok)))
    .join(SEP);
}

function termRegex(term) {
  const key = String(term || '').trim();
  if (reCache.has(key)) return reCache.get(key);
  const base = normText(key).trim();
  const phrases = new Set([base, normText(key.replace(/([a-z0-9])([A-Z])/g, '$1 $2')).trim()]); // split camelCase
  for (const a of ALIAS_INDEX.get(base) || []) phrases.add(a);
  for (const a of ONE_WAY[base] || []) phrases.add(a);
  const alt = [...phrases].filter(Boolean).map(flexPattern).filter(Boolean).sort((a, b) => b.length - a.length).join('|');
  const re = alt ? new RegExp(`(?<![a-z0-9])(?:${alt})(?:e?s)?(?![a-z0-9])`) : null;
  reCache.set(key, re);
  return re;
}

export function containsTerm(text, term) {
  const re = termRegex(term);
  return !!re && re.test(normText(text));
}

/**
 * Is a skill backed by the source text? Combined forms count only if EVERY part is backed:
 * "Go (Golang)" ✓ when the resume says Golang; "AWS (Lambda)" ✗ when Lambda never appears;
 * "Node / Express" and "AWS | Azure" are checked part by part.
 */
export function skillSupported(text, skill) {
  const s = clean(skill);
  if (!s) return false;
  if (containsTerm(text, s)) return true;
  const paren = s.match(/^(.*?)\s*\((.+)\)$/);
  const parts = paren
    ? [paren[1], ...paren[2].split(/\s*[,;]\s*|\s+or\s+/)]
    : s.split(/\s+[/|]\s+|\s*\|\s*|\s*,\s*/);
  const cleanParts = parts.map((p) => p.trim()).filter(Boolean);
  return cleanParts.length > 1 && cleanParts.every((p) => containsTerm(text, p));
}

// ---------------------------------------------------------------------------------------------

/** Merge the model's tailoring output into a copy of the master. Locked fields always come from the master. */
export function mergeTailored(master, ai, opts = {}) {
  const warnings = [];
  const a = ai && typeof ai === 'object' ? ai : {};
  const out = JSON.parse(JSON.stringify(master));
  const keepAllJobs = opts.keepAllJobs !== false;

  // Contact block: always the master's. Headline only if the user opted in.
  if (opts.aiHeadline && clean(a.headline)) out.basics.headline = clean(a.headline);

  out.summary = opts.includeSummary === false ? '' : clean(a.summary) || master.summary;

  // Skills: may be regrouped/reordered/trimmed, but every item must exist in the master.
  const masterSkills = new Map();
  for (const g of master.skills) for (const it of g.items) masterSkills.set(normText(it), it);
  const masterText = resumePlainText(master);
  const seen = new Set();
  const dropped = [];
  out.skills = list(a.skills)
    .map((g) => ({
      category: clean(g?.category),
      items: strings(g?.items)
        .map((it) => {
          const n = normText(it);
          if (seen.has(n)) return null;
          if (masterSkills.has(n)) { seen.add(n); return masterSkills.get(n); }
          if (skillSupported(masterText, it)) { seen.add(n); return it; }
          dropped.push(it);
          return null;
        })
        .filter(Boolean),
    }))
    .filter((g) => g.items.length);
  if (!out.skills.length && master.skills.length) out.skills = JSON.parse(JSON.stringify(master.skills));
  if (dropped.length) {
    warnings.push({ type: 'skills', message: `Removed skills that are not in your master resume: ${dropped.join(', ')}.` });
  }

  // Experience: master order, master headers; bullets from the model.
  const aiExp = new Map(list(a.experience).map((e) => [clean(e?.id), e]));
  out.experience = master.experience.map((m) => {
    const e = aiExp.get(m.id);
    if (!e) {
      warnings.push({ type: 'missing', message: `The AI skipped “${m.title} — ${m.company}”; kept its first two original bullets.` });
      return { ...m, bullets: m.bullets.slice(0, 2) };
    }
    const bullets = strings(e.bullets, cleanBullet);
    const include = keepAllJobs || e.include !== false;
    return { ...m, bullets, ...(include ? {} : { hidden: true }) };
  });
  const unknownExp = [...aiExp.keys()].filter((id) => !master.experience.some((m) => m.id === id));
  if (unknownExp.length) warnings.push({ type: 'unknown', message: `Ignored ${unknownExp.length} experience entr${unknownExp.length === 1 ? 'y' : 'ies'} that don't exist in your master resume.` });

  const aiProj = new Map(list(a.projects).map((p) => [clean(p?.id), p]));
  out.projects = master.projects.map((m) => {
    const p = aiProj.get(m.id);
    if (!p || p.include === false) return { ...m, hidden: true };
    return { ...m, bullets: strings(p.bullets, cleanBullet) };
  });

  // Education is fully locked (verbatim).
  out.education = JSON.parse(JSON.stringify(master.education));

  const certIds = Array.isArray(a.certifications) ? new Set(a.certifications.map(clean)) : null;
  out.certifications = master.certifications.map((c) => (certIds && !certIds.has(c.id) ? { ...c, hidden: true } : { ...c }));

  // Other sections: the model may only choose items, verbatim.
  const aiOther = new Map(list(a.other).map((o) => [clean(o?.id), o]));
  out.other = master.other.map((m) => {
    const o = aiOther.get(m.id);
    if (!o) return { ...m };
    if (o.include === false) return { ...m, hidden: true };
    const wanted = new Set(strings(o.items, cleanBullet).map(normText));
    const items = m.items.filter((it) => wanted.has(normText(it)));
    return { ...m, items: items.length ? items : m.items };
  });

  out.sectionOrder = [...master.sectionOrder];
  out.hiddenSections = [];
  out.target = { company: clean(a.targetCompany), title: clean(a.targetTitle) };

  return { resume: normalizeResume(out), warnings };
}

// ---------------------------------------------------------------------------------------------
// Fact checks: numbers in tailored text must exist in the source.

const NUM_RE = /(?:[$€£¥₹]\s?)?\d[\d,]*(?:\.\d+)?(?:\s?(?:%|percent|[kmb]\b|x\b|\+))?/gi;

function numbersIn(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(NUM_RE)) {
    const core = m[0].replace(/[^\d.]/g, '').replace(/\.$/, '');
    if (core) out.add(String(parseFloat(core)));
  }
  return out;
}

/**
 * Returns { issues: { [key]: string[] }, count }.
 * Keys: "summary", "headline", "exp:<id>:<i>", "proj:<id>:<i>".
 */
export function factCheck(master, resume) {
  const issues = {};
  const add = (key, msg) => { (issues[key] ||= []).push(msg); };
  const allNums = numbersIn(resumePlainText(master));

  const check = (key, text, sourceNums, scope) => {
    const missing = [...numbersIn(text)].filter((n) => !sourceNums.has(n));
    if (missing.length) add(key, `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not in ${scope}`);
  };

  check('summary', resume.summary, allNums, 'your master resume');
  if (resume.basics.headline !== master.basics.headline) check('headline', resume.basics.headline, allNums, 'your master resume');

  for (const e of resume.experience) {
    if (e.hidden) continue;
    const src = master.experience.find((m) => m.id === e.id);
    const srcNums = numbersIn(src ? `${src.title} ${src.start} ${src.end} ${src.bullets.join(' ')}` : '');
    e.bullets.forEach((b, i) => check(`exp:${e.id}:${i}`, b, srcNums, 'the original bullets for this role'));
  }
  for (const p of resume.projects) {
    if (p.hidden) continue;
    const src = master.projects.find((m) => m.id === p.id);
    const srcNums = numbersIn(src ? `${src.name} ${src.subtitle} ${src.start} ${src.end} ${src.bullets.join(' ')}` : '');
    p.bullets.forEach((b, i) => check(`proj:${p.id}:${i}`, b, srcNums, 'the original bullets for this project'));
  }
  const count = Object.values(issues).reduce((n, a) => n + a.length, 0);
  return { issues, count };
}

/** Keyword coverage of the job description's keywords. */
export function keywordCoverage(keywords, master, resume) {
  const tText = resumePlainText(resume, { visibleOnly: true });
  const mText = resumePlainText(master);
  const seen = new Set();
  const rows = [];
  for (const raw of list(keywords)) {
    const keyword = clean(raw);
    const n = normText(keyword);
    if (!keyword || seen.has(n)) continue;
    seen.add(n);
    const inResume = containsTerm(tText, keyword);
    const inMaster = containsTerm(mText, keyword);
    const status = inResume ? (inMaster ? 'covered' : 'unverified') : inMaster ? 'available' : 'missing';
    rows.push({ keyword, status });
  }
  const covered = rows.filter((r) => r.status === 'covered' || r.status === 'unverified').length;
  return { rows, covered, total: rows.length, score: rows.length ? Math.round((covered / rows.length) * 100) : 0 };
}

// ---------------------------------------------------------------------------------------------

export function cleanUrl(url) {
  return clean(url).replace(/^https?:\/*/i, '').replace(/^www\./i, '').replace(/\/$/, ''); // tolerates "https:/" typos
}

/** Plain-text rendering (copy/paste into application forms, keyword matching). */
export function resumePlainText(res, { visibleOnly = false } = {}) {
  const r = res;
  const lines = [];
  const vis = (x) => !visibleOnly || !x.hidden;
  const b = r.basics || {};
  if (b.name) lines.push(b.name);
  if (b.headline) lines.push(b.headline);
  const contact = [b.email, b.phone, b.location, ...list(b.links).map((l) => cleanUrl(l.url))].filter(Boolean);
  if (contact.length) lines.push(contact.join(' | '));
  for (const key of r.sectionOrder || BASE_SECTIONS) {
    if (visibleOnly && r.hiddenSections?.includes(key)) continue;
    const block = [];
    if (key === 'summary' && r.summary) block.push(r.summary);
    if (key === 'skills') for (const g of r.skills || []) block.push(g.category ? `${g.category}: ${g.items.join(', ')}` : g.items.join(', '));
    if (key === 'experience') {
      for (const e of (r.experience || []).filter(vis)) {
        block.push([`${e.title}${e.company ? ` — ${e.company}` : ''}${e.location ? ` (${e.location})` : ''}`, dateRange(e)].filter(Boolean).join(' | '));
        for (const x of e.bullets) block.push(`• ${x}`);
      }
    }
    if (key === 'projects') {
      for (const p of (r.projects || []).filter(vis)) {
        block.push([p.name + (p.subtitle ? ` — ${p.subtitle}` : ''), p.link ? cleanUrl(p.link) : '', dateRange(p)].filter(Boolean).join(' | '));
        for (const x of p.bullets) block.push(`• ${x}`);
      }
    }
    if (key === 'education') {
      for (const e of (r.education || []).filter(vis)) {
        block.push([`${e.degree}${e.institution ? ` — ${e.institution}` : ''}${e.location ? ` (${e.location})` : ''}`, dateRange(e)].filter(Boolean).join(' | '));
        if (!(visibleOnly && e.hideDetails)) for (const d of e.details) block.push(`• ${d}`);
      }
    }
    if (key === 'certifications') {
      for (const c of (r.certifications || []).filter(vis)) block.push(`• ${[c.name, c.issuer, c.date].filter(Boolean).join(' — ')}`);
    }
    if (key.startsWith('other:')) {
      const o = (r.other || []).find((x) => `other:${x.id}` === key);
      if (o && vis(o)) for (const it of o.items) block.push(`• ${it}`);
    }
    if (block.length) lines.push('', sectionTitle(r, key).toUpperCase(), ...block);
  }
  return lines.join('\n');
}

/** Short human summary of a resume for the UI. */
export function resumeStats(res) {
  const bullets = res.experience.reduce((n, e) => n + e.bullets.length, 0) + res.projects.reduce((n, p) => n + p.bullets.length, 0);
  return {
    roles: res.experience.length,
    bullets,
    skills: res.skills.reduce((n, g) => n + g.items.length, 0),
    projects: res.projects.length,
    education: res.education.length,
    words: resumePlainText(res).split(/\s+/).filter(Boolean).length,
  };
}
