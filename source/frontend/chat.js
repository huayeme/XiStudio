import { request } from './session.js';
import { i18n } from '../interface/i18n/index.js';
const errors = {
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

export async function send(id, text, model, initialPrompt, onId, onDelta) {
  const response = await request('send', { id, text, model, initialPrompt });
  return readStream(response, event => {
    if (event.type === 'chat') onId(event.id);
    if (event.type === 'delta') onDelta(event.text);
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

export function toTurns(messages) {
  const turns = [];
  for (const { role, text } of messages) {
    if (role === 'user') turns.push({ question: text, answer: '' });
    else {
      if (!turns.length) turns.push({ answer: '' });
      const turn = turns.at(-1);
      turn.answer += (turn.answer ? '\n\n' : '') + text;
    }
  }
  return turns;
}
