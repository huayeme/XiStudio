import { mediaRelay, withoutCandidates } from './media-relay.js';
import { createLiveSession, liveModel, liveVoices, eagernessLevels } from '../adapter/live.js';
import { WebSocketServer, WebSocket } from 'ws';
import { i18n } from '../interface/i18n/index.js';
import { speechModels, callModels, callVoices, callToken, providers, recognize } from '../adapter/voice.js';
import { createSpeech } from './speech.js';
import { body, json } from './http.js';

const maxSeconds = 120;

export function createVoice(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS voice_provider (
    provider TEXT PRIMARY KEY, mode TEXT NOT NULL, file TEXT NOT NULL, live TEXT, api_key TEXT,
    selected INTEGER NOT NULL CHECK(selected IN (0,1))
  ) STRICT`);
  db.exec(`CREATE TABLE IF NOT EXISTS voice_call (
    id INTEGER PRIMARY KEY CHECK(id=1), model TEXT NOT NULL, voice TEXT NOT NULL
  ) STRICT`);
  db.prepare('INSERT OR IGNORE INTO voice_call VALUES(1,?,?)').run(callModels[0], callVoices[0]);
  const readCall = db.prepare('SELECT model, voice FROM voice_call WHERE id=1');
  const writeCall = db.prepare('UPDATE voice_call SET model=coalesce(?,model), voice=coalesce(?,voice) WHERE id=1');
  db.exec(`CREATE TABLE IF NOT EXISTS live_call (
    id INTEGER PRIMARY KEY CHECK(id=1), voice TEXT NOT NULL, eagerness TEXT NOT NULL
  ) STRICT`);
  db.prepare('INSERT OR IGNORE INTO live_call VALUES(1,?,?)').run(liveVoices[0], 'medium');
  const readLive = db.prepare('SELECT voice, eagerness FROM live_call WHERE id=1');
  const writeLive = db.prepare('UPDATE live_call SET voice=coalesce(?,voice), eagerness=coalesce(?,eagerness) WHERE id=1');
  const models = [liveModel, ...callModels];
  function callConfig() {
    const { model, voice } = readCall.get();
    return model === liveModel ? { model, ...readLive.get(), voices: liveVoices, eagernessLevels } : { model, voice, voices: callVoices };
  }
  const get = db.prepare('SELECT * FROM voice_provider WHERE provider=?');
  const selected = db.prepare('SELECT provider FROM voice_provider WHERE selected=1');
  const clear = db.prepare('UPDATE voice_provider SET selected=0 WHERE selected=1');
  const credential = db.prepare(`INSERT INTO voice_provider(provider,mode,file,live,api_key,selected)
    VALUES(?,?,?,?,?,0) ON CONFLICT(provider) DO UPDATE SET api_key=excluded.api_key`);
  const put = db.prepare('INSERT OR REPLACE INTO voice_provider(provider,mode,file,live,api_key,selected) VALUES(?,?,?,?,?,1)');
  function current(provider = selected.get()?.provider ?? 'openai') {
    const models = providers[provider];
    return get.get(provider) ?? { provider, mode: 'file', file: Object.keys(models.file)[0],
      live: models.live ? Object.keys(models.live)[0] : null, api_key: null };
  }
  const speech = createSpeech(db, provider => get.get(provider)?.api_key);
  function view() {
    const { provider, mode, file, live, api_key } = current();
    return { provider, mode, file, live, configured: !!api_key, providers,
      speech: speech.view(),
      call: { ...callConfig(), models, configured: !!current('openai').api_key } };
  }
  async function settings(req, res) {
    if (req.method === 'GET') return json(res, 200, view());
    const invalid = () => json(res, 400, { code: 'INVALID_INPUT' });
    if (req.method !== 'POST') return invalid();
    const data = await body(req, 8192);
    if (data?.speech) {
      if (Object.keys(data).length !== 1 || !speech.update(data.speech)) return invalid();
      return json(res, 200, view());
    }
    if (data?.call) {
      const { model = readCall.get().model, voice, eagerness } = data.call;
      const live = model === liveModel;
      if (Object.keys(data).length !== 1 || !Object.keys(data.call).length || !models.includes(model) ||
          Object.keys(data.call).some(k => !['model', 'voice', 'eagerness'].includes(k)) ||
          (voice !== undefined && !(live ? liveVoices : callVoices).includes(voice)) ||
          (eagerness !== undefined && (!live || !eagernessLevels.includes(eagerness)))) return invalid();
      db.exec('BEGIN IMMEDIATE');
      try {
        writeCall.run(model, live ? null : voice ?? null);
        if (live) writeLive.run(voice ?? null, eagerness ?? null);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return json(res, 200, view());
    }
    if (!data || typeof data.provider !== 'string') return invalid();
    if ('key' in data && data.key !== null && (typeof data.key !== 'string' || !/^[!-~]{1,4096}$/.test(data.key))) return invalid();
    if (data.credentialOnly === true && !Object.hasOwn(providers, data.provider)) {
      if (!Object.hasOwn(speechModels, data.provider) || !('key' in data) || Object.keys(data).length !== 3) return invalid();
      speech.setKey(data.provider, data.key);
      return json(res, 200, view());
    }
    if (!Object.hasOwn(providers, data.provider) ||
        Object.keys(data).some(k => !['provider', 'mode', 'model', 'key', 'credentialOnly'].includes(k))) return invalid();
    const row = current(data.provider);
    if ('mode' in data) {
      if (!['file', 'live'].includes(data.mode) || !providers[row.provider][data.mode]) return invalid();
      row.mode = data.mode;
    }
    if ('model' in data) {
      if (!('mode' in data) || typeof data.model !== 'string' || !Object.hasOwn(providers[row.provider][row.mode], data.model)) return invalid();
      row[row.mode] = data.model;
    }
    if ('key' in data) row.api_key = data.key;
    if ('credentialOnly' in data) {
      if (data.credentialOnly !== true || !('key' in data) || Object.keys(data).length !== 3) return invalid();
      credential.run(row.provider, row.mode, row.file, row.live, row.api_key);
      return json(res, 200, view());
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      clear.run();
      put.run(row.provider, row.mode, row.file, row.live, row.api_key);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    json(res, 200, view());
  }
  const relay = mediaRelay();
  function attach(server, authorize) {
    server.once('close', relay.close);
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => socket.destroy());
      if (req.url !== '/api/voice/stream' || sockets.clients.size >= 4 || !authorize(req, socket)) return socket.destroy();
      sockets.handleUpgrade(req, socket, head, ws => {
        const row = current();
        voiceSession(ws, { provider: row.provider, mode: row.mode, model: row[row.mode], key: row.api_key,
          rate: row.provider === 'openai' ? 24000 : 16000 });
      });
    });
    server.once('close', () => {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
    });
  }
  async function call(res, context, messages, { model, sdp }) {
    res.setHeader('Cache-Control', 'no-store');
    const key = current('openai').api_key;
    if (!key) return json(res, 400, { code: 'CALL_KEY' });
    try {
      const config = callConfig();
      const history = messages.filter(({ role, text }) => (role === 'user' || role === 'assistant') && text)
        .map(({ role, text }) => ({ role, text }));
      if (config.model !== model) return json(res, 409, { code: 'CALL_CHANGED' });
      const controller = new AbortController();
      res.once('close', () => { if (!res.writableFinished) controller.abort(); });
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]);
      const offer = withoutCandidates(sdp);
      let result;
      if (model === liveModel) {
        result = await createLiveSession(key, config, offer, context, history, signal);
      } else {
        const instructions = context ? [i18n.call.instructions, context.system, context.project, context.session]
          .filter(Boolean).join('\n\n') : i18n.call.samplePrompt;
        const token = await callToken(key, { ...config, instructions, sample: !context });
        const response = await fetch('https://api.openai.com/v1/realtime/calls', {
          method: 'POST', signal, redirect: 'error', body: offer,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/sdp' },
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw Object.assign(new Error('CALL_FAILED'), { statusCode: response.status });
        }
        result = { history, sdp: await response.text() };
      }
      result.sdp = await relay.answer(result.sdp, controller.signal);
      if (!res.destroyed) json(res, 200, result);
    } catch (error) {
      if (res.destroyed) return;
      const code = model === liveModel && ([403, 404].includes(error.statusCode) || error.code === 'model_not_found') ? 'LIVE_ACCESS' :
        [401, 403].includes(error.statusCode) ? 'CALL_AUTH' :
        error.statusCode === 429 ? 'CALL_QUOTA' : 'CALL_FAILED';
      return json(res, 502, { code });
    }
  }
  return { settings, attach, view, call, speak: speech.speak };
}

export function voiceSession(ws, config, run = recognize) {
  const abort = new AbortController();
  let ended = false, finished = false, bytes = 0, packets = 0, input, timer;
  const live = config.mode === 'live';
  const chunks = [];
  const send = data => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); };
  function dispose() {
    finished = true;
    clearTimeout(timer);
    abort.abort();
    chunks.length = 0;
  }
  function finish(data) {
    if (finished) return;
    send(data);
    dispose();
    ws.close();
  }
  function fail(code) { finish({ type: 'error', code }); }
  function deadline(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => fail('timeout'), ms).unref();
  }
  async function processAudio(audio) {
    try {
      const text = await run(config, audio, abort.signal, text => {
        if (!finished) send({ type: 'draft', text });
      });
      if (!ended) return fail('interrupted');
      if (!text?.trim()) return fail('empty');
      finish({ type: 'done', text });
    } catch (error) {
      if (finished) return;
      if (error?.name === 'AI_NoTranscriptGeneratedError') return fail('empty');
      fail(({ 401: 'invalidKey', 403: 'invalidKey', 429: 'quota' })[error?.statusCode] ?? 'failed');
    }
  }
  ws.on('error', () => ws.terminate());
  ws.once('close', dispose);
  if (!config.key) return fail('missing');
  ws.on('message', (data, binary) => {
    if (finished) return;
    if (ended) return fail('failed');
    if (!binary) {
      if (data.toString() !== 'stop' || !bytes) return fail('empty');
      ended = true;
      deadline(45000);
      if (live) {
        try { input.close(); } catch { fail('interrupted'); }
      } else void processAudio(Buffer.concat(chunks, bytes));
      return;
    }
    bytes += data.length;
    if (!data.length || data.length % 2 || ++packets > maxSeconds * 25 || bytes > config.rate * 2 * maxSeconds) return fail('limit');
    if (!live) { chunks.push(data); return; }
    if (!input) {
      const audio = new ReadableStream({ start(controller) { input = controller; } });
      void processAudio(audio);
    }
    try { input.enqueue(data); } catch { fail('interrupted'); }
  });
  deadline((maxSeconds + 20) * 1000);
  send({ type: 'ready', maxSeconds, rate: config.rate, mode: config.mode, provider: config.provider });
}
