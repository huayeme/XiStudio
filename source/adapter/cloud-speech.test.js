import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { aliyunSpeech } from './cloud-speech.js';
import { synthesize } from './voice.js';

const sample = 'A & <B>';
const signal = () => AbortSignal.timeout(3000);

test('MiniMax decodes hex and rejects provider errors even on HTTP 200', async t => {
  let result = { base_resp: { status_code: 0 }, data: { audio: 'fffb0102' } };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.minimax.cn/v1/t2a_v2');
    assert.equal(options.headers.Authorization, 'Bearer test');
    const payload = JSON.parse(options.body);
    assert.equal(payload.text, sample);
    assert.equal(payload.model, 'speech-2.8-turbo');
    assert.equal(payload.voice_setting.voice_id, 'Chinese (Mandarin)_Warm_Bestie');
    return Response.json(result);
  });
  const run = () => synthesize({ provider: 'minimax', model: 'speech-2.8-turbo', voice: 'Chinese (Mandarin)_Warm_Bestie' }, 'test', sample, signal());
  assert.deepEqual([...await run()], [255, 251, 1, 2]);
  result.data.audio = 'bad';
  await assert.rejects(run(), { statusCode: 502 });
  result = { base_resp: { status_code: 1004 } };
  await assert.rejects(run(), { statusCode: 401 });
});

test('Microsoft Azure uses the configured region, escaping SSML and rejecting invalid hosts', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1');
    assert.equal(options.headers['Ocp-Apim-Subscription-Key'], 'test');
    assert.match(options.body, /<voice name="zh-CN-XiaoxiaoNeural">A &amp; &lt;B&gt;<\/voice>/);
    return new Response(Buffer.from([1,2]), { headers: { 'Content-Type': 'audio/mpeg' } });
  });
  const run = region => synthesize({ provider: 'azure', region, voice: 'zh-CN-XiaoxiaoNeural' }, 'test', sample, signal());
  assert.deepEqual([...await run('eastasia')], [1, 2]);
  await assert.rejects(run('wrong.invalid'));
  assert.equal(fetch.mock.callCount(), 1);
});

test('Gemini TTS preserves the selected voice and converts PCM to WAV', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(url, /gemini-3.8-flash-lite-tts:generateContent$/);
    const { generationConfig } = JSON.parse(options.body);
    assert.equal(generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
    const inlineData = { mimeType: 'audio/L16;codec=pcm;rate=24000', data: 'AQIDBA==' };
    return Response.json({ candidates: [{ content: { role: 'model', parts: [{ inlineData }] } }] });
  });
  const audio = await synthesize({ provider: 'google', model: 'gemini-3.8-flash-lite-tts', voice: 'Kore' }, 'test', sample, signal());
  assert.equal(Buffer.from(audio).toString('ascii', 0, 4), 'RIFF');
  assert.deepEqual([...audio.slice(-4)], [1, 2, 3, 4]);
});

test('CosyVoice waits for task-started, assembles binary frames and aborts pending sockets', async () => {
  let ws;
  class Socket extends EventEmitter {
    constructor(url, options) {
      super();
      assert.equal(options.headers.Authorization, 'Bearer test');
      assert.equal(url, 'wss://llm-test.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference');
      ws = this;
    }
    sent = [];
    send(packet) { this.sent.push(JSON.parse(packet)); }
    event(event) { this.emit('message', JSON.stringify({ header: { event } }), false); }
    close() { this.closed = true; }
    terminate() { this.close(); }
  }
  const run = signal => aliyunSpeech({ model: 'cosyvoice-v3-flash', voice: 'longanyang', workspace: 'llm-test' }, 'test', sample, signal, Socket);
  const result = run(signal());
  ws.emit('open');
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.sent[0].payload.parameters.voice, 'longanyang');
  ws.event('task-started');
  assert.deepEqual(ws.sent.map(p => p.header.action), ['run-task', 'continue-task', 'finish-task']);
  assert.equal(ws.sent[1].payload.input.text, sample);
  ws.emit('message', Buffer.of(1), true);
  ws.emit('message', Buffer.of(2), true);
  ws.event('task-finished');
  assert.deepEqual([...await result], [1, 2]);
  assert.ok(ws.closed);
  const controller = new AbortController();
  const cancelled = run(controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.ok(ws.closed);
});
