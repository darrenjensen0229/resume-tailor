// Page measurement, auto-fit, trim-to-fit and printing.
// The preview is rendered at true size (96 px per inch) so measurements match the printed PDF.
import { PAPERS, pageMetrics, renderResume } from './templates.js';

function measureHost() {
  let host = document.getElementById('measure-root');
  if (!host) {
    host = document.createElement('div');
    host.id = 'measure-root';
    host.setAttribute('aria-hidden', 'true');
    document.body.append(host);
  }
  return host;
}

/** Page usage of a rendered (attached) resume element. */
export function measure(el, design) {
  const m = pageMetrics(design);
  const content = Math.max(0, el.offsetHeight - 2 * m.padY);
  const pages = content / m.contentHeight;
  return { pages, pageCount: Math.max(1, Math.ceil(pages - 0.003)), metrics: m };
}

export function measureResume(res, design) {
  const host = measureHost();
  const el = renderResume(res, design);
  host.replaceChildren(el);
  const r = measure(el, design);
  host.replaceChildren();
  return r;
}

/**
 * Find the largest text scale (and, if needed, tighter spacing) that fits `target` pages.
 * Returns { scale, spacing, pages, fits }.
 */
export function fitDesign(res, design, target) {
  const host = measureHost();
  const el = renderResume(res, design);
  host.replaceChildren(el);
  const pagesAt = (scale, spacing) => {
    el.style.setProperty('--scale', scale);
    el.style.setProperty('--spacing', spacing);
    return measure(el, design).pages;
  };
  const steps = [
    { spacing: 1, min: 0.9 },
    { spacing: 0.8, min: 0.88 },
    { spacing: 0.65, min: 0.86 },
    { spacing: 0.5, min: 0.82 },
  ];
  const maxScale = 1.04;
  let result = null;
  for (const { spacing, min } of steps) {
    if (pagesAt(min, spacing) > target) continue;
    let lo = min;
    let hi = maxScale;
    if (pagesAt(hi, spacing) <= target) lo = hi;
    else {
      for (let i = 0; i < 9; i++) {
        const mid = (lo + hi) / 2;
        if (pagesAt(mid, spacing) <= target) lo = mid;
        else hi = mid;
      }
    }
    const scale = Math.floor(lo * 100) / 100;
    result = { scale, spacing, pages: pagesAt(scale, spacing), fits: true };
    break;
  }
  if (!result) {
    const last = steps[steps.length - 1];
    result = { scale: last.min, spacing: last.spacing, pages: pagesAt(last.min, last.spacing), fits: false };
  }
  host.replaceChildren();
  return result;
}

/**
 * Remove the least important bullets until the resume fits `target` pages:
 * projects first, then the longest/oldest roles (every visible role keeps at least one bullet).
 */
export function trimToFit(res, design, target) {
  const r = JSON.parse(JSON.stringify(res));
  const host = measureHost();
  const fits = () => {
    const el = renderResume(r, design);
    host.replaceChildren(el);
    return measure(el, design).pages <= target + 0.0005;
  };
  let removed = 0;
  while (!fits() && removed < 80) {
    const candidates = [];
    r.experience.forEach((e, i) => {
      if (!e.hidden && e.bullets.length > 1) candidates.push({ list: e.bullets, weight: e.bullets.length * (1 + 0.45 * i) });
    });
    r.projects.forEach((p, i) => {
      if (!p.hidden && p.bullets.length) candidates.push({ list: p.bullets, weight: (p.bullets.length + 1) * 1.7 * (1 + 0.3 * i) });
    });
    if (!candidates.length) {
      // Bullets are down to one per role: drop whole projects, last one first.
      const project = [...r.projects].reverse().find((p) => !p.hidden);
      if (!project) break;
      project.hidden = true;
      removed += project.bullets.length || 1;
      continue;
    }
    candidates.sort((a, b) => b.weight - a.weight);
    candidates[0].list.pop();
    removed++;
  }
  const ok = fits();
  host.replaceChildren();
  return { resume: r, removed, fits: ok };
}

/** Print just the resume (Save as PDF). The PDF has real, selectable text — ATS friendly. */
export async function printResume(res, design, fileName) {
  const host = document.getElementById('print-root');
  host.replaceChildren(renderResume(res, design));
  let style = document.getElementById('page-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'page-style';
    document.head.append(style);
  }
  style.textContent = `@page { size: ${design.paper === 'a4' ? 'A4' : 'letter'}; margin: 0; }`;
  const previousTitle = document.title;
  document.title = fileName; // Chrome/Edge use this as the default PDF file name
  try { await document.fonts.ready; } catch { /* ignore */ }
  const restore = () => {
    document.title = previousTitle;
    host.replaceChildren();
    window.removeEventListener('afterprint', restore);
  };
  window.addEventListener('afterprint', restore);
  window.print();
}

export { PAPERS };
