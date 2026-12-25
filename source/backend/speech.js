import { speechModels, speechVoices, synthesize } from '../adapter/voice.js';
import { body, json } from './http.js';

export function createSpeech(db, keyFor) {
  db.exec(`CREATE TABLE IF NOT EXISTS speech_settings (
    id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL, provider TEXT NOT NULL,
    openai_voice TEXT NOT NULL, elevenlabs_voice TEXT NOT NULL, elevenlabs_model TEXT NOT NULL
  ) STRICT`);
  db.prepare('INSERT OR IGNORE INTO speech_settings VALUES(1,?,?,?,?,?)')
    .run('native', 'openai', 'nova', '21m00Tcm4TlvDq8ikWAM', speechModels.elevenlabs[0]);
  const read = db.prepare('SELECT * FROM speech_settings WHERE id=1');
  const write = db.prepare(`UPDATE speech_settings SET mode=?,provider=?,openai_voice=?,elevenlabs_voice=?,elevenlabs_model=? WHERE id=1`);
  function view() {
    const row = read.get();
    const { provider, mode } = row;
    return { mode, provider, model: row[`${provider}_model`] ?? speechModels[provider][0], voice: row[`${provider}_voice`],
      models: speechModels, voices: speechVoices, configured: !!keyFor(provider) };
  }
  function update(patch) {
    if (typeof patch !== 'object' || Object.keys(patch).length !== 1) return false;
    const row = read.get();
    const { provider } = row;
    const { mode, voice, model } = patch;
    if (['native', 'agent'].includes(mode)) row.mode = mode;
    else if (typeof patch.provider === 'string' && Object.hasOwn(speechModels, patch.provider)) row.provider = patch.provider;
    else if (typeof voice === 'string' && (provider === 'openai' ? speechVoices.includes(voice) : /^[a-zA-Z0-9_-]{1,128}$/.test(voice))) row[`${provider}_voice`] = voice;
    else if (provider === 'elevenlabs' && speechModels.elevenlabs.includes(model)) row.elevenlabs_model = model;
    else return false;
    write.run(row.mode, row.provider, row.openai_voice, row.elevenlabs_voice, row.elevenlabs_model);
    return true;
  }
  async function speak(req, res) {
    const data = await body(req, 32768);
    const config = view();
    if (typeof data?.text !== 'string' || !data.text.trim() || data.text.length > 4096) return json(res, 400, { code: 'INVALID_INPUT' });
    if (config.mode !== 'agent' || ['provider', 'model', 'voice'].some(k => data[k] !== config[k])) {
      return json(res, 409, { code: 'SPEECH_CHANGED' });
    }
    if (!config.configured) return json(res, 400, { code: 'SPEECH_KEY' });
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const audio = await synthesize(config, keyFor(config.provider), data.text,
        AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]));
      if (res.destroyed) return;
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' });
      res.end(audio);
    } catch (error) {
      if (res.destroyed) return;
      const code = [401, 403].includes(error.statusCode) ? 'CALL_AUTH' : error.statusCode === 429 ? 'CALL_QUOTA' : 'SPEECH_FAILED';
      json(res, 502, { code });
    }
  }
  return { view, update, speak };
}
