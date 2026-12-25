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

export function openCall(configure) {
  const dialog = el('dialog', 'xs-call');
  dialog.ariaLabel = text.title;
  const status = el('span', 't-caption'), clock = el('span', 't-caption');
  status.setAttribute('role', 'status');
  const header = el('div'), actions = el('div'), history = el('section', 't-body');
  const speaker = el('audio');
  const controller = new AbortController();
  const { signal } = controller;
  const update = subtitles(history);
  let pc, track, timeout, disconnected, ticker;
  const start = createButton(text.start, { variant: 'primary', onClick: connect });
  const setup = createButton(text.configure, { onClick() { close(); configure(); } });
  const mute = createButton(text.mute, { onClick() {
    track.enabled = !track.enabled;
    mute.querySelector('span').textContent = track.enabled ? text.mute : text.unmute;
    mute.setAttribute('aria-pressed', String(!track.enabled));
  } });
  const play = createButton(text.play, { onClick: playAudio });
  const stop = createButton(text.hangup, { variant: 'danger', onClick: () => end(text.ended) });
  const dismiss = createButton(text.close, { onClick: close });
  setup.hidden = mute.hidden = stop.hidden = play.hidden = true;
  header.append(el('strong', '', text.title), status, clock);
  actions.append(play, mute, stop, dismiss, start, setup);
  dialog.append(header, el('p', 't-caption', text.note), history, speaker, actions);
  document.body.append(dialog);
  dialog.oncancel = event => { event.preventDefault(); close(); };
  window.addEventListener('pagehide', close, { signal });
  window.addEventListener('xs-lock', close, { signal });
  dialog.showModal();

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
    timeout = setTimeout(() => end(text.ended), 120000);
  }
  function receive({ data }) {
    let item;
    try { item = JSON.parse(data); } catch { return; }
    if (typeof item?.type !== 'string') return;
    if (item.type === 'error' || (item.type === 'response.done' && item.response?.status === 'failed')) return end(text.failed);
    if (states[item.type]) status.textContent = states[item.type];
    update(item);
  }
  async function connect() {
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return end(voice.unsupported);
    start.hidden = dismiss.hidden = true;
    stop.hidden = false;
    status.textContent = text.connecting;
    timeout = setTimeout(() => end(text.timeout), 30000);
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      track = media.getAudioTracks()[0];
      if (signal.aborted) return track.stop();
      track.onended = () => end(voice.microphone);
      pc = new RTCPeerConnection();
      pc.addTrack(track, media);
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
      channel.addEventListener('open', connected, { signal, once: true });
      channel.addEventListener('message', receive, { signal });
      channel.addEventListener('close', fail, { signal });
      channel.addEventListener('error', fail, { signal });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const { token } = await requestJson('voice-call', {}, signal);
      const answer = await fetch('https://api.openai.com/v1/realtime/calls', {
        method: 'POST', signal, body: offer.sdp,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/sdp' },
      });
      if (!answer.ok) return end(answer.status === 429 ? voice.quota : text.failed);
      await pc.setRemoteDescription({ type: 'answer', sdp: await answer.text() });
    } catch (error) {
      if (signal.aborted) return;
      setup.hidden = error.message !== 'CALL_KEY';
      const errors = { CALL_KEY: text.missing, CALL_AUTH: voice.invalidKey, CALL_QUOTA: voice.quota };
      end(!track ? voice.microphone : errors[error.message] || text.failed);
    }
  }
}
