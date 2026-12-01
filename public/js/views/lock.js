import { api } from '../api.js';
import { h, icon } from '../util.js';

export function renderLock(root, { onUnlocked, message, notConfigured }) {
  if (notConfigured) {
    root.replaceChildren(h('div', { class: 'lock-wrap' }, h('div', { class: 'card lock-card' },
      h('div', { class: 'lock-logo' }, icon('key', 26)),
      h('h1', null, 'Almost there'),
      h('p', { class: 'muted' }, notConfigured),
      h('ol', { class: 'setup-steps' },
        h('li', null, 'Set ', h('code', null, 'APP_PASSWORD'), ' (10+ characters).'),
        h('li', null, 'Add at least one of ', h('code', null, 'OPENAI_API_KEY'), ', ', h('code', null, 'XAI_API_KEY'), ', ', h('code', null, 'ANTHROPIC_API_KEY'), '.'),
        h('li', null, 'Locally: put them in ', h('code', null, '.env'), ' and restart ', h('code', null, 'npm start'), '. On Vercel: Project → Settings → Environment Variables, then redeploy.')),
    )));
    return;
  }

  const pw = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Password', 'aria-label': 'Password', required: true });
  const show = h('button', { class: 'icon-btn pw-toggle', type: 'button', 'aria-label': 'Show password', onclick: () => { pw.type = pw.type === 'password' ? 'text' : 'password'; pw.focus(); } }, icon('eye'));
  const remember = h('input', { type: 'checkbox', checked: true });
  const error = h('div', { class: 'form-error', role: 'alert' }, message || '');
  const button = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, icon('lock'), 'Unlock');

  const form = h('form', {
    class: 'card lock-card',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!pw.value) return;
      button.disabled = true;
      error.textContent = '';
      try {
        const data = await api.login(pw.value, remember.checked);
        onUnlocked(data);
      } catch (err) {
        error.textContent = err.message;
        pw.select();
      } finally {
        button.disabled = false;
      }
    },
  },
  h('div', { class: 'lock-logo' }, icon('file', 26)),
  h('h1', null, 'Resume Tailor'),
  h('p', { class: 'muted' }, 'Private workspace — enter your password.'),
  h('div', { class: 'pw-wrap' }, pw, show),
  h('label', { class: 'check' }, remember, h('span', null, 'Keep me signed in on this device for 30 days')),
  error,
  button);

  root.replaceChildren(h('div', { class: 'lock-wrap' }, form));
  pw.focus();
}
