import { request, openVoiceSocket } from '../session.js';
import { i18n } from '../../interface/i18n/index.js';

const text = i18n.agentCall;
const labels = i18n.call;
const voice = i18n.voice;

function speechError(error) {
  return ({ SPEECH_CHANGED: text.changed, SPEECH_KEY: voice.missing, CALL_AUTH: voice.invalidKey,
    CALL_QUOTA: voice.quota })[error.message] ?? text.failed;
}

async function audioFor(context, config, message, signal) {
  const { provider, model, voice, region, workspace } = config;
  const response = await request('speech', { provider, model, voice, region, workspace, text: message }, signal);
  const audio = await context.decodeAudioData(await response.arrayBuffer());
  signal.throwIfAborted();
  return audio;
}

function play(context, buffer, signal) {
  signal.throwIfAborted();
  return new Promise(resolve => {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const stop = () => { source.stop(); resolve(); };
    signal.addEventListener('abort', stop, { once: true });
    source.onended = () => {
      signal.removeEventListener('abort', stop);
      source.disconnect();
      resolve();
    };
    source.start();
  });
}

function narration(context, config, signal, speaking, fail) {
  let pending = '', preparing = Promise.resolve(), playing = Promise.resolve();
  function enqueue(value) {
    const message = value.replace(/!?(?:\[([^\]]*)\])\([^)]*\)/g, '$1').replace(/[`*_#~]/g, '').trim();
    if (!message || signal.aborted) return;
    const previous = playing;
    preparing = preparing.then(async () => {
      signal.throwIfAborted();
      const buffer = await audioFor(context, config, message, signal);
      await previous;
      return buffer;
    });
    playing = preparing.then(buffer => {
      signal.throwIfAborted();
      speaking();
      return play(context, buffer, signal);
    }).catch(error => { if (!signal.aborted) fail(speechError(error)); });
  }
  function write(delta) {
    pending += delta;
    while (pending) {
      const boundary = pending.search(/[。！？!?；\n]|\.(?=\s)/u);
      if (boundary < 0 && pending.length < 220) break;
      let cut = boundary < 0 ? 220 : Math.min(boundary + 1, 220);
      if (/[\uD800-\uDBFF]/.test(pending[cut - 1])) cut--;
      enqueue(pending.slice(0, cut));
      pending = pending.slice(cut);
    }
  }
  return { write, finish() { enqueue(pending); return playing; } };
}

export async function agentCall({ state, sample, agent, signal, status, update, ready, interrupt, end, close }) {
  const config = sample ?? state.speech;
  const rate = state?.provider === 'openai' ? 24000 : 16000;
  const context = new AudioContext(sample ? {} : { sampleRate: rate });
  let socket, node, track, turn, sending = false, busy = false, serial = 0;
  let preRoll = [], loud = 0, quiet = 0, floor = 0.002;
  const set = value => { if (!signal.aborted) status.textContent = value; };
  const fail = message => end(message);
  function cancelReply() {
    turn?.abort();
    if (sending) { sending = false; agent.stop(); }
    interrupt.hidden = true;
  }
  function reset() {
    preRoll = [];
    loud = quiet = 0;
    busy = false;
    interrupt.hidden = true;
    set(track.enabled ? labels.ready : text.muted);
  }
  function discard() {
    const ws = socket;
    socket = null;
    ws?.close();
  }
  signal.addEventListener('abort', () => {
    cancelReply();
    discard();
    node?.port.close();
    node?.disconnect();
    track?.stop();
    context.close().catch(() => {});
  }, { once: true });
  await context.resume();
  signal.throwIfAborted();
  if (sample) {
    try {
      const buffer = await audioFor(context, sample, text.sample, signal);
      set(labels.replying);
      await play(context, buffer, signal);
      if (!signal.aborted) close();
    } catch (error) { if (!signal.aborted) fail(speechError(error)); }
    return;
  }
  const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  track = media.getAudioTracks()[0];
  if (signal.aborted) return track.stop();
  track.onended = () => fail(voice.microphone);
  await context.audioWorklet.addModule(new URL('./capture.js', import.meta.url));
  signal.throwIfAborted();
  node = new AudioWorkletNode(context, 'capture');
  node.onprocessorerror = () => fail(voice.microphone);
  document.addEventListener('visibilitychange', () => { if (document.hidden) close(); }, { signal });
  interrupt.onclick = () => { cancelReply(); set(labels.ready); };
  async function answer(question) {
    const problem = agent.check();
    if (problem) return fail(problem);
    busy = true;
    set(labels.thinking);
    turn = new AbortController();
    const output = narration(context, config, turn.signal, () => set(labels.replying), fail);
    interrupt.hidden = false;
    sending = true;
    try {
      const result = await agent.send(question, delta => {
        if (turn.signal.aborted) return;
        update({ type: 'response.output_audio_transcript.delta', item_id: `answer${serial}`, delta });
        output.write(delta);
      });
      sending = false;
      if (!result && !turn.signal.aborted) return fail(text.chatFailed);
      if (!turn.signal.aborted) await output.finish();
      if (!signal.aborted) reset();
    } catch { sending = false; fail(text.chatFailed); }
  }
  function begin() {
    let ws;
    try { ws = socket = openVoiceSocket(); } catch { return fail(voice.interrupted); }
    const queue = preRoll;
    preRoll = [];
    let started = false, ending = false, frames = queue.length, maxFrames = Infinity;
    const id = `user${++serial}`;
    set(labels.listening);
    function finish() {
      ending = busy = true;
      set(voice.processing);
      if (started) ws.send('stop');
    }
    function push(frame, silent) {
      if (ending || socket !== ws) return;
      if (started) {
        if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > rate * 10) return fail(voice.interrupted);
        ws.send(frame);
      } else queue.push(frame);
      quiet = silent ? quiet + 1 : 0;
      if (++frames >= maxFrames || quiet >= 16) finish();
    }
    const timeout = setTimeout(() => { if (socket === ws && !started) fail(voice.timeout); }, 15000);
    ws.onclose = ws.onerror = () => {
      clearTimeout(timeout);
      if (socket === ws) fail(voice.interrupted);
    };
    ws.onmessage = ({ data }) => {
      if (socket !== ws || signal.aborted) return;
      const event = JSON.parse(data);
      if (event.type === 'ready') {
        clearTimeout(timeout);
        if (event.rate !== rate || event.provider !== state.provider || event.mode !== state.mode) return fail(text.changed);
        started = true;
        maxFrames = event.maxSeconds * 20;
        for (const frame of queue) ws.send(frame);
        queue.length = 0;
        if (ending) ws.send('stop');
      } else if (event.type === 'error') {
        discard();
        if (event.code === 'empty') reset();
        else fail(voice[event.code] ?? voice.failed);
      } else if (event.type === 'done' || event.type === 'draft') {
        update({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: event.text });
        if (event.type === 'done') {
          discard();
          void answer(event.text.trim());
        }
      }
    };
    return push;
  }
  let push;
  node.port.onmessage = ({ data }) => {
    if (signal.aborted || busy || !track.enabled || !data) return;
    const pcm = new Int16Array(data);
    let energy = 0;
    for (const n of pcm) energy += n * n;
    const rms = Math.sqrt(energy / pcm.length) / 32768;
    const threshold = Math.max(0.009, floor * 3);
    if (socket) return push(data, rms < threshold * 0.65);
    preRoll.push(data);
    if (preRoll.length > 7) preRoll.shift();
    if (rms < threshold) floor = floor * 0.96 + rms * 0.04;
    loud = rms >= threshold ? loud + 1 : 0;
    if (loud >= 3) { quiet = 0; push = begin(); }
  };
  context.createMediaStreamSource(media).connect(node).connect(context.destination);
  ready(track, () => {
    if (socket) { discard(); reset(); }
    else if (!busy) reset();
  });
}
