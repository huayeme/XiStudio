import { createOpenAI } from '@ai-sdk/openai';
import { streamTranscription, transcribe } from 'ai';

export async function recognize(blob, apiKey) {
  const provider = createOpenAI({ apiKey, baseURL: 'https://api.openai.com/v1' });
  try {
    const { text } = await transcribe({
      model: provider.transcription('gpt-transcribe'),
      audio: new Uint8Array(await blob.arrayBuffer()),
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(90000),
    });
    return { text };
  } catch (e) {
    const errors = { 400: '音频格式或参数不受支持', 401: 'API Key 无效', 403: '无访问权限', 404: '模型不可用', 429: '请检查 API 额度或请求频率' };
    return { error: errors[e.statusCode] || '转写失败，请检查网络和音频' };
  }
}

const processor = `
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(1200);
    this.used = 0;
    this.port.onmessage = () => {
      if (this.used) this.port.postMessage(this.buffer.slice(0, this.used).buffer);
      this.port.postMessage(null);
      this.done = true;
    };
  }
  process(inputs) {
    if (this.done) return false;
    const channel = inputs[0]?.[0];
    if (channel) for (const sample of channel) {
      this.buffer[this.used++] = Math.max(-32768, Math.min(32767, sample * 32768));
      if (this.used === this.buffer.length) {
        this.port.postMessage(this.buffer.buffer);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);`;

export async function dictate(apiKey, audio, signal, update) {
  const provider = createOpenAI({ apiKey, baseURL: 'https://api.openai.com/v1' });
  const result = streamTranscription({
    model: provider.transcription('gpt-live-transcribe'), audio, abortSignal: signal,
    inputAudioFormat: { type: 'audio/pcm', rate: 24000 },
    providerOptions: { openai: { streaming: { delay: 'low' } } },
  });
  let draft = '';
  for await (const part of result.fullStream) {
    if (part.type === 'error') throw part.error;
    if (part.type === 'transcript-delta') {
      draft += part.delta;
      update(draft);
    }
  }
  return await result.text;
}

export async function listen(apiKey, controls, update, started) {
  const context = new AudioContext({ sampleRate: 24000 });
  const { signal } = controls;
  let stream, node, limit, finish, closed = false;
  function release() {
    stream?.getTracks().forEach(track => track.stop());
    node?.disconnect();
    if (context.state !== 'closed') context.close().catch(() => {});
  }
  signal.addEventListener('abort', release, { once: true });
  try {
    await context.resume();
    stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1}});
    signal.throwIfAborted();
    const url = URL.createObjectURL(new Blob([processor], {type:'text/javascript'}));
    try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    signal.throwIfAborted();
    node = new AudioWorkletNode(context, 'capture', {channelCount:1, channelCountMode:'explicit'});
    const audio = new ReadableStream({
      start(controller) {
        node.port.onmessage = ({data}) => {
          if (closed || signal.aborted) return;
          if (data === null) {
            closed = true;
            controller.close();
            release();
          } else if (controller.desiredSize < -200) controls.abort();
          else controller.enqueue(new Uint8Array(data));
        };
      },
      cancel() { closed = true; },
    });
    node.onprocessorerror = () => controls.abort();
    context.createMediaStreamSource(stream).connect(node).connect(context.destination);
    let stopping = false;
    function stop() {
      if (stopping) return;
      stopping = true;
      clearTimeout(limit);
      finish = setTimeout(() => controls.abort(), 20000);
      node.port.postMessage('flush');
      stream.getTracks().forEach(track => track.stop());
      started(null);
    }
    stream.getAudioTracks()[0].onended = stop;
    limit = setTimeout(stop, 120000);
    started(stop);
    return await dictate(apiKey, audio, signal, update);
  } finally {
    closed = true;
    clearTimeout(limit);
    clearTimeout(finish);
    signal.removeEventListener('abort', release);
    release();
  }
}

export { startCall } from './call.js';
