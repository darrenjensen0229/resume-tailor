import { TEMPLATES, PAPERS } from '../templates.js';
import { download, fmtDate, h, icon, toast } from '../util.js';
import { confirmDialog, modelPicker, openModal, segmented } from './components.js';

export function openSettings(ctx) {
  const { store } = ctx;
  const s = store.settings;
  const importInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  importInput.addEventListener('change', async () => {
    const file = importInput.files[0];
    if (!file) return;
    try {
      store.importAll(JSON.parse(await file.text()));
      toast('Backup imported.', { type: 'success' });
      close();
      ctx.render();
    } catch (e) {
      toast(e.message, { type: 'error' });
    }
  });

  const templateSel = h('select', { class: 'select' }, TEMPLATES.map((t) => h('option', { value: t.id }, t.name)));
  templateSel.value = s.template || 'classic';
  templateSel.addEventListener('change', () => { s.template = templateSel.value; store.saveSettings(); });

  const themeSel = h('select', { class: 'select' }, [['system', 'Match system'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => h('option', { value: v }, l)));
  themeSel.value = s.theme || 'system';
  themeSel.addEventListener('change', () => { s.theme = themeSel.value; store.saveSettings(); ctx.applyTheme(); });

  const { close } = openModal({
    title: 'Settings',
    body: [
      h('section', { class: 'settings-sec' }, h('h3', null, 'AI model'),
        h('p', { class: 'hint' }, 'Keys live on your server. Models are listed live from each provider. The Recommended model is used unless you pick another one.'),
        modelPicker(store, { onChange: () => ctx.renderShell() })),
      h('section', { class: 'settings-sec' }, h('h3', null, 'Defaults for new versions'),
        h('div', { class: 'grid-2' },
          h('div', { class: 'field' }, h('span', { class: 'label' }, 'Paper size'),
            segmented(Object.entries(PAPERS).map(([value, p]) => ({ value, label: p.label })), s.paper || 'letter', (v) => { s.paper = v; store.saveSettings(); }, 'Paper size')),
          h('label', { class: 'field' }, h('span', { class: 'label' }, 'Template'), templateSel),
          h('label', { class: 'field' }, h('span', { class: 'label' }, 'Theme'), themeSel))),
      h('section', { class: 'settings-sec' }, h('h3', null, 'Your data'),
        h('p', { class: 'hint' }, 'Your master resume and tailored versions are stored only in this browser. Export a backup to move them to another device.'),
        h('div', { class: 'row-start wrap' },
          h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => download(`resume-tailor-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(store.exportAll(), null, 2), 'application/json') }, icon('download'), 'Export backup'),
          h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => importInput.click() }, icon('upload'), 'Import backup'),
          importInput,
          h('button', {
            class: 'btn btn-ghost btn-danger-text',
            type: 'button',
            onclick: async () => {
              if (await confirmDialog({ title: 'Delete all local data?', message: 'This removes your master resume and every tailored version from this browser. Export a backup first if you want to keep them.', confirmLabel: 'Delete everything', danger: true })) {
                store.clearAll();
                close();
                ctx.go('resume');
                toast('All local data deleted.');
              }
            },
          }, icon('trash'), 'Delete all data'))),
      h('section', { class: 'settings-sec' }, h('h3', null, 'Session'),
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { close(); ctx.signOut(); } }, icon('lock'), 'Sign out on this device')),
    ],
    actions: [{ label: 'Done', class: 'btn-primary' }],
  });
}

export function openHistory(ctx) {
  const { store } = ctx;
  const list = h('div', { class: 'history-list' });
  const renderList = () => {
    if (!store.docs.length) {
      list.replaceChildren(h('p', { class: 'hint' }, 'No tailored versions yet.'));
      return;
    }
    list.replaceChildren(...store.docs.map((d) => h('div', { class: `history-row${d.id === store.currentId ? ' current' : ''}` },
      h('button', {
        class: 'history-open',
        type: 'button',
        onclick: () => { store.setCurrent(d.id); close(); ctx.go('review'); },
      },
      h('strong', null, [d.company, d.role].filter(Boolean).join(' — ') || 'Untitled version'),
      h('span', { class: 'hint' }, `${fmtDate(d.createdAt)} · ${TEMPLATES.find((t) => t.id === d.design?.template)?.name || 'Classic'} · ${d.model || d.provider || ''}`)),
      h('button', {
        class: 'icon-btn',
        type: 'button',
        'aria-label': 'Delete version',
        title: 'Delete',
        onclick: async () => {
          if (await confirmDialog({ title: 'Delete this version?', message: `“${[d.company, d.role].filter(Boolean).join(' — ') || 'Untitled'}” will be removed from this browser.`, confirmLabel: 'Delete', danger: true })) {
            store.deleteDoc(d.id);
            renderList();
            ctx.renderShell();
          }
        },
      }, icon('trash', 16)))));
  };
  renderList();
  const { close } = openModal({ title: 'Tailored versions', body: list, wide: true });
}
