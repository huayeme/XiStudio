import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fixture } from '../../tests/i18n/index.js';
import { providers, recognize } from './voice.js';

const key = randomBytes(20).toString('hex');
const config = { provider: 'openai', key, rate: 24000 };

test(fixture.voiceFile, async () => {
  const audio = Buffer.from([1, 2, 3, 4]);
  const model = Object.keys(providers.openai.file)[0];
  const result = await recognize({ ...config, model, mode: 'file' }, audio, AbortSignal.timeout(3000), null, {
    async fetch(url, { headers, body }) {
      assert.equal(new Headers(headers).get('authorization'), `Bearer ${key}`);
      assert.equal(body.get('model'), model);
      const file = body.get('file');
      assert.equal(file.type, 'audio/wav');
      const wav = Buffer.from(await file.arrayBuffer());
      assert.equal(wav.readUInt32LE(24), config.rate);
      assert.equal(wav.readUInt32LE(40), audio.length);
      assert.deepEqual(wav.subarray(44), audio);
      return Response.json({ text: fixture.voiceResult });
    },
  });
  assert.equal(result, fixture.voiceResult);
});

test(fixture.voiceLive, { timeout: 5000 }, async () => {
  const drafts = [];
  const model = Object.keys(providers.openai.live)[0];
  let input, closed = false;
  const audio = new ReadableStream({ start(controller) {
    input = controller;
    controller.enqueue(Buffer.alloc(2400));
  } });
  class Socket {
    bufferedAmount = 0;
    constructor() { queueMicrotask(() => this.onopen()); }
    send(frame) {
      const data = JSON.parse(frame);
      if (data.session) assert.equal(data.session.audio.input.transcription.model, model);
      if (data.audio) this.emit('delta', { delta: fixture.voiceDraft });
      if (data.type === 'input_audio_buffer.commit') this.emit('completed', { transcript: fixture.voiceResult });
    }
    emit(event, fields) {
      this.onmessage({ data: JSON.stringify({ type: `conversation.item.input_audio_transcription.${event}`, item_id: '1', ...fields }) });
    }
    close() { closed = true; }
  }
  const result = await recognize({ ...config, model, mode: 'live' }, audio, AbortSignal.timeout(3000), value => {
    drafts.push(value);
    if (drafts.length === 1) input.close();
  }, { webSocket: Socket });
  assert.deepEqual(drafts, [fixture.voiceDraft, fixture.voiceResult]);
  assert.equal(result, fixture.voiceResult);
  assert.equal(closed, true);
});
