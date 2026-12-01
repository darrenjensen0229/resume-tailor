// App state + localStorage persistence. Your master resume and tailored versions live in this
// browser only (export/import a backup from Settings to move them between devices).
import { local, uid } from './util.js';
import { normalizeResume } from './resume-model.js';
import { defaultDesign } from './templates.js';

export const DEFAULT_OPTIONS = { length: 'standard', keepAllJobs: true, includeSummary: true, aiHeadline: false, instructions: '' };
const MAX_DOCS = 60;

// settings.modelPicks holds only models the user picked by hand; otherwise the server's default is used.
// The old settings.models also stored auto-filled defaults, which would pin a stale default forever,
// so it is dropped (once, and from imported backups).
function cleanSettings(s) {
  const { models, ...rest } = s;
  return { ...rest, modelPicks: { ...rest.modelPicks } };
}

function loadSettings() {
  const saved = local.get('settings', {});
  const settings = cleanSettings({ provider: '', efforts: {}, paper: '', template: 'classic', theme: 'system', ...saved });
  if ('models' in saved) local.set('settings', settings);
  return settings;
}

function loadMaster() {
  const raw = local.get('master');
  if (!raw) return null;
  try { return normalizeResume(raw); } catch { return null; }
}

export const store = {
  providers: [],
  settings: loadSettings(),
  master: loadMaster(),
  masterMeta: local.get('masterMeta', null), // { fileName, updatedAt }
  pending: null, // { text, fileName } — extracted text awaiting structuring (memory only)
  job: { jd: '', ...local.get('job', {}), options: { ...DEFAULT_OPTIONS, ...(local.get('job', {})?.options || {}) } },
  docs: local.get('docs', []),
  currentId: local.get('currentId', null),

  saveSettings() { local.set('settings', this.settings); },
  saveJob() { local.set('job', this.job); },

  setMaster(resume, meta = {}) {
    this.master = resume ? normalizeResume(resume) : null;
    this.masterMeta = resume ? { ...this.masterMeta, ...meta, updatedAt: new Date().toISOString() } : null;
    if (this.master) local.set('master', this.master);
    else local.remove('master');
    if (this.masterMeta) local.set('masterMeta', this.masterMeta);
    else local.remove('masterMeta');
  },

  current() {
    return this.docs.find((d) => d.id === this.currentId) || null;
  },

  setCurrent(id) {
    this.currentId = id;
    local.set('currentId', id);
  },

  createDoc(result, { jd, options, provider, model }) {
    const now = new Date().toISOString();
    const doc = {
      id: uid('doc'),
      createdAt: now,
      updatedAt: now,
      company: result.target?.company || '',
      role: result.target?.title || '',
      jd,
      options: { ...options },
      provider,
      model,
      resume: result.resume,
      aiResume: JSON.parse(JSON.stringify(result.resume)),
      keywords: result.keywords || [],
      warnings: result.warnings || [],
      notes: result.notes || '',
      design: defaultDesign(this.settings),
      fileName: '',
    };
    this.docs.unshift(doc);
    this.docs = this.docs.slice(0, MAX_DOCS);
    this.setCurrent(doc.id);
    this.saveDocs();
    return doc;
  },

  touch(doc) {
    doc.updatedAt = new Date().toISOString();
    this.saveDocs();
  },

  deleteDoc(id) {
    this.docs = this.docs.filter((d) => d.id !== id);
    if (this.currentId === id) this.setCurrent(this.docs[0]?.id || null);
    this.saveDocs();
  },

  saveDocs() {
    // If storage is full, drop the oldest versions until it fits.
    while (!local.set('docs', this.docs) && this.docs.length > 1) this.docs.pop();
  },

  exportAll() {
    return { app: 'resume-tailor', version: 1, exportedAt: new Date().toISOString(), master: this.master, masterMeta: this.masterMeta, job: this.job, docs: this.docs, settings: this.settings };
  },

  importAll(data) {
    if (!data || data.app !== 'resume-tailor') throw new Error('This is not a Resume Tailor backup file.');
    if (data.master) this.setMaster(data.master, data.masterMeta || {});
    if (Array.isArray(data.docs)) {
      const ids = new Set(this.docs.map((d) => d.id));
      this.docs = [...data.docs.filter((d) => d?.id && d.resume && !ids.has(d.id)), ...this.docs]
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, MAX_DOCS);
      this.saveDocs();
    }
    if (data.settings) {
      this.settings = cleanSettings({ ...this.settings, ...data.settings });
      this.saveSettings();
    }
  },

  clearAll() {
    for (const k of local.keys()) local.remove(k);
    this.master = null;
    this.masterMeta = null;
    this.pending = null;
    this.job = { jd: '', options: { ...DEFAULT_OPTIONS } };
    this.docs = [];
    this.currentId = null;
  },
};
