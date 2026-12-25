import { randomUUID, createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { i18n } from '../interface/i18n/index.js';
import { body, json } from './http.js';

const defaults = {
  profile: { displayName: i18n.chat.user },
  appearance: { theme: 'system', greeting: true, thinking: true, tools: 'collapsed' },
};
const settingsLimit = 8192;
const avatarLimit = 512 * 1024;

function fields(value, template, partial) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && (partial || keys.length === Object.keys(template).length)
    && keys.every(key => Object.hasOwn(template, key));
}

function merge(current, patch, partial = true) {
  if (!fields(patch, defaults, partial)) return null;
  for (const section of Object.keys(patch)) {
    if (!fields(patch[section], defaults[section], partial)) return null;
  }
  const profile = { ...current.profile, ...patch.profile };
  const appearance = { ...current.appearance, ...patch.appearance };
  const name = profile.displayName;
  if (typeof name !== 'string' || !name.trim() || name.length > 128 || !name.isWellFormed() || /[\x00-\x1f\x7f]/.test(name)) return null;
  if (!['system', 'light', 'dark'].includes(appearance.theme) || !['expanded', 'collapsed'].includes(appearance.tools)
    || typeof appearance.greeting !== 'boolean' || typeof appearance.thinking !== 'boolean') return null;
  profile.displayName = name.trim();
  return { profile, appearance };
}

async function readLocal(path, limit) {
  const info = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw new Error(i18n.settings.invalidFile(path));
  return readFile(path);
}

async function replace(path, bytes) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

function webp(bytes) {
  if (bytes.length < 30 || bytes.length > avatarLimit || bytes.toString('latin1', 0, 4) !== 'RIFF'
    || bytes.readUInt32LE(4) !== bytes.length - 8 || bytes.toString('latin1', 8, 12) !== 'WEBP') return false;
  let image = false;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) return false;
    const type = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (!size || offset > bytes.length || image) return false;
    if (type === 'VP8X') {
      if (start !== 20 || size !== 10 || bytes[start] & 2 || bytes.readUIntLE(start + 4, 3) >= 512 || bytes.readUIntLE(start + 7, 3) >= 512) return false;
    } else if (type === 'VP8 ') {
      if (size <= 10 || bytes.readUIntBE(start + 3, 3) !== 0x9d012a) return false;
      const width = bytes.readUInt16LE(start + 6), height = bytes.readUInt16LE(start + 8);
      if (!width || width !== height || width > 512) return false;
      image = true;
    } else if (type === 'VP8L') {
      if (size <= 5 || bytes[start] !== 0x2f) return false;
      const dimensions = bytes.readUInt32LE(start + 1);
      if ((dimensions & 16383) !== ((dimensions >>> 14) & 16383) || (dimensions & 16383) >= 512) return false;
      image = true;
    } else if (type !== 'ALPH' && type !== 'ICCP') return false;
  }
  return image;
}

async function openSettings(database, dataDir) {
  database.exec(`CREATE TABLE IF NOT EXISTS system_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 128),
    theme TEXT NOT NULL CHECK(theme IN ('system', 'light', 'dark')),
    greeting INTEGER NOT NULL CHECK(greeting IN (0, 1)),
    thinking INTEGER NOT NULL CHECK(thinking IN (0, 1)),
    tools TEXT NOT NULL CHECK(tools IN ('collapsed', 'expanded'))
  ) STRICT`);
  const select = database.prepare('SELECT display_name, theme, greeting, thinking, tools FROM system_settings WHERE id = 1');
  const update = database.prepare(`UPDATE system_settings
    SET display_name = ?, theme = ?, greeting = ?, thinking = ?, tools = ? WHERE id = 1`);
  function values({ profile, appearance }) {
    return [profile.displayName, appearance.theme, Number(appearance.greeting), Number(appearance.thinking), appearance.tools];
  }
  function read() {
    const row = select.get();
    if (!row) throw new Error(i18n.settings.invalidData);
    return {
      profile: { displayName: row.display_name },
      appearance: { theme: row.theme, greeting: !!row.greeting, thinking: !!row.thinking, tools: row.tools },
    };
  }
  if (!select.get()) {
    const path = join(dataDir, 'settings.json');
    const bytes = await readLocal(path, settingsLimit);
    let initial = defaults;
    if (bytes) {
      try {
        initial = merge(defaults, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), false);
      } catch { initial = null; }
      if (!initial) throw new Error(i18n.settings.invalidFile(path));
    }
    database.prepare(`INSERT INTO system_settings(id, display_name, theme, greeting, thinking, tools)
      VALUES (1, ?, ?, ?, ?, ?)`).run(...values(initial));
    if (bytes) {
      const stored = values(read());
      if (values(initial).some((value, index) => stored[index] !== value)) throw new Error(i18n.settings.invalidData);
      await rm(path);
    }
  } else if (!merge(defaults, read(), false)) throw new Error(i18n.settings.invalidData);
  return {
    read,
    patch(data) {
      const next = merge(read(), data);
      if (next) update.run(...values(next));
      return next;
    },
  };
}

export async function openPreferences(dataDir, database) {
  const directory = join(dataDir, 'profile');
  const avatarPath = join(directory, 'avatar.webp');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error(i18n.settings.invalidFile(directory));
  let avatar = await readLocal(avatarPath, avatarLimit);
  if (avatar && !webp(avatar)) throw new Error(i18n.settings.invalidFile(avatarPath));
  const settings = await openSettings(database, dataDir);
  const revision = image => image && createHash('sha256').update(image).digest('hex');
  let version = revision(avatar);
  let pending = Promise.resolve();
  function enqueue(action) {
    const task = pending.then(action);
    pending = task.catch(() => {});
    return task;
  }
  return async (req, res, path, searchParams, voice) => {
    const invalid = () => json(res, 400, { code: 'INVALID_INPUT' });
    if (req.method === 'GET') {
      if (path === '/api/settings') {
        const includeVoice = searchParams.get('include') === 'voice';
        return json(res, 200, { ...settings.read(), avatar: version, voice: includeVoice ? voice() : undefined });
      }
      const requested = searchParams.get('v');
      if (!avatar || (requested !== null && requested !== version)) return json(res, 404, { code: 'NOT_FOUND' });
      if (requested === version) {
        res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
        res.setHeader('Vary', 'Cookie');
      }
      res.writeHead(200, { 'Content-Type': 'image/webp' });
      return res.end(avatar);
    }
    if (req.method !== 'POST') return json(res, 405, { code: 'INVALID_INPUT' });
    if (path === '/api/settings') {
      const next = settings.patch(await body(req, settingsLimit));
      return next ? json(res, 200, next) : invalid();
    }
    const payload = await body(req);
    if (!fields(payload, { avatar: null }, false)) return invalid();
    const value = payload.avatar;
    if (value !== null && typeof value !== 'string') return invalid();
    const image = value === null ? null : Buffer.from(value, 'base64');
    if (image && (image.toString('base64') !== value || !webp(image))) return invalid();
    return enqueue(async () => {
      if (image) await replace(avatarPath, image);
      else await rm(avatarPath, { force: true });
      avatar = image;
      version = revision(image);
      json(res, 200, { avatar: version });
    });
  };
}
