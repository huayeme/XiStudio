import { startLive } from './live-call.js';
import { agentCall } from './agent-call.js';
import { createButton, el } from '../../interface/components/index.js';
import { i18n } from '../../interface/i18n/index.js';
import { requestJson } from '../session.js';

const text = i18n.call;
const voice = i18n.voice;
const states = {
  'input_audio_buffer.speech_started': text.listening,
  'input_audio_buffer.speech_stopped': text.thinking,
  'output_audio_buffer.started': text.replying,
  'output_audio_buffer.stopped': text.ready,
};

function subtitles(container) {
  const rows = new Map();
  return ({ type, item_id: id, transcript, delta }) => {
    const user = type === 'input_audio_buffer.committed' || type.startsWith('conversation.item.input_audio_transcription.');
    if (!id || (!user && !type.startsWith('response.output_audio_transcript.'))) return;
    const follow = container.scrollHeight - container.scrollTop - container.clientHeight < 60;
    if (!rows.has(id)) {
      const row = el('p'), content = el('span');
      row.append(el('strong', '', user ? text.me : i18n.app.name), content);
      container.append(row);
      rows.set(id, content);
    }
    const content = rows.get(id);
    if (delta) content.append(delta);
    if (transcript != null || type.endsWith('.failed')) content.textContent = transcript || text.unknown;
    if (follow) container.scrollTop = container.scrollHeight;
  };
}

export function openCall({ configure, session, sample, state, agent }) {
  const isAgent = (sample ?? state?.speech)?.mode === 'agent';
  const isLive = !isAgent && (sample ?? state?.call)?.model === 'gpt-live-1.2';
  const title = isAgent ? i18n.agentCall.agent : isLive ? i18n.liveCall.title : text.title;
  const dialog = el('dialog', 'xs-call');
  dialog.ariaLabel = sample ? text.sample : title;
  const status = el('span', 't-caption'), clock = el('span', 't-caption');
  status.setAttribute('role', 'status');
  const header = el('div'), actions = el('div'), history = el('section', 't-body');
  const speaker = el('audio');
  const controller = new AbortController();
  const { signal } = controller;
  const update = subtitles(history);
  let pc, track, timeout, disconnected, ticker, onMute, hangup;
  const start = createButton(text.start, { variant: 'primary', onClick: connect });
  const setup = createButton(text.configure, { onClick() { close(); configure(); } });
  const mute = createButton(text.mute, { onClick() {
    track.enabled = !track.enabled;
    onMute?.();
    mute.querySelector('span').textContent = track.enabled ? text.mute : text.unmute;
    mute.setAttribute('aria-pressed', String(!track.enabled));
  } });
  const interrupt = createButton(i18n.agentCall.interrupt);
  interrupt.hidden = true;
  const play = createButton(text.play, { onClick: playAudio });
  const stop = createButton(sample ? text.stopSample : text.hangup, { variant: 'danger', onClick: () => hangup ? hangup() : sample ? close() : end(text.ended) });
  const dismiss = createButton(text.close, { onClick: close });
  setup.hidden = mute.hidden = stop.hidden = play.hidden = true;
  header.append(el('strong', '', dialog.ariaLabel), status, clock);
  actions.append(play, mute, interrupt, stop, dismiss, start, setup);
  const note = sample ? `${sample.model} · ${i18n.speech.presets[sample.provider]?.[sample.voice] ?? sample.voice}` : isAgent ?
    i18n.agentCall.note(voice.names[state.provider], voice.names[state.speech.provider]) : isLive ? i18n.liveCall.note : text.note;
  dialog.append(header, el('p', 't-caption', note), history, speaker, actions);
  document.body.append(dialog);
  dialog.oncancel = event => { event.preventDefault(); if (hangup && !signal.aborted) hangup(); else close(); };
  window.addEventListener('pagehide', close, { signal });
  window.addEventListener('xs-lock', close, { signal });
  dialog.onkeydown = event => { if (event.key === 'Escape') event.stopPropagation(); };
  dialog.showModal();
  if (sample) connect();

  function end(message) {
    if (signal.aborted) return;
    controller.abort();
    clearTimeout(timeout);
    clearTimeout(disconnected);
    clearInterval(ticker);
    track?.stop();
    pc?.close();
    speaker.pause();
    speaker.srcObject = null;
    play.hidden = mute.hidden = stop.hidden = start.hidden = true;
    dismiss.hidden = false;
    status.textContent = message;
  }
  function close() {
    end(text.ended);
    dialog.close();
    dialog.remove();
  }
  async function playAudio() {
    try { await speaker.play(); play.hidden = true; }
    catch { if (!signal.aborted) play.hidden = false; }
  }
  function connected() {
    clearTimeout(timeout);
    status.textContent = text.ready;
    mute.hidden = false;
    const begin = performance.now();
    const tick = () => {
      const seconds = Math.floor((performance.now() - begin) / 1000);
      clock.textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
    };
    tick();
    ticker = setInterval(tick, 1000);
    track.enabled = true;
  }
  function receive({ data }) {
    let item;
    try { item = JSON.parse(data); } catch { return; }
    if (typeof item?.type !== 'string') return;
    if (item.type === 'error' || (item.type === 'response.done' && item.response?.status === 'failed')) return end(text.failed);
    if (sample && item.type === 'output_audio_buffer.stopped') return close();
    if (states[item.type]) status.textContent = states[item.type];
    update(item);
  }
  async function connect() {
    if ((!sample && !navigator.mediaDevices?.getUserMedia) ||
        (isAgent ? !window.AudioContext || (!sample && !window.AudioWorkletNode) : !window.RTCPeerConnection)) return end(voice.unsupported);
    start.hidden = dismiss.hidden = true;
    stop.hidden = false;
    status.textContent = text.connecting;
    timeout = setTimeout(() => end(text.timeout), 30000);
    if (isAgent) {
      if (!sample) {
        if (!state.configured || !state.speech.configured) {
          setup.hidden = false;
          return end(!state.configured ? voice.missing : i18n.agentCall.key(voice.names[state.speech.provider]));
        }
        const problem = agent.check();
        if (problem) return end(problem);
      }
      try {
        await agentCall({ state, sample, agent, signal, status, update, interrupt, end, close,
          ready(input, changed) { track = input; onMute = changed; connected(); } });
      } catch { if (!signal.aborted) end(sample ? i18n.agentCall.failed : voice.microphone); }
      return;
    }
    try {
      pc = new RTCPeerConnection();
      if (sample) pc.addTransceiver('audio', { direction: isLive ? 'sendrecv' : 'recvonly' });
      else {
        const media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        track = media.getAudioTracks()[0];
        if (signal.aborted) return track.stop();
        track.enabled = false;
        track.onended = () => end(voice.microphone);
        pc.addTrack(track, media);
      }
      pc.addEventListener('track', event => {
        speaker.srcObject = new MediaStream([event.track]);
        playAudio();
      }, { signal });
      const fail = () => end(voice.interrupted);
      pc.addEventListener('connectionstatechange', () => {
        clearTimeout(disconnected);
        if (pc.connectionState === 'failed') fail();
        if (pc.connectionState === 'disconnected') disconnected = setTimeout(fail, 8000);
      }, { signal });
      const channel = pc.createDataChannel('oai-events');
      channel.addEventListener('close', fail, { signal });
      channel.addEventListener('error', fail, { signal });
      if (isLive) {
        await startLive({ pc, channel, signal, sample, session, agent, actions, status, speaker, track,
          update, connected, end, close, setHangup(fn) { hangup = fn; }, setMute(fn) { onMute = fn; } });
        return;
      }
      channel.addEventListener('message', receive, { signal });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const { token, history } = await requestJson('voice-call', sample ? { sample: true } : { id: session.id ?? null }, signal);
      channel.addEventListener('open', () => {
        if (sample) return channel.send(JSON.stringify({ type: 'response.create' }));
        if (!history.length) return connected();
        status.textContent = text.loading;
        const reset = () => {
          clearTimeout(timeout);
          timeout = setTimeout(() => end(text.timeout), 30000);
        };
        reset();
        restoreHistory(channel, history, signal, reset, pc.sctp?.maxMessageSize).then(() => {
          if (!signal.aborted) connected();
        }).catch(() => end(text.failed));
      }, { signal, once: true });
      const answer = await fetch('https://api.openai.com/v1/realtime/calls', {
        method: 'POST', signal, body: offer.sdp,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/sdp' },
      });
      if (!answer.ok) return end(answer.status === 429 ? voice.quota : text.failed);
      await pc.setRemoteDescription({ type: 'answer', sdp: await answer.text() });
    } catch (error) {
      if (signal.aborted) return;
      setup.hidden = !configure || error.message !== 'CALL_KEY';
      const errors = { LIVE_ACCESS: i18n.liveCall.access, CALL_CHANGED: i18n.agentCall.changed, CALL_KEY: text.missing, CALL_AUTH: voice.invalidKey, CALL_QUOTA: voice.quota };
      end(!sample && !track ? voice.microphone : errors[error.message] || text.failed);
    }
  }
}

