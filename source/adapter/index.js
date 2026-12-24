import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import * as engine from './pi.js';

export class ChatError extends Error {
  constructor(code, operation) {
    super(code);
    this.code = code;
    this.operation = operation;
  }
}

// Keep engine exceptions, credentials and paths out of the public contract.
async function invoke(operation, action) {
  try { return await action(); }
  catch {
    throw new ChatError(operation === 'send' ? 'SEND_FAILED' : 'ENGINE_FAILED', operation);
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

// The map owns live handles, never messages. Share even the first concurrent open.
const live = new Map();
const keyOf = (cwd, id) => JSON.stringify([cwd, id]);

export async function createChat(path) {
  const cwd = await directory(path, 'create');
  const instance = await invoke('create', () => engine.create(cwd));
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
    get busy() { return !closed && instance.busy; },
    history() {
      check('history');
      try { return instance.history(); }
      catch { throw new ChatError('ENGINE_FAILED', 'history'); }
    },
    async send(text, onDelta = () => {}) {
      check('send');
      if (instance.busy) throw new ChatError('BUSY', 'send');
      if (typeof text !== 'string' || !text.trim() || typeof onDelta !== 'function') {
        throw new ChatError('INVALID_INPUT', 'send');
      }
      return invoke('send', () => instance.send(text, delta => {
        try { onDelta(delta); } catch { onDelta = () => {}; }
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
