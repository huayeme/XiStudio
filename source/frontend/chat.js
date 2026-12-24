import { request } from './session.js';
import { i18n } from '../interface/i18n/index.js';
const errors = {
  UPLOAD_FAILED: i18n.chat.uploadFailed,
  BUSY: i18n.errors.busy,
  NOT_FOUND: i18n.errors.notFound,
  INVALID_INPUT: i18n.errors.invalidInput,
  NO_MODEL: i18n.errors.noModel,
  MODEL_UNAVAILABLE: i18n.errors.modelUnavailable,
  PROVIDER_AUTH: i18n.errors.providerAuth,
  SEND_FAILED: i18n.errors.sendFailed,
  ENGINE_FAILED: i18n.errors.engineFailed,
  FORBIDDEN: i18n.errors.forbidden,
};

export function errorText(error) {
  return errors[error.message] || i18n.errors.connection;
}

export const catalog = async () => (await request('models')).json();
export const logout = async provider => (await request('provider-logout', { provider })).json();
export const answer = async (id, value, signal) => (await request('provider-answer', { id, value }, signal)).json();
export async function login(provider, method, signal, onEvent) {
  return readStream(await request('provider-login', { provider, method }, signal), onEvent);
}
export const saveDefault = async selection => (await request('default-model', selection)).json();
export const list = async () => (await request('chats')).json();
export const historyOf = async id => (await request('chat?id=' + encodeURIComponent(id))).json();
export const stop = async id => (await request('stop', { id })).json();

const uploaded = new WeakMap();

export async function upload(files, id, signal) {
  const tokens = [];
  let chat = id ?? files.map(file => uploaded.get(file)?.chat).find(Boolean);
  for (const file of files) {
    let record = uploaded.get(file);
    if (!record || record.chat !== chat) {
      const params = new URLSearchParams({ name: file.name });
      if (chat) params.set('id', chat);
      try {
        record = await (await request('upload?' + params, file, signal)).json();
      } catch {
        signal.throwIfAborted();
        throw new Error('UPLOAD_FAILED');
      }
      uploaded.set(file, record);
      chat = record.chat;
    }
    tokens.push(record.token);
  }
  return tokens;
}

export async function send(id, text, model, initialPrompt, attachments, thinking, onId, onEvent) {
  const response = await request('send', { id, text, model, initialPrompt, attachments, thinking });
  return readStream(response, event => {
    if (event.type === 'chat') onId(event.id);
    else onEvent(event);
  });
}

async function readStream(response, onEvent) {
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'error') throw new Error(event.code);
      if (event.type === 'end') return event;
      onEvent(event);
    }
  }
  throw new Error('DISCONNECTED');
}

export function applyEvent(turn, event) {
  if (event.type === 'result') {
    const tool = turn.parts.findLast(part => part.role === 'tool' && part.id === event.id);
    if (tool) Object.assign(tool, { status: event.status, text: event.text });
    return tool;
  }
  const role = event.type === 'delta' ? 'assistant' : event.type;
  if (role === 'assistant') turn.answer += event.text;
  const last = turn.parts.at(-1);
  if (role !== 'tool' && last?.role === role) {
    last.text += event.text;
    return last;
  }
  const part = { ...event, role };
  turn.parts.push(part);
  return part;
}

export function toTurns(messages) {
  const turns = [];
  for (const message of messages) {
    const { role, text, attachments } = message;
    if (role === 'user') turns.push({ question: text, attachments, answer: '', parts: [] });
    else {
      if (!turns.length) turns.push({ answer: '', parts: [] });
      const turn = turns.at(-1);
      turn.parts.push(message);
      if (role === 'assistant') turn.answer += (turn.answer ? '\n\n' : '') + text;
    }
  }
  return turns;
}
