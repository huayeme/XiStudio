import { i18n } from '../interface/i18n/index.js';

export const liveModel = 'gpt-live-1.2';
export const liveVoices = ['bailin', 'tanyang', 'yomna', 'nader', 'pearl', 'quartz', 'ripple', 'halo', 'vesper',
  'aabha', 'willow', 'stone', 'gleam', 'meridian', 'bossa', 'tempo', 'beacon', 'delta', 'cinder', 'calandria',
  'compas', 'hornero', 'luciernaga', 'destello', 'senda', 'lino', 'nuri', 'juni', 'flitz', 'brise', 'sillage',
  'nira', 'harema', 'shida', 'noeul', 'sandeul', 'yaz', 'orkun'];
export const eagernessLevels = ['low', 'medium', 'high'];

function message(role, text) {
  return { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] };
}

function recent(history, budget) {
  const input = [];
  for (let i = history.length - 1; i >= 0 && input.length < 128; i--) {
    const { role, text } = history[i];
    const size = Buffer.byteLength(text) + 16;
    if (size > budget) {
      if (!input.length) {
        const bytes = Buffer.from(text);
        let start = Math.max(0, bytes.length - budget + 16);
        while ((bytes[start] & 0xc0) === 0x80) start++;
        input.push(message(role, bytes.toString('utf8', start)));
      }
      break;
    }
    budget -= size;
    input.push(message(role, text));
  }
  return input.reverse();
}

export async function createLiveSession(key, { voice, eagerness }, sdp, context, history, signal) {
  const prompts = i18n.liveCall;
  const session = {
    model: liveModel, audio: { output: { voice } }, speech_eagerness: eagerness, store: false,
    delegation: { type: 'client' },
    instructions: context ? [prompts.instructions, context.system, context.project, context.session].filter(Boolean).join('\n\n') : prompts.sample,
    input: context ? recent(history, Infinity) : [message('developer', prompts.sample)],
  };
  async function create(retry) {
    const response = await fetch('https://api.openai.com/v1/live/sessions', {
      method: 'POST', signal, redirect: 'error',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session, transport: { type: 'webrtc', sdp } }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const error = data?.error;
      const overflow = response.status === 400 && /input|history/i.test(`${error?.param} ${error?.message}`) &&
        /token|too long|maximum length/i.test(error?.message);
      if (overflow && retry && history.length) {
        session.input = recent(history, 8000);
        return create(false);
      }
      throw Object.assign(new Error('LIVE_FAILED'), { statusCode: response.status, code: error?.code });
    }
    if (!data?.transport?.sdp?.startsWith('v=0')) throw new Error('LIVE_SDP');
    return { sdp: data.transport.sdp, partial: !retry || history.length > session.input.length };
  }
  return create(true);
}
