import { answer, offer, relayed } from '../../tests/rtc.js';
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { WebSocket } from 'ws';
import { browser, launch } from '../../tests/access.js';
import { fixture } from '../../tests/i18n/index.js';
import { isolateAgent, project } from '../../tests/project.js';
import { voiceSession } from './voice.js';
import { callToken } from '../adapter/voice.js';

before(isolateAgent);

test(fixture.voiceSettings, { timeout: 20000 }, async t => {
  const { root } = await project(t);
  const config = { defaultWorkspace: root, dataDir: root };
  const { base, code, close } = await launch(t, config);
  const client = browser(base);
  const settings = data => client.request('/api/voice', data);
  assert.equal((await settings()).status, 401);
  assert.equal((await client.request('/api/voice-call', {})).status, 401);
  await client.state();
  await client.request('/api/setup', { code, password: randomBytes(24).toString('hex') });
  const { csrfToken } = await client.state();
  const state = await (await settings()).json();
  assert.equal((await client.request('/api/voice-call', {})).status, 400);
  const callMissing = await client.request('/api/voice-call', { id: null, sdp: offer, model: state.call.model });
  assert.equal(callMissing.status, 400);
  assert.deepEqual(await callMissing.json(), { code: 'CALL_KEY' });
  assert.equal(state.call.model, 'gpt-realtime-2.1');
  assert.equal(state.call.voice, 'marin');
  assert.equal(state.call.voices.length, 10);
  for (const call of [{}, { voice: 'bad' }, { model: 'bad' }, { voice: null }, { key: 'bad' }]) {
    assert.equal((await settings({ call })).status, 400);
  }
  await settings({ call: { model: 'gpt-realtime-mini' } });
  await settings({ call: { voice: 'cedar' } });
  assert.equal(state.mode, 'file');
  assert.equal(state.configured, false);
  assert.equal(state.providers.groq.live, undefined);
  for (const data of [{ provider: '__proto__' }, { provider: 'groq', mode: 'live' },
    { provider: 'openai', mode: 'live', model: state.file }, { provider: 'google', key: 'a\nb' }]) {
    assert.equal((await settings(data)).status, 400);
  }
  const key = randomBytes(24).toString('hex');
  const updated = await (await settings({ provider: 'openai', key, mode: 'live' })).json();
  assert.equal(updated.configured, true);
  assert.equal(updated.call.model, 'gpt-realtime-mini');
  assert.equal(updated.call.voice, 'cedar');
  assert.ok(!JSON.stringify(updated).includes(key));
  const startup = await client.request('/api/settings?include=voice');
  assert.equal(startup.headers.get('cache-control'), 'no-store');
  const preferences = await startup.json();
  assert.deepEqual(preferences.voice, updated);
  assert.ok(!JSON.stringify(preferences).includes(key));
  const model = 'whisper-large-v3';
  const groq = await (await settings({ provider: 'groq', mode: 'file', model })).json();
  assert.equal(groq.configured, false);
  assert.equal(groq.file, model);
  assert.equal(groq.call.configured, true);
  assert.equal((await client.request('/api/voice-call', { sample: true, id: null })).status, 400);
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://api.openai.com/v1/realtime/calls') {
      assert.equal(options.headers.Authorization, 'Bearer sample-token');
      assert.equal(options.body, offer);
      return new Response(answer);
    }
    const { session } = JSON.parse(options.body);
    assert.equal(session.model, 'gpt-realtime-mini');
    assert.equal(session.audio.output.voice, 'cedar');
    assert.equal(session.audio.input.turn_detection, null);
    assert.equal(session.audio.input.transcription, undefined);
    return Response.json({ value: 'sample-token' });
  });
  const sample = await client.request('/api/voice-call', { sample: true, model: updated.call.model, sdp: offer + 'a=candidate:1 1 udp 42 127.0.0.1 7654 typ host\r\n' });
  upstream.mock.restore();
  const reply = await sample.json();
  assert.match(reply.sdp, relayed);
  assert.deepEqual(reply, { sdp: reply.sdp, history: [] });
  const connect = (origin = base, token = csrfToken) => new WebSocket(base.replace('http:', 'ws:') + '/api/voice/stream',
    `voice.${token}`, { origin, headers: { cookie: client.cookie } });
  await assert.rejects(once(connect('https://other.invalid'), 'open'));
  await assert.rejects(once(connect(base, 'invalid'), 'open'));
  const [missing] = await once(connect(), 'message');
  assert.equal(JSON.parse(missing).code, 'missing');
  assert.equal((await (await settings({ provider: 'openai' })).json()).mode, 'live');
  await close();
  const restarted = await launch(t, config);
  const restored = browser(restarted.base, client.cookie);
  await restored.state();
  const saved = await (await restored.request('/api/voice')).json();
  assert.deepEqual(saved, updated);
  const cleared = await restored.request('/api/voice', { provider: 'openai', key: null });
  assert.equal((await cleared.json()).configured, false);
});

