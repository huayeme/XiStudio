import { createButton, el } from '../../interface/components/index.js';
import { i18n } from '../../interface/i18n/index.js';
import { requestJson } from '../session.js';

const text = i18n.liveCall;

function gather(pc, signal) {
  if (pc.iceGatheringState === 'complete') return;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('ICE_TIMEOUT')), 10000);
    const abort = () => finish(signal.reason);
    const check = () => { if (pc.iceGatheringState === 'complete') finish(); };
    function finish(error) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      pc.removeEventListener('icegatheringstatechange', check);
      if (error) reject(error); else resolve();
    }
    signal.addEventListener('abort', abort, { once: true });
    pc.addEventListener('icegatheringstatechange', check);
    check();
  });
}

function delegation(agent, actions, send, signal) {
  const form = el('div', 'xs-live-task');
  const hint = el('span', 't-caption', text.task);
  const input = el('textarea', 'ui-textarea');
  input.ariaLabel = text.task;
  input.rows = 2;
  let pending, working = false;
  function reply(id, content) { send('session.commentary.append', { delegation_id: id, content }); }
  function dismiss() {
    pending = null;
    form.hidden = true;
    input.value = '';
  }
  const decline = createButton(text.decline, { onClick() { reply(pending, text.rejected); dismiss(); } });
  const approve = createButton(text.approve, { variant: 'primary', onClick: async () => {
    const question = input.value.trim();
    if (!pending || !question || working) return;
    const issue = agent.check();
    if (issue) { hint.textContent = issue; return; }
    const id = pending;
    working = true;
    dismiss();
    progress.hidden = false;
    let answer = '';
    try {
      const status = await agent.send(question, delta => { answer += delta; });
      if (signal.aborted) return;
      if (!answer || !['done', 'truncated'].includes(status)) return reply(id, text.taskFailed);
      const bytes = new TextEncoder().encode(answer);
      const excerpt = bytes.length > 360 ? new TextDecoder().decode(bytes.subarray(0, 360), { stream: true }) + text.shortened : answer;
      reply(id, text.result + excerpt);
    } catch { if (!signal.aborted) reply(id, text.taskFailed); }
    finally { progress.hidden = true; working = false; }
  } });
  const progress = el('p', 't-caption', text.working);
  progress.hidden = form.hidden = true;
  form.append(hint, input, decline, approve);
  actions.before(form, progress);
  signal.addEventListener('abort', () => { dismiss(); progress.hidden = true; }, { once: true });
  return (id, transcript) => {
    if (!id || pending === id) return;
    if (pending || working) return reply(id, text.taskBusy);
    pending = id;
    hint.textContent = text.task;
    input.value = transcript;
    form.hidden = false;
  };
}

export async function startLive({ pc, channel, signal, sample, session, agent, actions, status, speaker, track,
  update, connected, end, close, setHangup, setMute }) {
  const video = sample ? null : pc.addTransceiver('video', { direction: 'sendonly' });
  const preview = el('video', 'xs-live-camera');
  preview.muted = preview.autoplay = preview.playsInline = true;
  const camera = createButton(text.camera, { onClick: toggle });
  actions.prepend(camera);
  actions.before(preview);
  camera.hidden = preview.hidden = true;
  let cameraTrack, started = false, closing = false, timer, sequence = 0;
  const lines = new Map();
  function send(type, payload = {}) {
    if (!signal.aborted && !closing && channel.readyState === 'open') {
      channel.send(JSON.stringify({ type, event_id: crypto.randomUUID(), ...payload }));
    }
  }
  const delegate = sample ? null : delegation(agent, actions, send, signal);
  function release() {
    cameraTrack?.stop();
    cameraTrack = null;
    preview.srcObject = null;
    preview.hidden = true;
    camera.querySelector('span').textContent = text.camera;
  }
  async function toggle() {
    camera.disabled = true;
    status.textContent = text.connected;
    try {
      if (cameraTrack) {
        release();
        await video.sender.replaceTrack(null);
        send('session.thinking.append', { delegation_id: null, content: text.cameraOff });
        return;
      }
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      const input = media.getVideoTracks()[0];
      if (closing || signal.aborted) return input.stop();
      cameraTrack = input;
      await video.sender.replaceTrack(input);
      if (input !== cameraTrack) return;
      if (input.readyState === 'ended') return release();
      input.onended = () => { if (cameraTrack === input) void toggle(); };
      preview.srcObject = media;
      preview.hidden = false;
      camera.querySelector('span').textContent = text.stopCamera;
      send('session.thinking.append', { delegation_id: null, content: text.cameraOn });
    } catch { release(); if (!closing && !signal.aborted) status.textContent = text.cameraError; }
    finally { camera.disabled = false; }
  }
  function hangup() {
    if (closing || signal.aborted) return;
    if (!started || channel.readyState !== 'open') return sample ? close() : end(i18n.call.ended);
    send('session.close');
    closing = true;
    track?.stop();
    release();
    speaker.pause();
    actions.inert = true;
    status.textContent = text.closing;
    clearTimeout(timer);
    timer = setTimeout(() => end(text.unconfirmed), 15000);
  }
  signal.addEventListener('abort', () => {
    if (started && !closing && channel.readyState === 'open') channel.send(JSON.stringify({ type: 'session.close' }));
    clearTimeout(timer);
    actions.inert = camera.disabled = false;
    camera.hidden = true;
    release();
  }, { once: true });
  setHangup(hangup);
  setMute(() => send(track.enabled ? 'session.input_audio.unmute' : 'session.input_audio.mute'));
  channel.addEventListener('message', ({ data }) => {
    let event;
    try { event = JSON.parse(data); } catch { return; }
    const type = event?.type;
    if (type === 'session.closed') {
      closing = true;
      if (sample) close(); else end(i18n.call.ended);
      return;
    }
    if (type === 'error') return end(closing ? text.unconfirmed : i18n.call.failed);
    if (closing) return;
    if (type === 'session.started' && !started) {
      started = true;
      if (!sample) {
        connected();
        camera.hidden = video.currentDirection !== 'sendonly';
      } else timer = setTimeout(hangup, 15000);
      status.textContent = text.connected;
      return;
    }
    if (type === 'session.delegation.created' && event.delegation?.target === 'client') {
      delegate?.(event.delegation.id, lines.get(true)?.content ?? '');
      return;
    }
    const user = type === 'session.input_transcript.delta';
    if ((!user && type !== 'session.output_transcript.delta') || !event.delta) return;
    let line = lines.get(user);
    if (!line || event.start_ms - line.end > 1200) {
      line = { id: `live-${++sequence}`, content: '' };
      lines.set(user, line);
    }
    line.content += event.delta;
    line.end = event.end_ms;
    update({ type: user ? 'conversation.item.input_audio_transcription.delta' : 'response.output_audio_transcript.delta',
      item_id: line.id, delta: event.delta });
    if (sample) { clearTimeout(timer); timer = setTimeout(hangup, 3000); }
  }, { signal });
  await pc.setLocalDescription(await pc.createOffer());
  signal.throwIfAborted();
  await gather(pc, signal);
  signal.throwIfAborted();
  const payload = sample ? { sample: true } : { id: session.id ?? null };
  const result = await requestJson('voice-call', { ...payload, sdp: pc.localDescription.sdp }, signal);
  if (result.partial) actions.before(el('p', 't-caption', text.partial));
  await pc.setRemoteDescription({ type: 'answer', sdp: result.sdp });
}
