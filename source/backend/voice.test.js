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
  const callMissing = await client.request('/api/voice-call', { id: null });
  assert.equal(callMissing.status, 400);
  assert.deepEqual(await callMissing.json(), { code: 'CALL_KEY' });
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
  const token = await callToken(key, 'test', async (url, options) => {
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
