import { startLive } from './live-call.js';
import { agentCall } from './agent-call.js';
import { control, voiceOrb } from './call-ui.js';
import { createButton, createIconButton, el } from '../../interface/components/index.js';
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
    const follow = !container.clientHeight || container.scrollHeight - container.scrollTop - container.clientHeight < 60;
    if (!rows.has(id)) {
      const row = el('p'), content = el('span');
      row.className = user ? 'user' : 'reply';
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
  const existing = document.querySelector('.xs-call');
  if (existing) {
    existing.querySelector('.xs-call-expand')?.click();
    return;
  }
  const isAgent = (sample ?? state?.speech)?.mode === 'agent';
  const isLive = !isAgent && (sample ?? state?.call)?.model === 'gpt-live-1.2';
  const title = isAgent ? i18n.agentCall.agent : isLive ? i18n.liveCall.title : text.title;
  const dialog = el('dialog', 'xs-call');
  dialog.ariaLabel = sample ? text.sample : title;
  const status = el('span'), clock = el('span', 'xs-call-clock');
  status.setAttribute('role', 'status');
  const header = el('header'), actions = el('footer'), history = el('section', 'xs-call-history');
  const center = el('div', 'xs-call-center'), activity = el('div', 'xs-call-status');
  const bars = el('div', 'xs-call-wave');
  for (let i = 0; i < 6; i++) bars.append(el('i'));
  activity.append(bars, status);
  center.append(voiceOrb(), activity);
  const heading = el('div');
  const mode = el('span', 'xs-call-mode', text.title);
  const meta = el('div', 'xs-call-meta');
  meta.append(mode, clock);
  heading.append(el('strong', '', isLive && !sample ? text.live : dialog.ariaLabel), meta);
  const speaker = el('audio');
  const controller = new AbortController();
  const { signal } = controller;
  const update = subtitles(history);
  const activityChange = new MutationObserver(() => {
    center.classList.toggle('speaking', [text.listening, text.replying].includes(status.textContent));
  });
  activityChange.observe(status, { childList: true });
  signal.addEventListener('abort', () => activityChange.disconnect(), { once: true });
  let pc, track, timeout, disconnected, ticker, onMute, hangup;
  const start = createButton(text.start, { variant: 'primary', onClick: connect });
  const setup = createButton(text.configure, { onClick() { close(); configure(); } });
  const mute = control('mic', text.mute, () => {
    track.enabled = !track.enabled;
    onMute?.();
    mute.lastChild.textContent = track.enabled ? text.mute : text.unmute;
    mute.ariaPressed = String(!track.enabled);
  });
  const captions = control('captions', text.captions, () => {
    history.hidden = !history.hidden;
    captions.ariaPressed = String(!history.hidden);
    if (!history.hidden) history.scrollTop = history.scrollHeight;
  });
  captions.ariaPressed = 'true';
  const interrupt = control('stop', i18n.agentCall.interrupt);
  const play = createButton(text.play, { onClick: playAudio });
  const stop = control('phone', sample ? text.stopSample : text.hangup, () => hangup ? hangup() : sample ? close() : end(text.ended));
  stop.classList.add('xs-call-stop');
  const dismiss = createButton(text.close, { onClick: close });
  const fold = createIconButton('chevronDown', { label: text.minimize, onClick: minimize });
  const info = createIconButton('moreHorizontal', { label: text.details, onClick() {
    notice.hidden = !notice.hidden;
    info.ariaExpanded = String(!notice.hidden);
  } });
  const expand = createIconButton('expand', { label: text.expand, onClick: restore });
  expand.classList.add('xs-call-expand');
  expand.hidden = fold.hidden = info.hidden = captions.hidden = interrupt.hidden = true;
  setup.hidden = mute.hidden = stop.hidden = play.hidden = true;
  header.append(fold, expand, heading, info);
  actions.append(mute, interrupt, captions, stop, dismiss, start, setup);
  const note = sample ? `${sample.model} · ${i18n.speech.presets[sample.provider]?.[sample.voice] ?? sample.voice}` : isAgent ?
    i18n.agentCall.note(voice.names[state.provider], voice.names[state.speech.provider]) : isLive ? i18n.liveCall.note : text.note;
  const notice = el('p', 'xs-call-note', note);
  dialog.append(header, center, notice, history, speaker, play, actions);
  document.body.append(dialog);
  dialog.oncancel = event => { event.preventDefault(); if (hangup && !signal.aborted) hangup(); else close(); };
  window.addEventListener('pagehide', close, { signal });
  window.addEventListener('xs-lock', close, { signal });
  dialog.onkeydown = event => { if (event.key === 'Escape') event.stopPropagation(); };
  dialog.showModal();
  if (sample) connect();

  function minimize() {
    notice.hidden = true;
    info.ariaExpanded = 'false';
    dialog.close();
    dialog.classList.add('compact');
    expand.hidden = false;
    dialog.show();
  }
  function restore() {
    if (expand.hidden) return;
    dialog.close();
    dialog.classList.remove('compact');
    expand.hidden = true;
    dialog.showModal();
    history.scrollTop = history.scrollHeight;
  }
  function end(message) {
    if (signal.aborted) return;
    restore();
    controller.abort();
    dialog.classList.remove('active');
    dialog.classList.add('ended');
    notice.hidden = fold.hidden = info.hidden = captions.hidden = interrupt.hidden = true;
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
    dialog.classList.add('active');
    fold.hidden = info.hidden = captions.hidden = mute.hidden = false;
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
    notice.hidden = !sample;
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
      const payload = { model: (sample ?? state.call).model, ...(sample ? { sample: true } : { id: session.id ?? null }) };
      if (isLive) {
        await startLive({ pc, channel, signal, sample, payload, agent, actions, status, speaker, track, mode, captions, restore,
          update, connected, end, close, setHangup(fn) { hangup = fn; }, setMute(fn) { onMute = fn; } });
        return;
      }
      channel.addEventListener('message', receive, { signal });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const { sdp, history } = await requestJson('voice-call', { ...payload, sdp: offer.sdp }, signal);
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
      await pc.setRemoteDescription({ type: 'answer', sdp });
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
