import { createServer } from 'node:http';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChatError, createChat, openChat, listChats, getCatalog, setProviderKey, setDefaultModel, logoutProvider } from '../adapter/index.js';
import { createLogins } from './login.js';

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };
const statusCodes = { INVALID_INPUT: 400, NOT_FOUND: 404, BUSY: 409, CLOSED: 409, SEND_FAILED: 502 };

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function serveFile(path, res) {
  if (path === '/' || path === '/interface') {
    res.writeHead(302, { Location: './interface/' });
    return res.end();
  }
  if (path === '/interface/') path += 'index.html';
  const match = /^\/(?:frontend|interface)\/(?:[\w-]+\/)*[\w-]+\.(html|js|css|woff2)$/.exec(path);
  if (!match) return json(res, 404, { code: 'NOT_FOUND' });
  const file = await readFile(new URL('..' + path, import.meta.url)).catch(() => null);
  if (!file) return json(res, 404, { code: 'NOT_FOUND' });
  res.writeHead(200, { 'Content-Type': types[match[1]] });
  res.end(file);
}

async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) return null;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { return null; }
}

export async function createSite(directory, origin) {
  const workspace = await realpath(directory);
  if (!(await stat(workspace)).isDirectory()) throw new Error('工作区必须是目录');
  const publicHost = origin && new URL(origin).host;
  const logins = createLogins();
  const running = new Map();
  const idle = new Map();
  function releaseLater(chat) {
    clearTimeout(idle.get(chat));
    if (chat.busy) return idle.delete(chat);
    idle.set(chat, setTimeout(() => {
      idle.delete(chat);
      if (!chat.busy) chat.close().catch(() => console.error('会话释放失败'));
    }, 300_000).unref());
  }

  async function route(req, res) {
    const { host, origin: from } = req.headers;
    const allowed = origin || `http://${host}`;
    if ((!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) && (!publicHost || publicHost !== host)) ||
        (from && from !== allowed) || req.headers['sec-fetch-site'] === 'cross-site') {
      return json(res, 403, { code: 'FORBIDDEN' });
    }
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && !pathname.startsWith('/api/')) return serveFile(pathname, res);
    if (req.method === 'GET' && pathname === '/api/models') {
      return json(res, 200, await getCatalog(workspace));
    }
    if (req.method === 'POST' && pathname === '/api/provider-login') {
      return logins.start(await body(req) ?? {}, res);
    }
    if (req.method === 'POST' && pathname === '/api/provider-answer') {
      const { id, value } = await body(req) ?? {};
      logins.answer(id, value);
      return json(res, 200, { accepted: true });
    }
    if (req.method === 'POST' && ['/api/provider-key', '/api/default-model', '/api/provider-logout'].includes(pathname)) {
      const data = await body(req);
      if (pathname === '/api/provider-key') await setProviderKey(data?.provider, data?.key);
      else if (pathname === '/api/provider-logout') await logoutProvider(data?.provider);
      else await setDefaultModel(workspace, data);
      return json(res, 200, await getCatalog(workspace));
    }
    if (req.method === 'GET' && pathname === '/api/chats') {
      const chats = new Map((await listChats(workspace)).map(row => [row.id, row]));
      // A first turn can be running before the engine writes its history.
      for (const [id, row] of running) chats.set(id, { ...row, title: chats.get(id)?.title || row.title, busy: true });
      return json(res, 200, { workspace, name: basename(workspace) || workspace,
        chats: [...chats.values()].sort((a, b) => b.updatedAt - a.updatedAt) });
    }
    if (req.method === 'GET' && pathname === '/api/chat') {
      const chat = await openChat(workspace, searchParams.get('id'));
      try { return json(res, 200, { busy: chat.busy, model: chat.model, messages: chat.history() }); }
      finally { releaseLater(chat); }
    }
    if (req.method !== 'POST' || !['/api/send', '/api/stop'].includes(pathname)) {
      return json(res, 404, { code: 'NOT_FOUND' });
    }
    const { id, text, model } = await body(req) ?? {};
    const send = pathname === '/api/send';
    const validId = (send && id === null) || (typeof id === 'string' && id.length > 0);
    if (!validId || (send && (typeof text !== 'string' || !text.trim()))) {
      return json(res, 400, { code: 'INVALID_INPUT' });
    }
    const chat = id === null ? await createChat(workspace) : await openChat(workspace, id);
    try {
      if (!send) {
        await chat.stop();
        return json(res, 200, { id, busy: chat.busy });
      }
      if (chat.busy) return json(res, 409, { code: 'BUSY' });
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
      const push = event => {
        if (!res.destroyed) res.write(JSON.stringify(event) + '\n');
      };
      push({ type: 'chat', id: chat.id });
      running.set(chat.id, { id: chat.id, title: text.slice(0, 64), updatedAt: Date.now() });
      try {
        // The request owns the output stream, not the task. Disconnect never aborts it.
        const status = await chat.send(text, delta => push({ type: 'delta', text: delta }), model);
        push({ type: 'end', status, model: chat.model, messages: chat.history() });
      } finally { running.delete(chat.id); }
      res.end();
    } finally { releaseLater(chat); }
  }

  const server = createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
    route(req, res).catch(err => {
      const code = err instanceof ChatError ? err.code : 'SERVER_ERROR';
      if (res.destroyed) return;
      if (res.headersSent) res.end(JSON.stringify({ type: 'error', code }) + '\n');
      else json(res, statusCodes[code] || 500, { code });
    });
  });
  server.on('close', () => {
    for (const [chat, timer] of idle) {
      clearTimeout(timer);
      if (!chat.busy) chat.close().catch(() => console.error('会话释放失败'));
    }
    idle.clear();
  });
  return server;
}

if (import.meta.main) {
  const configured = process.env.XISTUDIO_WORKSPACE;
  const directory = configured ? resolve(configured) : fileURLToPath(new URL('../../data/workspace/', import.meta.url));
  if (!configured) await mkdir(directory, { recursive: true });
  const server = await createSite(directory, process.env.XISTUDIO_ORIGIN);
  server.listen(Number(process.env.PORT || 5600), '127.0.0.1', () => {
    console.log(`XiStudio http://127.0.0.1:${server.address().port}/ · ${directory}`);
  });
}
