import { i18n } from '../../interface/i18n/index.js';
import { createIconButton, el, iconEl, showToast } from '../../interface/components/index.js';
import { openVoiceSocket, requestJson } from '../session.js';
import { cache } from '../cache.js';
import { openCall } from './call.js';

const text = i18n.voice;

function capture({ onStatus, onText, onEnd }) {
  let socket, context, stream, node, timer, limit, clock;
  let phase = 'starting';
  const deadline = ms => {
    clearTimeout(timer);
    timer = setTimeout(() => finish('timeout'), ms);
  };
  function release() {
    clearInterval(clock);
    clearTimeout(limit);
    node?.disconnect();
    node?.port.close();
    stream?.getTracks().forEach(track => track.stop());
    context?.close().catch(() => {});
    node = stream = context = null;
  }
  function finish(code, result) {
    if (!phase) return;
    phase = null;
    clearTimeout(timer);
    release();
    socket?.close();
    window.removeEventListener('pagehide', cancel);
    document.removeEventListener('visibilitychange', visibility);
    onEnd(code, result);
  }
  function cancel() { finish(); }
  function visibility() {
    if (!document.hidden) return;
    if (phase === 'recording') stop();
    else if (phase === 'starting') cancel();
  }
  function stop() {
    if (phase !== 'recording') return;
    phase = 'processing';
    clearInterval(clock);
    onStatus(text.processing, false);
    deadline(3000);
    node.port.postMessage('stop');
  }
  async function start({ rate, mode, maxSeconds }) {
    try {
      context = new AudioContext({ sampleRate: rate });
      const ready = Promise.all([context.resume(), context.audioWorklet.addModule(new URL('./capture.js', import.meta.url))]);
      const microphone = navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } }).then(media => {
        if (phase) stream = media;
        else media.getTracks().forEach(track => track.stop());
      });
      await Promise.all([ready, microphone]);
      if (!phase) return;
      stream.getAudioTracks()[0].onended = () => finish('microphone');
      node = new AudioWorkletNode(context, 'capture');
      node.onprocessorerror = () => finish('microphone');
      let remaining = rate * 2 * maxSeconds;
      node.port.onmessage = ({ data }) => {
        if (!phase) return;
        if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > rate * 10) return finish('interrupted');
        if (data === null) {
          release();
          deadline(50000);
          socket.send('stop');
        } else if (remaining) {
          const size = Math.min(data.byteLength, remaining);
          socket.send(new Uint8Array(data, 0, size));
          remaining -= size;
          if (!remaining) stop();
        }
      };
      context.createMediaStreamSource(stream).connect(node).connect(context.destination);
      phase = 'recording';
      clearTimeout(timer);
      const begin = performance.now();
      const tick = () => {
        const seconds = Math.floor((performance.now() - begin) / 1000);
        const time = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
        onStatus(`${text[mode]}  ${time}`, true);
      };
      tick();
      clock = setInterval(tick, 1000);
      limit = setTimeout(stop, maxSeconds * 1000);
    } catch { finish('microphone'); }
  }
  window.addEventListener('pagehide', cancel);
  document.addEventListener('visibilitychange', visibility);
  deadline(15000);
  try {
    socket = openVoiceSocket();
    socket.onmessage = event => {
      if (!phase) return;
      const data = JSON.parse(event.data);
      if (data.type === 'ready') start(data);
      if (data.type === 'draft') onText(data.text);
      if (data.type === 'done') finish(null, data.text);
      if (data.type === 'error') finish(data.code);
    };
    socket.onclose = socket.onerror = () => finish('interrupted');
  } catch { queueMicrotask(() => finish('interrupted')); }
  return { cancel, stop };
}

export function createVoiceInput(configure, agentFor) {
  let active, view, opening;
  function sync() {
    const { mic, cancel, status, left, input, syncSend } = view;
    view.call.hidden = left.hidden = !!active;
    input.readOnly = !!active;
    cancel.hidden = status.hidden = !active;
    status.textContent = active?.label ?? '';
    mic.hidden = !!active && !active.recording;
    mic.classList.toggle('xs-recording', !!active?.recording);
    mic.ariaLabel = mic.title = active ? text.stop : i18n.chat.voice;
    mic.replaceChildren(iconEl(active ? 'stop' : 'mic'));
    syncSend();
  }
  function begin() {
    if (active) return active.stop();
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) return showToast(text.unsupported, 'error');
    const { input, item } = view;
    const original = input.value;
    const start = input.selectionStart, end = input.selectionEnd;
    function write(value) {
      view.input.value = original.slice(0, start) + value + original.slice(end);
      const caret = start + value.length;
      view.input.setSelectionRange(caret, caret);
      view.input.scrollTop = view.input.scrollHeight;
    }
    active = { item, label: text.starting, ...capture({
      onStatus(label, recording) {
        const changed = active.recording !== recording;
        Object.assign(active, { label, recording });
        if (changed) sync();
        else view.status.textContent = label;
      },
      onText: write,
      onEnd(code, result) {
        active = null;
        if (result) {
          write(result);
          view.input.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          view.input.value = original;
          view.input.setSelectionRange(start, end);
        }
        sync();
        if (code) showToast(text[code], 'error');
        if (code === 'missing') configure();
      },
    }) };
    sync();
  }
  return function mount(item, input, left, right, syncSend) {
    if (active && (active.item !== item || item.archived)) active.cancel();
    const mic = createIconButton('mic', { label: i18n.chat.voice, onClick: begin });
    const cancel = createIconButton('close', { label: i18n.chat.cancel, onClick: () => active?.cancel() });
    const status = el('span', 't-caption xs-voice-status');
    left.after(status);
    const call = createIconButton('phone', { label: i18n.call.title, async onClick() {
      if (opening) return;
      opening = true;
      try {
        const state = await cache.read(['voice'], () => requestJson('voice', undefined, AbortSignal.timeout(15000)), { force: true });
        if (view.item !== item || active || !view.call.isConnected) return;
        openCall({ configure, session: item, state, agent: agentFor(item) });
      } catch { showToast(text.loadFailed, 'error'); }
      finally { opening = false; }
    } });
    right.append(cancel, mic, call);
    if (active) input.value = view.input.value;
    view = { item, input, left, mic, call, cancel, status, syncSend };
    sync();
  };
}
