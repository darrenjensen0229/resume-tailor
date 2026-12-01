// App shell: session check, header/stepper, hash routing.
import { api } from './api.js';
import { store } from './store.js';
import { h, icon, toast } from './util.js';
import { renderLock } from './views/lock.js';
import { renderResumeStep } from './views/resume.js';
import { renderJobStep } from './views/job.js';
import { renderReviewStep } from './views/review.js';
import { openHistory, openSettings } from './views/dialogs.js';
import { currentAI, loadModelList, recommendedBadge } from './views/components.js';

const app = document.getElementById('app');
const STEPS = [
  { id: 'resume', label: 'Master resume' },
  { id: 'job', label: 'Job description' },
  { id: 'review', label: 'Review & export' },
];

const topbar = h('header', { class: 'topbar' });
const main = h('main', { id: 'main', tabindex: '-1' });

const ctx = {
  store,
  replacing: false,
  go,
  render: () => renderStep(),
  renderShell,
  signOut,
  applyTheme,
};

function applyTheme() {
  const t = store.settings.theme;
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}

function stepAvailable(id) {
  if (id === 'job') return !!store.master;
  if (id === 'review') return !!store.current();
  return true;
}

function currentStep() {
  const id = location.hash.replace(/^#\/?/, '');
  if (STEPS.some((s) => s.id === id) && stepAvailable(id)) return id;
  if (id === 'review' && !store.current() && store.master) return 'job';
  return store.master ? (id === '' && store.current() ? 'review' : 'job') : 'resume';
}

function go(id) {
  if (location.hash === `#${id}`) renderStep();
  else location.hash = id;
}

function renderShell() {
  const step = currentStep();
  const ai = currentAI(store);
  const activeIndex = STEPS.findIndex((s) => s.id === step);
  topbar.replaceChildren(
    h('a', { class: 'brand', href: '#resume', 'aria-label': 'Resume Tailor home' }, h('span', { class: 'brand-mark' }, icon('file', 18)), h('span', { class: 'brand-name' }, 'Resume Tailor')),
    h('nav', { class: 'stepper', 'aria-label': 'Steps' }, STEPS.map((s, i) => {
      const enabled = stepAvailable(s.id);
      return h('button', {
        class: `step${s.id === step ? ' active' : ''}${i < activeIndex ? ' done' : ''}`,
        type: 'button',
        disabled: !enabled,
        'aria-current': s.id === step ? 'step' : undefined,
        onclick: () => go(s.id),
      }, h('span', { class: 'step-num' }, i < activeIndex ? icon('check', 13) : String(i + 1)), h('span', { class: 'step-label' }, s.label));
    })),
    h('div', { class: 'topbar-actions' },
      ai ? h('button', { class: 'chip chip-btn', type: 'button', title: `AI model${ai.recommended ? ', recommended: the cheapest that still does this job well' : ''} (change in Settings)`, onclick: () => openSettings(ctx) }, icon('sparkles', 14), h('span', { class: 'chip-text' }, ai.model), ai.recommended ? recommendedBadge() : null) : null,
      h('button', { class: 'icon-btn', type: 'button', title: 'Tailored versions', 'aria-label': 'Tailored versions', onclick: () => openHistory(ctx) }, icon('history'), store.docs.length ? h('span', { class: 'dot-count' }, String(store.docs.length)) : null),
      h('button', { class: 'icon-btn', type: 'button', title: 'Settings', 'aria-label': 'Settings', onclick: () => openSettings(ctx) }, icon('settings')),
      h('button', { class: 'icon-btn', type: 'button', title: 'Sign out', 'aria-label': 'Sign out', onclick: signOut }, icon('lock'))),
  );
}

let lastStep = null;
function renderStep() {
  const step = currentStep();
  if (location.hash.replace(/^#\/?/, '') !== step) history.replaceState(null, '', `#${step}`);
  renderShell();
  const view = { resume: renderResumeStep, job: renderJobStep, review: renderReviewStep }[step];
  view(main, ctx);
  if (step !== lastStep) window.scrollTo({ top: 0 });
  lastStep = step;
  if (!main.contains(document.activeElement)) main.focus({ preventScroll: true });
}

async function signOut() {
  try { await api.logout(); } catch { /* ignore */ }
  showLock('Signed out.');
}

function showLock(message, notConfigured) {
  window.removeEventListener('hashchange', renderStep);
  document.body.classList.add('lock-screen');
  renderLock(app, { message, notConfigured, onUnlocked: (data) => startApp(data) });
}

function startApp(session) {
  store.providers = session.providers || [];
  if (!store.providers.some((p) => p.id === store.settings.provider)) {
    store.settings.provider = store.providers[0]?.id || '';
    store.saveSettings();
  }
  document.body.classList.remove('lock-screen');
  app.replaceChildren(topbar, main);
  window.removeEventListener('hashchange', renderStep);
  window.addEventListener('hashchange', renderStep);
  if (!store.providers.length) toast(session.notice || 'No AI provider keys are configured on the server yet.', { type: 'error', timeout: 9000 });
  renderStep();
  loadModelList(store).then((changed) => { if (changed) renderShell(); });
}

window.addEventListener('rt:auth-lost', () => showLock('Your session ended — please sign in again.'));

async function boot() {
  applyTheme();
  try {
    const s = await api.session();
    if (s.authenticated) startApp(s);
    else showLock();
  } catch (e) {
    if (e.code === 'NOT_CONFIGURED') showLock('', e.message);
    else showLock(e.message);
  }
}

boot();
