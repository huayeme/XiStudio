import { i18n } from '../interface/i18n/index.js';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import * as engine from './pi.js';

export class ChatError extends Error {
  constructor(code, operation, cause) {
    super(code, { cause });
    this.code = code;
    this.operation = operation;
  }
}

async function invoke(operation, action) {
  try { return await action(); }
  catch (error) {
    if (error instanceof engine.InvalidThinkingLevel) throw new ChatError('INVALID_INPUT', operation);
    if (error instanceof engine.ProviderAuthError) throw new ChatError('PROVIDER_AUTH', operation);
    throw new ChatError(operation === 'send' ? 'SEND_FAILED' : 'ENGINE_FAILED', operation, error);
  }
}

async function directory(path, operation) {
  if (typeof path === 'string' && isAbsolute(path)) {
    const cwd = await realpath(path).catch(() => null);
    if (cwd && await stat(cwd).then(s => s.isDirectory(), () => false)) return cwd;
  }
  throw new ChatError('INVALID_WORKSPACE', operation);
}

export async function listChats(path) {
  const cwd = await directory(path, 'list');
  return invoke('list', () => engine.list(cwd));
}

const live = new Map();
const keyOf = (cwd, id) => JSON.stringify([cwd, id]);

export async function createChat(path, reservedId) {
  const cwd = await directory(path, 'create');
  const instance = await invoke('create', () => engine.create(cwd, reservedId));
  const key = keyOf(cwd, instance.id);
  const chat = handle(instance, key);
  live.set(key, Promise.resolve(chat));
  return chat;
}

export async function openChat(path, id) {
  const cwd = await directory(path, 'open');
  if (typeof id !== 'string' || !id) throw new ChatError('NOT_FOUND', 'open');
  const key = keyOf(cwd, id);
  if (!live.has(key)) {
    const pending = invoke('open', () => engine.open(cwd, id)).then(instance => {
      if (!instance) throw new ChatError('NOT_FOUND', 'open');
      return handle(instance, key);
    }).catch(err => { live.delete(key); throw err; });
    live.set(key, pending);
  }
  return live.get(key);
}

function handle(instance, key) {
  let closed = false;
  function check(operation) {
    if (closed) throw new ChatError('CLOSED', operation);
  }
  return Object.freeze({
    id: instance.id,
    get model() { check('model'); return instance.model; },
    get thinking() { check('history'); return instance.thinking; },
    get busy() { return !closed && instance.busy; },
    history(options) {
      check('history');
      try { return instance.history(options); }
      catch { throw new ChatError('ENGINE_FAILED', 'history'); }
    },
    async send(text, onDelta = () => {}, model = null, instructions = {}, files = [], level, onActivity = () => {}) {
      check('send');
      if (instance.busy) throw new ChatError('BUSY', 'send');
      if (!instructions || typeof instructions !== 'object' || Array.isArray(instructions) ||
          Object.entries(instructions).some(([name, value]) => !['system', 'project', 'session'].includes(name) || typeof value !== 'string')) {
        throw new ChatError('INVALID_INPUT', 'send');
      }
      if (typeof onActivity !== 'function' || (level !== undefined && !validThinking(level))) throw new ChatError('INVALID_INPUT', 'send');
      if (!Array.isArray(files) || files.some(file => !file || typeof file.path !== 'string' || !isAbsolute(file.path))) {
        throw new ChatError('INVALID_INPUT', 'send');
      }
      if (typeof text !== 'string' || (!text.trim() && !files.length) || typeof onDelta !== 'function' || (model !== null && !validModel(model))) {
        throw new ChatError('INVALID_INPUT', 'send');
      }
      return invoke('send', () => instance.send(text, delta => {
        try { onDelta(delta); } catch { onDelta = () => {}; }
      }, model, instructions, files, level, event => {
        try { onActivity(event); } catch { onActivity = () => {}; }
      }));
    },
    async stop() {
      check('stop');
      if (instance.busy) await invoke('stop', () => instance.stop());
    },
    async close() {
      if (closed) return;
      if (instance.busy) throw new ChatError('BUSY', 'close');
      closed = true;
      live.delete(key);
      await invoke('close', () => instance.close());
    },
  });
}

export function validThinking(level) {
  return ['auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(level);
}

function validModel(model) {
  return typeof model?.provider === 'string' && model.provider && typeof model.id === 'string' && model.id;
}

export async function checkModel(model) {
  if (model != null && !validModel(model)) throw new ChatError('INVALID_INPUT', 'model');
  const available = await invoke('model', engine.availableModels);
  if (!available.length) throw new ChatError('NO_MODEL', 'model');
  if (model && !available.some(m => m.provider === model.provider && m.id === model.id)) {
    throw new ChatError('MODEL_UNAVAILABLE', 'model');
  }
}

export async function getCatalog(path) {
  const cwd = await directory(path, 'catalog');
  return invoke('catalog', () => engine.catalog(cwd));
}

export function getBuiltinCatalog() {
  return invoke('catalog', () => engine.catalog(null));
}

export async function setProviderKey(provider, key) {
  if (typeof provider !== 'string' || !provider || (key !== null &&
      (typeof key !== 'string' || !key.trim() || /^[!$]/.test(key.trim()) || /[\r\n]/.test(key)))) {
    throw new ChatError('INVALID_INPUT', 'provider');
  }
  if (key === null) return logoutProvider(provider, true);
  let supplied = false;
  await loginProvider(provider, 'apikey', {
    async ask(step) {
      if (supplied || !step.secret) throw new Error(i18n.errors.interactiveRequired);
      supplied = true;
      return key;
    },
    show() {},
  });
}

export async function loginProvider(provider, method, interaction) {
  if (typeof provider !== 'string' || !provider || !['oauth', 'apikey'].includes(method) ||
      typeof interaction?.ask !== 'function' || typeof interaction.show !== 'function') {
    throw new ChatError('INVALID_INPUT', 'provider');
  }
  if (!await invoke('provider', () => engine.login(provider, method, interaction))) {
    throw new ChatError('INVALID_INPUT', 'provider');
  }
}

export async function logoutProvider(provider, keyOnly = false) {
  if (typeof provider !== 'string' || !provider || !await invoke('provider', () => engine.logout(provider, keyOnly))) {
    throw new ChatError('INVALID_INPUT', 'provider');
  }
}

export async function setDefaultModel(path, model) {
  const cwd = await directory(path, 'defaultModel');
  if (!validModel(model) || !await invoke('defaultModel', () => engine.setDefault(cwd, model))) {
    throw new ChatError('INVALID_INPUT', 'defaultModel');
  }
}
