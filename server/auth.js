// Single-user password gate. No accounts, no database:
//   APP_PASSWORD (env)  →  POST /api/login  →  HMAC-signed, HttpOnly, SameSite=Strict session cookie.
// Changing APP_PASSWORD (or SESSION_SECRET) invalidates every existing session.
const enc = new TextEncoder();
const COOKIE = 'rt_session';

const b64url = (bytes) => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hmacKey(secret) {
  const raw = typeof secret === 'string' ? enc.encode(secret) : secret;
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

const signingSecret = (env) => `resume-tailor-session-v1|${env.SESSION_SECRET || ''}|${env.APP_PASSWORD || ''}`;

export async function createSession(env, hours) {
  const payload = b64url(enc.encode(JSON.stringify({ v: 1, exp: Date.now() + hours * 3600e3 })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(signingSecret(env)), enc.encode(payload)));
  return `${payload}.${b64url(sig)}`;
}

export async function verifySession(token, env) {
  if (!token || !env.APP_PASSWORD) return false;
  const [payload, sig] = String(token).split('.');
  if (!payload || !sig) return false;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(signingSecret(env)), fromB64url(sig), enc.encode(payload));
    if (!ok) return false;
    const data = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    return typeof data.exp === 'number' && data.exp > Date.now();
  } catch {
    return false;
  }
}

// Constant-time comparison: compare HMACs (random per-process key) of both strings.
let compareKey;
export async function passwordMatches(given, env) {
  if (!env.APP_PASSWORD) return false;
  compareKey ||= await hmacKey(crypto.getRandomValues(new Uint8Array(32)));
  const [a, b] = await Promise.all([
    crypto.subtle.sign('HMAC', compareKey, enc.encode(String(given).normalize('NFKC'))),
    crypto.subtle.sign('HMAC', compareKey, enc.encode(String(env.APP_PASSWORD).normalize('NFKC'))),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export function readSessionCookie(request) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === COOKIE) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

export function sessionCookie(token, { secure, maxAgeSeconds }) {
  return [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', maxAgeSeconds ? `Max-Age=${maxAgeSeconds}` : '', secure ? 'Secure' : '']
    .filter(Boolean)
    .join('; ');
}

export function clearSessionCookie(secure) {
  return [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0', secure ? 'Secure' : ''].filter(Boolean).join('; ');
}

// Brute-force damping (per server instance): 8 failures per IP → locked for 15 minutes.
const WINDOW_MS = 15 * 60e3;
const MAX_FAILURES = 8;
const failures = new Map();

export function lockedForSeconds(ip) {
  const f = failures.get(ip);
  if (!f) return 0;
  if (Date.now() - f.first > WINDOW_MS) {
    failures.delete(ip);
    return 0;
  }
  return f.count >= MAX_FAILURES ? Math.ceil((f.first + WINDOW_MS - Date.now()) / 1000) : 0;
}

export function recordFailure(ip) {
  const f = failures.get(ip);
  if (!f || Date.now() - f.first > WINDOW_MS) failures.set(ip, { count: 1, first: Date.now() });
  else f.count++;
  if (failures.size > 5000) failures.clear();
}

export function clearFailures(ip) {
  failures.delete(ip);
}
