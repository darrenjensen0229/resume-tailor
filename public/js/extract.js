// File → plain text, in the browser (your file is never uploaded as-is; only its text goes to the AI).
// PDF via Mozilla pdf.js, DOCX via mammoth — both vendored and lazy-loaded on first use.

export async function readResumeFile(file) {
  const name = (file.name || '').toLowerCase();
  if (file.size > 15 * 1024 * 1024) throw new Error('That file is larger than 15 MB.');
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return { kind: 'text', text: await pdfToText(file) };
  if (name.endsWith('.docx')) return { kind: 'text', text: await docxToText(file) };
  if (name.endsWith('.json')) {
    try {
      return { kind: 'json', data: JSON.parse(await file.text()) };
    } catch {
      throw new Error('That JSON file could not be parsed.');
    }
  }
  if (/\.(txt|md|markdown|text)$/.test(name) || file.type.startsWith('text/')) return { kind: 'text', text: tidy(await file.text()) };
  if (name.endsWith('.doc')) throw new Error('Old .doc files are not supported — save it as .docx or PDF, or paste the text.');
  throw new Error('Unsupported file. Use PDF, DOCX, TXT/MD, or a JSON exported from this app.');
}

const tidy = (s) => s.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

let pdfjs;
async function loadPdfJs() {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}

async function pdfToText(file) {
  const lib = await loadPdfJs();
  const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  const pages = [];
  try {
    const doc = await task.promise;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push(linesFromItems(content.items));
    }
  } finally {
    task.destroy().catch?.(() => {});
  }
  const text = tidy(pages.join('\n\n'));
  if (text.replace(/\s/g, '').length < 80) {
    throw new Error('This PDF has almost no selectable text (it may be a scanned image). Paste the text instead.');
  }
  return text;
}

/** Rebuild reading-order lines from positioned PDF text items. */
function linesFromItems(items) {
  const rows = [];
  for (const it of items) {
    if (typeof it.str !== 'string' || (!it.str && !it.hasEOL)) continue;
    const x = it.transform[4];
    const y = it.transform[5];
    const size = Math.abs(it.transform[3]) || it.height || 10;
    let row = rows.find((r) => Math.abs(r.y - y) < Math.max(r.size, size) * 0.5);
    if (!row) {
      row = { y, size, items: [] };
      rows.push(row);
    }
    row.items.push({ x, w: it.width || 0, s: it.str });
  }
  rows.sort((a, b) => b.y - a.y);
  let out = '';
  rows.forEach((row, i) => {
    row.items.sort((a, b) => a.x - b.x);
    let line = '';
    let end = null;
    for (const it of row.items) {
      if (end !== null) {
        const gap = it.x - end;
        if (gap > row.size * 2) line += '   ';
        else if (gap > row.size * 0.12 && !line.endsWith(' ') && !it.s.startsWith(' ')) line += ' ';
      }
      line += it.s;
      end = it.x + it.w;
    }
    if (i > 0) out += rows[i - 1].y - row.y > row.size * 2 ? '\n\n' : '\n';
    out += line.trimEnd();
  });
  return out;
}

let mammothLoading;
function loadMammoth() {
  mammothLoading ||= new Promise((resolve, reject) => {
    if (window.mammoth) return resolve(window.mammoth);
    const s = document.createElement('script');
    s.src = new URL('../vendor/mammoth/mammoth.browser.min.js', import.meta.url).href;
    s.onload = () => resolve(window.mammoth);
    s.onerror = () => reject(new Error('Could not load the DOCX reader.'));
    document.head.append(s);
  });
  return mammothLoading;
}

async function docxToText(file) {
  const mammoth = await loadMammoth();
  const { value: html } = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
  // Parse into an inert document (scripts never run) and keep list items as bullets.
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const lines = [];
  for (const el of doc.body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr')) {
    if (el.tagName !== 'LI' && el.closest('li')) continue;
    if (el.tagName !== 'TR' && el.closest('tr')) continue;
    const text = el.textContent.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (el.tagName === 'LI') lines.push(`• ${text}`);
    else if (el.tagName === 'TR') lines.push([...el.children].map((c) => c.textContent.trim()).filter(Boolean).join(' | '));
    else if (/^H\d$/.test(el.tagName)) lines.push('', text.toUpperCase());
    else lines.push(text);
  }
  return tidy(lines.join('\n'));
}