test(fixture.voiceSocket, async () => {
  function open(mode, run) {
    const ws = new EventEmitter();
    ws.readyState = WebSocket.OPEN;
    ws.frames = [];
    ws.send = data => ws.frames.push(JSON.parse(data));
    ws.close = () => ws.emit('close');
    voiceSession(ws, { mode, rate: 16000, key: randomBytes(8).toString('hex') }, run);
    return ws;
  }
  let received;
  const audio = Buffer.alloc(1600);
  const file = open('file', async (_, data) => { received = data; return fixture.voiceResult; });
  const closed = once(file, 'close');
  file.emit('message', audio, true);
  assert.equal(received, undefined);
  file.emit('message', 'stop', false);
  await closed;
  assert.deepEqual(received, audio);
  assert.deepEqual(file.frames.at(-1), { type: 'done', text: fixture.voiceResult });
  let signal;
  const live = open('live', async (_, stream, abort, send) => {
    signal = abort;
    for await (const chunk of stream) {
      send(fixture.voiceDraft);
      break;
    }
    return fixture.voiceResult;
  });
  live.emit('message', audio, true);
  live.close();
  assert.ok(signal.aborted);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(live.frames.length, 1);
  const invalid = open('file');
  invalid.emit('message', Buffer.alloc(3), true);
  assert.equal(invalid.frames.at(-1).type, 'error');
});

test('OpenAI WebRTC', async () => {
  const key = randomBytes(20).toString('hex');
  const token = await callToken(key, { instructions: 'test', model: 'gpt-realtime-2.1', voice: 'marin' }, async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/realtime/client_secrets');
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer ' + key);
    const { session, expires_after } = JSON.parse(options.body);
    assert.equal(session.model, 'gpt-realtime-2.1');
    assert.equal(session.audio.input.turn_detection.type, 'server_vad');
    assert.equal(session.audio.input.transcription.model, 'gpt-transcribe');
    assert.equal(expires_after.seconds, 60);
    return Response.json({ value: 'ephemeral' });
  });
  assert.equal(token, 'ephemeral');
});

