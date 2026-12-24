import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createLab } from './server.js';

test('STT: local origin, multipart request, transcript and upstream errors', async t => {
  const calls = [];
  const lab = createLab('test-secret', async (url, options) => {
    calls.push({url,...options});
    return calls.length === 1 ? Response.json({text:'测试'}) : new Response('test-secret',{status:401});
  });
  lab.listen(0,'127.0.0.1');
  await once(lab,'listening');
  t.after(() => lab.close());
  const origin = `http://127.0.0.1:${lab.address().port}`;
  const html = await (await fetch(origin)).text();
  assert.ok(!html.includes('test-secret'));
  const post = (body, site = origin) => fetch(origin+'/transcribe', {method:'POST', headers:{origin:site,'x-audio-format':'webm'},body});
  assert.equal((await post('fixture','https://example.org')).status,403);
  assert.equal((await post('')).status,400);
  assert.equal((await post(new Uint8Array(25000001))).status,413);
  const audio = Uint8Array.of(0x1a,0x45,0xdf,0xa3);
  assert.deepEqual(await (await post(audio)).json(),{text:'测试'});
  assert.equal(calls.length,1);
  const call = calls[0];
  assert.equal(call.url,'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(new Headers(call.headers).get('authorization'),'Bearer test-secret');
  assert.equal(call.body.get('model'),'gpt-transcribe');
  assert.match(new Headers(call.headers).get('user-agent'), /ai-sdk-provider-utils\//);
  assert.equal(call.body.get('file').type,'audio/webm');
  assert.deepEqual(new Uint8Array(await call.body.get('file').arrayBuffer()), audio);
  const denied = await post('fixture');
  assert.equal(denied.status,401);
  assert.ok(!(await denied.text()).includes('test-secret'));
});

test('STT: stream draft before commit and return corrected final text', {timeout:5000}, async t => {
  const { dictate } = await import('./browser.js');
  const NativeSocket = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = NativeSocket; });
  const frames = [], drafts = [];
  let input, closed = false;
  globalThis.WebSocket = class {
    bufferedAmount = 0;
    constructor() { queueMicrotask(() => this.onopen()); }
    send(frame) {
      const data = JSON.parse(frame);
      frames.push(data);
      if (data.audio) this.emit('delta', {delta:'实时'});
      if (data.type === 'input_audio_buffer.commit') this.emit('completed', {transcript:'实时听写。'});
    }
    emit(event, fields) {
      this.onmessage({data:JSON.stringify({type:`conversation.item.input_audio_transcription.${event}`,item_id:'1',...fields})});
    }
    close() { closed = true; }
  };
  const audio = new ReadableStream({start(controller) {
    input = controller;
    input.enqueue(new Uint8Array(2400));
  }});
  const result = await dictate('test-only', audio, AbortSignal.timeout(3000), draft => {
    drafts.push(draft);
    input.close();
  });
  assert.equal(frames[0].session.audio.input.transcription.model,'gpt-live-transcribe');
  assert.deepEqual(frames.map(f => f.type), ['session.update','input_audio_buffer.append','input_audio_buffer.commit']);
  assert.deepEqual(drafts,['实时']);
  assert.equal(result,'实时听写。');
  assert.equal(closed,true);
});
