#!/usr/bin/env node
// Local / self-hosted server: serves the client (public/) and the API (server/api.js).
//   npm start            → http://localhost:8787   (reads .env if present)
// On Vercel this file is not used; /api/*.js wraps the same handler.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { handleApi } from './server/api.js';
import { availableProviders, cursorPlanOn, providerNotice } from './server/llm.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(root, 'public');
const port = Number(process.env.PORT) || 8787;
// Render (which sets RENDER=true) only routes traffic to apps listening on 0.0.0.0. Elsewhere the default
// stays on this computer only; set HOST=0.0.0.0 on other hosts.
const host = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

export const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; " +
    "connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'x-robots-tag': 'noindex, nofollow',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) await api(req, res, url);
    else serveStatic(url.pathname, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' }).end('Server error');
    else res.destroy();
  }
});

async function api(req, res, url) {
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  const request = new Request(url, {
    method: req.method,
    headers,
    body: hasBody ? Readable.toWeb(req) : undefined,
    duplex: hasBody ? 'half' : undefined,
    signal: abort.signal,
  });
  const response = await handleApi(request, process.env);
  const out = { ...SECURITY_HEADERS };
  response.headers.forEach((v, k) => { out[k] = v; });
  res.writeHead(response.status, out);
  if (!response.body) return res.end();
  Readable.fromWeb(response.body).on('error', () => res.destroy()).pipe(res);
}

function serveStatic(pathname, res) {
  let p;
  try { p = decodeURIComponent(pathname); } catch { res.writeHead(400).end(); return; }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(pub, p));
  if (!file.startsWith(pub + path.sep)) { res.writeHead(403).end('Forbidden'); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain', ...SECURITY_HEADERS }).end('Not found');
      return;
    }
    const longCache = /^\/(vendor|fonts)\//.test(p);
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': longCache ? 'public, max-age=604800' : 'no-cache',
      ...SECURITY_HEADERS,
    });
    fs.createReadStream(file).pipe(res);
  });
}

server.listen(port, host, () => {
  const providers = availableProviders(process.env).map((p) => p.label);
  const address = (process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/+$/, '');
  console.log(`\n  Resume Tailor → ${address}/  (listening on ${host}:${port})`);
  if (!process.env.APP_PASSWORD || process.env.APP_PASSWORD.length < 10) {
    console.log('  ⚠ APP_PASSWORD is missing or shorter than 10 characters — copy .env.example to .env and fill it in.');
  }
  const notice = providerNotice(process.env);
  console.log(`  Providers: ${providers.length ? providers.join(', ') : 'none configured (add API keys to .env)'}`);
  console.log(`  Cursor plan: ${cursorPlanOn(process.env) ? 'on (USE_CURSOR_PLAN), other provider keys are ignored' : 'off'}`);
  console.log(notice ? `  ⚠ ${notice}\n` : '');
});