function restoreHistory(channel, history, signal, progress, maxBytes) {
  return new Promise((resolve, reject) => {
    let next = 0, offset = 0, count = 0;
    const chunkSize = Math.max(2, Math.floor((Math.min(maxBytes || 65536, 65536) - 256) / 6));
    const pending = new Set();
    function finish(error) {
      channel.removeEventListener('message', acknowledge);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }
    function abort() { finish(signal.reason); }
    function send() {
      try {
        while (next < history.length && pending.size < 8) {
          const message = history[next];
          let end = Math.min(offset + chunkSize, message.text.length);
          if (end < message.text.length && /[\uD800-\uDBFF]/.test(message.text[end - 1])) end--;
          const text = message.text.slice(offset, end);
          const role = message.role;
          offset = end;
          if (offset === message.text.length) { next++; offset = 0; }
          const id = `history_${++count}`;
          const type = role === 'user' ? 'input_text' : 'output_text';
          pending.add(id);
          channel.send(JSON.stringify({ type: 'conversation.item.create',
            item: { type: 'message', id, role, content: [{ type, text }] } }));
        }
        if (!pending.size) finish();
      } catch (error) { finish(error); }
    }
    function acknowledge({ data }) {
      let event;
      try { event = JSON.parse(data); } catch { return; }
      if (event?.type !== 'conversation.item.added' || !pending.delete(event.item?.id)) return;
      progress();
      send();
    }
    signal.addEventListener('abort', abort, { once: true });
    channel.addEventListener('message', acknowledge);
    send();
  });
}
