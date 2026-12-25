import { i18n } from '../interface/i18n/index.js';
import { createServer } from 'node:http';
import { loadAssets } from './assets.js';
import { catalogCache } from './catalog.js';
import { realpath, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { projectRoot } from '../project.js';
import { loadConfig } from './config.js';
import { openPreferences } from './preferences.js';
import { openDatabase } from './database.js';
import { createPrompts, validPrompt } from './prompts.js';
import { createUploads } from './uploads.js';
import { diagnostics } from './diagnostics.js';
import { createVoice } from './voice.js';
import { createAccess } from './access.js';
import { body, json } from './http.js';
import { acquireInstance } from './instance.js';

const statusCodes = { INVALID_INPUT: 400, NOT_FOUND: 404, BUSY: 409, NO_MODEL: 409, MODEL_UNAVAILABLE: 409, CLOSED: 409, SEND_FAILED: 502 };

function authority(address, port) {
  const host = address.includes(':') ? `[${address}]` : address;
  return port === 80 ? host : `${host}:${port}`;
}

function allowedRequest(req) {
  const { localAddress, localPort } = req.socket;
  const { host, origin } = req.headers;
  const address = localAddress.replace(/^::ffff:(?=\d+\.)/, '');
  const loopback = address === '127.0.0.1' || address === '::1';
  const validHost = host === authority(address, localPort) || (loopback && host === authority('localhost', localPort));
  return validHost && (!origin || origin === `http://${host}`) && req.headers['sec-fetch-site'] !== 'cross-site';
}

export async function createSite({ defaultWorkspace, dataDir }) {
  const workspace = await realpath(defaultWorkspace);
  if (!(await stat(workspace)).isDirectory()) throw new Error(i18n.server.invalidDirectory);
  const { ChatError, checkModel, validThinking, createChat, openChat, listChats, getCatalog, setProviderKey, setDefaultModel, logoutProvider } = await import('../adapter/index.js');
  const { createLogins } = await import('./login.js');
  const assets = await loadAssets();
  const catalog = catalogCache(() => getCatalog(workspace));
  const logins = createLogins(catalog.invalidate);
  const running = new Map();
  const idle = new Map();
  function releaseLater(chat) {
    clearTimeout(idle.get(chat));
    if (chat.busy) return idle.delete(chat);
    idle.set(chat, setTimeout(() => {
      idle.delete(chat);
      if (!chat.busy) chat.close().catch(() => console.error(i18n.server.releaseFailed));
    }, 300_000).unref());
  }

  async function route(req, res, trace) {
    if (!allowedRequest(req)) {
      return json(res, 403, { code: 'FORBIDDEN' });
    }
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && assets.isPublic(pathname)) return assets.serve(pathname, res);
    if (await access.handle(req, res, pathname)) return;
    trace?.authorized();
    if (req.method === 'POST' && pathname === '/api/diagnostics') return log.receive(req, res);
    if (req.method === 'GET' && !pathname.startsWith('/api/')) return assets.serve(pathname, res);
    if (req.method === 'POST' && pathname === '/api/upload') return uploads.upload(req, res, searchParams);
    if (req.method === 'GET' && pathname === '/api/preview') return uploads.preview(res, searchParams.get('token'));
    if (pathname === '/api/prompt') return prompts.handle(req, res, searchParams);
    if (req.method === 'POST' && pathname === '/api/voice-call') {
      const data = await body(req);
      const sdp = data?.sdp;
      if (!data || (sdp !== undefined && (typeof sdp !== 'string' || !sdp.startsWith('v=0') || sdp.length > 65536)) ||
          Object.keys(data).length !== (sdp ? 2 : 1)) return json(res, 400, { code: 'INVALID_INPUT' });
      if (data.sample === true) return voice.call(res, null, [], sdp);
      const { id } = data;
      if (id !== null && (typeof id !== 'string' || !id)) return json(res, 400, { code: 'INVALID_INPUT' });
      const chat = id ? await openChat(workspace, id) : null;
      try {
        return voice.call(res, prompts.forCall(id), chat?.history() ?? [], sdp);
      } finally { if (chat) releaseLater(chat); }
    }
    if (req.method === 'POST' && pathname === '/api/speech') return voice.speak(req, res);
    if (pathname === '/api/voice') return voice.settings(req, res);
    if (pathname === '/api/settings' || pathname === '/api/avatar') {
      return preferences(req, res, pathname, searchParams, voice.view);
    }
    if (req.method === 'GET' && pathname === '/api/models') {
      return catalog.send(req, res);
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
      catalog.invalidate();
      return catalog.send(req, res);
    }
    if (req.method === 'GET' && pathname === '/api/chats') {
      const chats = new Map((await listChats(workspace)).map(row => [row.id, row]));
      for (const [id, row] of running) chats.set(id, { ...row, title: chats.get(id)?.title || row.title, busy: true });
      return json(res, 200, { workspace, name: basename(workspace) || workspace,
        chats: [...chats.values()].sort((a, b) => b.updatedAt - a.updatedAt) });
    }
    if (req.method === 'GET' && pathname === '/api/chat') {
      const limit = Number(searchParams.get('limit') ?? 20);
      const cursors = ['before', 'after', 'around'].filter(key => searchParams.has(key));
      const cursor = cursors[0];
      if (!Number.isInteger(limit) || limit < 1 || limit > 50 || cursors.length > 1 ||
          (cursor && !/^[\w-]{1,128}$/.test(searchParams.get(cursor)))) return json(res, 400, { code: 'INVALID_INPUT' });
      const chat = await openChat(workspace, searchParams.get('id'));
      try {
        const page = chat.history(cursor ? { limit, [cursor]: searchParams.get(cursor) } : { limit });
        if (!page) return json(res, 404, { code: 'NOT_FOUND' });
        return json(res, 200, { busy: chat.busy, model: chat.model, thinking: chat.thinking, ...page });
      } finally { releaseLater(chat); }
    }
    if (req.method !== 'POST' || !['/api/send', '/api/stop'].includes(pathname)) {
      return json(res, 404, { code: 'NOT_FOUND' });
    }
    const { id, text, model, thinking, initialPrompt, attachments = [] } = await body(req) ?? {};
    const send = pathname === '/api/send';
    const validId = (send && id === null) || (typeof id === 'string' && id.length > 0);
    const invalidPrompt = initialPrompt !== undefined && (!send || id !== null || !validPrompt(initialPrompt));
    if ((thinking !== undefined && !validThinking(thinking)) || invalidPrompt || !validId || (send && (typeof text !== 'string' || (!text.trim() && !attachments?.length)))) {
      return json(res, 400, { code: 'INVALID_INPUT' });
    }
    if (send) await checkModel(model);
    const batch = await uploads.resolve(attachments, id);
    if (!batch) return json(res, 400, { code: 'INVALID_INPUT' });
    const draft = id === null && batch.chat;
    if (draft && !uploads.claim(draft)) return json(res, 409, { code: 'BUSY' });
    let chat;
    try {
      chat = id === null ? await createChat(workspace, batch.chat ?? undefined) : await openChat(workspace, id);
    } catch (error) {
      if (draft) uploads.release(draft);
      throw error;
    }
    try {
      if (!send) {
        await chat.stop();
        return json(res, 200, { id, busy: chat.busy });
      }
      if (chat.busy) return json(res, 409, { code: 'BUSY' });
      const instructions = prompts.forSend(chat.id, initialPrompt);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
      const push = event => {
        if (!res.destroyed) res.write(JSON.stringify(event) + '\n');
      };
      push({ type: 'chat', id: chat.id });
      running.set(chat.id, { id: chat.id, title: (text.trim() || batch.files[0].name).slice(0, 64), updatedAt: Date.now() });
      try {
        const status = await chat.send(text, delta => push({ type: 'delta', text: delta }), model, instructions, batch.files, thinking, push);
        push({ type: 'end', status, model: chat.model, thinking: chat.thinking, ...chat.history({}) });
      } finally { running.delete(chat.id); }
      res.end();
    } finally { releaseLater(chat); }
  }

  const server = createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self' https://api.openai.com/v1/realtime/calls; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
    const trace = log.track(req, res);
    route(req, res, trace).catch(err => {
      const code = err instanceof ChatError ? err.code : 'SERVER_ERROR';
      trace?.failed(err, code);
      if (res.destroyed) return;
      if (res.headersSent) res.end(JSON.stringify({ type: 'error', code }) + '\n');
      else json(res, statusCodes[code] || 500, { code });
    });
  });
  const database = await openDatabase(dataDir);
  const log = await diagnostics(dataDir);
  let access, voice, prompts, preferences, uploads;
  try {
    preferences = await openPreferences(dataDir, database);
    try { access = createAccess(database); }
    catch (error) { throw new Error(i18n.access.storage, { cause: error }); }
    const hasChat = async id => running.has(id) || (await listChats(workspace)).some(chat => chat.id === id);
    prompts = createPrompts(database, workspace, hasChat);
    uploads = await createUploads(database, dataDir, workspace, hasChat);
    voice = createVoice(database);
    voice.attach(server, (req, socket) => !!req.headers.origin && allowedRequest(req) && access.authorizeVoice(req, socket));
  } catch (error) {
    database.close();
    throw error;
  }
  server.once('listening', () => access.start(code => server.emit('setupCode', code)));
  server.once('close', () => {
    database.close();
    for (const [chat, timer] of idle) {
      clearTimeout(timer);
      if (!chat.busy) chat.close().catch(() => console.error(i18n.server.releaseFailed));
    }
    idle.clear();
  });
  return server;
}

async function listen(config) {
  const { host, port } = config;
  const server = await createSite(config);
  if (import.meta.main) server.once('setupCode', code => console.error(i18n.access.installCode(code)));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await new Promise(resolve => server.close(resolve));
    const address = authority(host, port);
    throw new Error(error.code === 'EADDRINUSE' ? i18n.server.occupied(address) : i18n.server.bind(address, error.code));
  }
  return server;
}

export async function startSite(root = projectRoot) {
  const release = await acquireInstance(root);
  try {
    const server = await listen(await loadConfig(root));
    server.once('close', release);
    return server;
  } catch (error) {
    release();
    throw error;
  }
}

if (import.meta.main) {
  try {
    const server = await startSite();
    const { address, port } = server.address();
    console.log(i18n.server.listening(authority(address, port)));
  } catch (error) {
    console.error(i18n.server.failed(error.message));
    process.exitCode = 1;
  }
}
