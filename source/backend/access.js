import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { body, json } from './http.js';

const derive = promisify(scrypt);
const lifetime = 7 * 24 * 60 * 60;
const token = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const weakPasswords = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890',
  'qwertyui', 'qwerty123', 'abc12345', 'abcd1234', 'admin123', 'iloveyou',
  'a1234567', 'qq123456', 'aa123456', '1qaz2wsx', 'zxcvbnm1', 'passw0rd',
]);

function valid(password) {
  return typeof password === 'string' && /^[!-~]{8,128}$/.test(password) && !/^\d+$/.test(password)
    && new Set(password).size > 1 && !weakPasswords.has(password.toLowerCase());
}

function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function hash(password, salt) {
  return derive(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 });
}

export function createAccess(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_owner (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      salt BLOB NOT NULL CHECK (length(salt) = 16),
      password_hash BLOB NOT NULL CHECK (length(password_hash) = 64)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY,
      owner INTEGER NOT NULL DEFAULT 1 REFERENCES auth_owner(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    ) STRICT;
  `);
  const owner = db.prepare('SELECT salt, password_hash FROM auth_owner WHERE id=1');
  const initialized = db.prepare('SELECT 1 FROM auth_owner WHERE id=1');
  const install = db.prepare('INSERT INTO auth_owner (id, salt, password_hash) VALUES (1, ?, ?)');
  const save = db.prepare('INSERT INTO auth_sessions (id, expires) VALUES (?, ?)');
  const session = db.prepare('SELECT expires FROM auth_sessions WHERE id=? AND expires>?');
  const revoke = db.prepare('DELETE FROM auth_sessions WHERE id=?');
  const streams = new Map();
  const sweep = db.prepare('DELETE FROM auth_sessions WHERE expires<=?');
  sweep.run(Date.now());
  const name = `xi_${digest(db.location()).slice(0, 16)}`;
  const csrf = sid => createHmac('sha256', sid).update(name).digest('base64url');
  let setupCode;
  let deadline;
  let busy = false;
  let failures = [];

  function start(publish) {
    if (initialized.get()) return;
    setupCode = token();
    deadline = Date.now() + 15 * 60_000;
    publish(setupCode);
  }

  function cookie(req, res, sid, maxAge) {
    const age = maxAge === undefined ? '' : `; Max-Age=${maxAge}`;
    const secure = req.socket.encrypted ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${name}=${sid}; Path=/; HttpOnly; SameSite=Strict${age}${secure}`);
  }

  function readCookie(req) {
    const value = req.headers.cookie?.split(/;\s*/).find(item => item.startsWith(name + '='))?.slice(name.length + 1);
    return value && /^[\w-]{43}$/.test(value) ? value : null;
  }

  function issue(req, res, credentials) {
    const sid = token();
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (credentials) install.run(...credentials);
      sweep.run(now);
      save.run(digest(sid), now + lifetime * 1000);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    setupCode = undefined;
    failures = [];
    cookie(req, res, sid, lifetime);
    json(res, credentials ? 201 : 200, { ok: true });
  }

  async function authenticate(req, res, setup) {
    const data = await body(req, 8192);
    if (!data || typeof data.password !== 'string') return json(res, 400, { code: 'INVALID_INPUT' });
    const setupRequired = !initialized.get();
    if (setup !== setupRequired) return json(res, 409, { code: 'STATE_CHANGED' });
    const now = Date.now();
    const ip = req.socket.remoteAddress;
    failures = failures.filter(entry => entry.time > now - 15 * 60_000);
    const recent = failures.filter(entry => entry.ip === ip && entry.time > now - 5 * 60_000);
    if (busy || recent.length >= 5 || failures.length >= 15) return json(res, 429, { code: 'RATE_LIMIT' });
    busy = true;
    try {
      let credentials;
      if (setup) {
        if (now >= deadline || !equal(data.code, setupCode)) {
          failures.push({ ip, time: now });
          return json(res, 401, { code: 'INVALID_CODE' });
        }
        if (!valid(data.password)) return json(res, 400, { code: 'WEAK_PASSWORD' });
        const salt = randomBytes(16);
        credentials = [salt, await hash(data.password, salt)];
        if (Date.now() >= deadline) return json(res, 401, { code: 'INVALID_CODE' });
      } else {
        const saved = owner.get();
        if (!valid(data.password) || !timingSafeEqual(await hash(data.password, saved.salt), saved.password_hash)) {
          failures.push({ ip, time: now });
          return json(res, 401, { code: 'INVALID_PASSWORD' });
        }
      }
      if (!res.destroyed) issue(req, res, credentials);
    } finally { busy = false; }
  }

  async function handle(req, res, path) {
    const sid = readCookie(req);
    const active = sid && session.get(digest(sid), Date.now());
    if (req.method === 'GET' && path === '/api/me') {
      const id = sid || token();
      if (!sid) cookie(req, res, id);
      json(res, 200, { setupRequired: !initialized.get(), authenticated: !!active, csrfToken: csrf(id),
        expiresInMs: active ? Math.max(0, active.expires - Date.now()) : undefined });
      return true;
    }
    const post = req.method === 'POST';
    const entry = post && (path === '/api/setup' || path === '/api/login');
    if (!active && req.method === 'GET' && ['/', '/interface', '/interface/', '/interface/index.html'].includes(path)) {
      res.writeHead(302, { Location: '/interface/login' });
      res.end();
      return true;
    }
    if (!entry && !active) {
      json(res, 401, { code: 'UNAUTHORIZED' });
      return true;
    }
    if (post && (!sid || !equal(csrf(sid), req.headers['x-csrf-token']))) {
      json(res, 403, { code: 'FORBIDDEN' });
      return true;
    }
    if (entry) {
      await authenticate(req, res, path === '/api/setup');
      return true;
    }
    if (post && path === '/api/logout') {
      const id = digest(sid);
      revoke.run(id);
      for (const [stream, sessionId] of streams) {
        if (sessionId === id) stream.destroy();
      }
      cookie(req, res, '', 0);
      json(res, 200, { ok: true });
      return true;
    }
    if (post && (path === '/api/send' || path === '/api/provider-login')) {
      track(res, digest(sid), active.expires);
    }
    return false;
  }

  function track(res, id, expires) {
    const timer = setTimeout(() => res.destroy(), Math.max(1, expires - Date.now())).unref();
    streams.set(res, id);
    res.once('close', () => {
      streams.delete(res);
      clearTimeout(timer);
    });
  }

  function authorizeVoice(req, socket) {
    const sid = readCookie(req);
    if (!sid || !equal(req.headers['sec-websocket-protocol'], `voice.${csrf(sid)}`)) return false;
    const id = digest(sid);
    const active = session.get(id, Date.now());
    if (!active) return false;
    track(socket, id, active.expires);
    return true;
  }

  return { start, handle, authorizeVoice };
}