test('independent speech settings and synthesis', { timeout: 25000 }, async t => {
  const { root } = await project(t);
  const config = { defaultWorkspace: root, dataDir: root };
  const { base, code, close } = await launch(t, config);
  const client = browser(base);
  const request = client.request;
  assert.equal((await request('/api/speech', {})).status, 401);
  await client.state();
  await request('/api/setup', { code, password: randomBytes(24).toString('hex') });
  await client.state();
  const patch = speech => request('/api/voice', { speech });
  const read = async () => (await request('/api/voice')).json();
  assert.equal((await read()).speech.mode, 'native');
  for (const value of [{ mode: 'bad' }, { provider: '__proto__' }, { voice: 'other' }, { model: 'bad' }, { mode: 'agent', voice: 'nova' }]) {
    assert.equal((await patch(value)).status, 400);
  }
  await patch({ mode: 'agent' });
  await patch({ voice: 'onyx' });
  const speak = ({ provider, model, voice }) => request('/api/speech', { text: 'test', provider, model, voice });
  const openai = (await read()).speech;
  assert.equal((await speak(openai)).status, 400);
  await request('/api/voice', { provider: 'openai', key: 'test-openai' });
  const credential = await request('/api/voice', { provider: 'elevenlabs', key: 'test-elevenlabs', credentialOnly: true });
  assert.equal((await credential.json()).provider, 'openai');
  await request('/api/voice', { provider: 'groq' });
  const calls = [];
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, payload: JSON.parse(options.body), headers: new Headers(options.headers) });
    return new Response(Uint8Array.of(1, 2, 3), { headers: { 'Content-Type': 'audio/mpeg' } });
  });
  const result = await speak(openai);
  assert.equal(result.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual([...await result.bytes()], [1, 2, 3]);
  assert.equal(calls[0].headers.get('authorization'), 'Bearer test-openai');
  assert.equal(calls[0].payload.voice, 'onyx');
  const eleven = await (await patch({ provider: 'elevenlabs' })).json();
  assert.equal(eleven.provider, 'groq');
  assert.equal((await speak(openai)).status, 409);
  assert.equal((await patch({ voice: '../bad' })).status, 400);
  await patch({ model: 'eleven_multilingual_v2' });
  await patch({ voice: 'customID' });
  const saved = await read();
  assert.equal((await speak(saved.speech)).status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].headers.get('xi-api-key'), 'test-elevenlabs');
  assert.match(calls[1].url, /text-to-speech\/customID\?/);
  assert.equal(calls[1].payload.model_id, 'eleven_multilingual_v2');
  upstream.mock.restore();
  await close();
  const restarted = await launch(t, config);
  const restored = browser(restarted.base, client.cookie);
  await restored.state();
  assert.deepEqual(await (await restored.request('/api/voice')).json(), saved);
  assert.equal((await (await restored.request('/api/voice', { speech: { provider: 'openai' } })).json()).speech.voice, 'onyx');
});

test('preserve speech preferences on upgrade; isolate four additional TTS profiles and credentials', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const { createVoice } = await import('./voice.js');
  const { Readable } = await import('node:stream');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`PRAGMA trusted_schema=OFF;
    CREATE TABLE speech_settings(id INTEGER PRIMARY KEY, mode TEXT NOT NULL, provider TEXT NOT NULL,
      openai_voice TEXT NOT NULL, elevenlabs_voice TEXT NOT NULL, elevenlabs_model TEXT NOT NULL) STRICT;
    INSERT INTO speech_settings VALUES(1,'agent','elevenlabs','onyx','customID','eleven_v3')`);
  const voice = createVoice(db);
  assert.equal(voice.view().speech.voice, 'customID');
  assert.equal(voice.view().speech.model, 'eleven_v3');
  async function save(data, expected = 200) {
    const req = Readable.from([Buffer.from(JSON.stringify(data))]);
    req.method = 'POST';
    req.headers = { 'content-type': 'application/json' };
    await voice.settings(req, { writeHead(status) { assert.equal(status, expected); }, end(value) { assert.ok(!value.includes('secret-')); } });
  }
  const change = (speech, status) => save({ speech }, status);
  await change({ provider: 'openai' });
  assert.equal(voice.view().speech.voice, 'onyx');
  for (const provider of ['minimax', 'azure', 'aliyun', 'google']) {
    await change({ provider });
    assert.equal(voice.view().speech.configured, false);
    await save({ provider, key: `secret-${provider}`, credentialOnly: true });
    assert.equal(voice.view().speech.configured, true);
    assert.equal(voice.view().provider, 'openai');
    if (provider === 'minimax') await change({ voice: 'Chinese (Mandarin)_Sweet_Lady' });
    if (provider === 'azure') {
      await change({ region: 'example.org' }, 400);
      await change({ region: 'eastus' });
    }
    if (provider === 'aliyun') {
      await change({ workspace: 'wrong.invalid' }, 400);
      await change({ workspace: 'llm-test' });
    }
  }
  await change({ provider: 'minimax' });
  assert.equal(createVoice(db).view().speech.voice, 'Chinese (Mandarin)_Sweet_Lady');
  await save({ provider: 'minimax', key: null, credentialOnly: true });
  assert.equal(voice.view().speech.configured, false);
  await change({ provider: 'azure' });
  assert.equal(voice.view().speech.region, 'eastus');
  assert.equal(voice.view().speech.configured, true);
});
