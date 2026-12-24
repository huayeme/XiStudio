import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { i18n } from '../interface/i18n/index.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const defaults = {
  host: '127.0.0.1',
  port: 5600,
  dataDir: './data',
  defaultWorkspace: './data/workspace',
};
const text = i18n.config;

async function readConfig(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(text.read(path, error.code));
  }
  const bytes = Buffer.from(JSON.stringify(defaults, null, 2) + '\n');
  try {
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    throw new Error(text.create(path, error.code));
  }
  return bytes;
}

function parse(bytes) {
  let source, config;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    config = JSON.parse(source);
  } catch {
    throw new Error(text.invalidJson);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(text.object);
  const fields = new Set();
  for (const [, key, colon] of source.matchAll(/("(?:[^"\\]|\\.)*")\s*(:)?/g)) {
    if (!colon) continue;
    const name = JSON.parse(key);
    if (!Object.hasOwn(defaults, name)) throw new Error(text.unknown(key));
    if (fields.has(name)) throw new Error(text.duplicate(key));
    fields.add(name);
  }
  for (const name of Object.keys(defaults)) {
    if (!Object.hasOwn(config, name)) throw new Error(text.missing(name));
  }
  if (typeof config.host !== 'string' || !isIP(config.host) || config.host.includes('%')) throw new Error(text.host);
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error(text.port);
  for (const name of ['dataDir', 'defaultWorkspace']) {
    const value = config[name];
    if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f]/.test(value) || !value.isWellFormed()) {
      throw new Error(text.path(name));
    }
  }
  return config;
}

async function directory(path, create) {
  try {
    if (create) await mkdir(path, { recursive: true, mode: 0o700 });
    if ((await stat(path)).isDirectory()) return;
  } catch (error) {
    throw new Error(text.directory(path, error.code));
  }
  throw new Error(text.directory(path, 'ENOTDIR'));
}

export async function loadConfig(projectRoot = root) {
  const config = parse(await readConfig(join(projectRoot, 'config.json')));
  const dataDir = resolve(projectRoot, config.dataDir);
  const defaultWorkspace = resolve(projectRoot, config.defaultWorkspace);
  await directory(defaultWorkspace, defaultWorkspace === resolve(projectRoot, defaults.defaultWorkspace));
  await directory(dataDir, true);
  return Object.freeze({ host: config.host, port: config.port, dataDir, defaultWorkspace });
}
