// Client for the server API. The browser never holds API keys — only an HttpOnly session cookie.

export class AuthError extends Error {}

async function send(path, { method = 'GET', body, signal } = {}) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Cannot reach the server. Check your connection and try again.');
  }
  // Only the app's own session check (code AUTH) signs you out; a 401 from an AI provider rejecting its
  // API key is reported like any other error.
  if (res.status === 401 && path !== 'login' && (await res.clone().json().catch(() => ({}))).code === 'AUTH') {
    window.dispatchEvent(new CustomEvent('rt:auth-lost'));
    throw new AuthError('Your session ended — please sign in again.');
  }
  return res;
}

async function jsonOrThrow(res) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

export const api = {
  session: async () => jsonOrThrow(await send('session')),
  login: async (password, remember) => jsonOrThrow(await send('login', { method: 'POST', body: { password, remember } })),
  logout: async () => jsonOrThrow(await send('logout', { method: 'POST', body: {} })),
  models: async (provider) => jsonOrThrow(await send(`models?provider=${encodeURIComponent(provider)}`)),
  extract: (body, opts) => runJob('extract', body, opts),
  tailor: (body, opts) => runJob('tailor', body, opts),
};

/** POST a long-running job and read its NDJSON progress stream until a result or error line. */
async function runJob(path, body, { onProgress, signal } = {}) {
  const res = await send(path, { method: 'POST', body, signal });
  if (!res.ok) await jsonOrThrow(res);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let result;
  const handle = (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.type === 'progress') onProgress?.(msg);
    else if (msg.type === 'result') result = msg.data;
    else if (msg.type === 'error') {
      const err = new Error(msg.message || 'Generation failed');
      err.status = msg.status;
      throw err;
    }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) !== -1) {
        handle(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    }
    handle(buf + decoder.decode());
  } finally {
    reader.cancel().catch(() => {});
  }
  if (!result) throw new Error('The server closed the connection before finishing. Please try again.');
  return result;
}
