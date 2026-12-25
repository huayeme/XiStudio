import { azureRegions } from '../adapter/cloud-speech.js';
import { speechModels, speechVoices, synthesize } from '../adapter/voice.js';
import { body, json } from './http.js';

const defaults = {
  openai: 'nova', elevenlabs: '21m00Tcm4TlvDq8ikWAM', minimax: 'Chinese (Mandarin)_Warm_Bestie',
  aliyun: 'longanhuan_v3', google: 'Kore', azure: 'zh-CN-XiaoxiaoNeural',
};

function prepare(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS speech_settings (
      id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL, provider TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS speech_provider (
      provider TEXT PRIMARY KEY, model TEXT NOT NULL, voice TEXT NOT NULL, api_key TEXT, region TEXT NOT NULL DEFAULT '', workspace TEXT NOT NULL DEFAULT ''
    ) STRICT`);
    if (db.prepare("SELECT 1 FROM pragma_table_info('speech_settings') WHERE name='openai_voice'").get()) {
      db.exec(`INSERT INTO speech_provider(provider,model,voice) SELECT 'openai','gpt-4o-mini-tts',openai_voice FROM speech_settings;
        INSERT INTO speech_provider(provider,model,voice) SELECT 'elevenlabs',elevenlabs_model,elevenlabs_voice FROM speech_settings;
        ALTER TABLE speech_settings DROP COLUMN openai_voice;
        ALTER TABLE speech_settings DROP COLUMN elevenlabs_voice;
        ALTER TABLE speech_settings DROP COLUMN elevenlabs_model`);
    }
    db.exec("INSERT OR IGNORE INTO speech_settings VALUES(1,'native','openai')");
    const add = db.prepare('INSERT OR IGNORE INTO speech_provider(provider,model,voice,region) VALUES(?,?,?,?)');
    for (const [provider, [model]] of Object.entries(speechModels)) add.run(provider, model, defaults[provider], provider === 'azure' ? 'eastasia' : '');
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function createSpeech(db, sharedKey) {
  prepare(db);
  const read = db.prepare(`SELECT mode, provider, model, voice, region, workspace FROM speech_settings JOIN speech_provider USING(provider) WHERE id=1`);
  const key = db.prepare('SELECT api_key FROM speech_provider WHERE provider=?');
  const setKey = db.prepare('UPDATE speech_provider SET api_key=? WHERE provider=?');
  const select = db.prepare('UPDATE speech_settings SET mode=?,provider=? WHERE id=1');
  const write = db.prepare('UPDATE speech_provider SET model=?,voice=? WHERE provider=?');
  const regionUpdate = db.prepare("UPDATE speech_provider SET region=? WHERE provider='azure'");
  const workspaceUpdate = db.prepare("UPDATE speech_provider SET workspace=? WHERE provider='aliyun'");
  const keyFor = provider => sharedKey(provider) ?? key.get(provider).api_key;
  function view() {
    const row = read.get();
    if (row.provider !== 'aliyun') delete row.workspace;
    if (row.provider === 'azure') row.regions = azureRegions;
    else delete row.region;
    return { ...row, models: speechModels, voices: speechVoices, configured: !!keyFor(row.provider) };
  }
  function update(patch) {
    if (typeof patch !== 'object' || Object.keys(patch).length !== 1) return false;
    const row = read.get();
    const { provider } = row;
    const { mode, voice, model, region, workspace } = patch;
    if (['native', 'agent'].includes(mode)) select.run(mode, provider);
    else if (typeof patch.provider === 'string' && Object.hasOwn(speechModels, patch.provider)) select.run(row.mode, patch.provider);
    else if (provider === 'azure' && azureRegions.includes(region)) regionUpdate.run(region);
    else if (provider === 'aliyun' && typeof workspace === 'string' && (!workspace || /^[a-z0-9][a-z0-9-]{0,62}$/.test(workspace))) workspaceUpdate.run(workspace);
    else if (speechModels[provider].includes(model)) write.run(model, row.voice, provider);
    else if (typeof voice === 'string' && voice.trim() && voice.length <= 128) {
      if (provider === 'azure' && !/^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9-]+$/.test(voice)) return false;
      if (provider === 'openai' && !speechVoices.includes(voice)) return false;
      if (!(provider === 'minimax' ? /^[a-zA-Z0-9_ ().-]+$/ : /^[a-zA-Z0-9_-]+$/).test(voice)) return false;
      write.run(row.model, voice, provider);
    } else return false;
    return true;
  }
  async function speak(req, res) {
    const data = await body(req, 32768);
    const config = view();
    if (typeof data?.text !== 'string' || !data.text.trim() || data.text.length > 4096) return json(res, 400, { code: 'INVALID_INPUT' });
    if (config.mode !== 'agent' || ['provider', 'model', 'voice', 'region', 'workspace'].some(k => data[k] !== config[k])) {
      return json(res, 409, { code: 'SPEECH_CHANGED' });
    }
    if (!config.configured) return json(res, 400, { code: 'SPEECH_KEY' });
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const audio = await synthesize(config, keyFor(config.provider), data.text,
        AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]));
      if (res.destroyed) return;
      res.writeHead(200, { 'Content-Type': config.provider === 'google' ? 'audio/wav' : 'audio/mpeg', 'Cache-Control': 'no-store' });
      res.end(audio);
    } catch (error) {
      if (res.destroyed) return;
      const code = [401, 403].includes(error.statusCode) ? 'CALL_AUTH' : error.statusCode === 429 ? 'CALL_QUOTA' : 'SPEECH_FAILED';
      json(res, 502, { code });
    }
  }
  return { view, update, speak, setKey: (provider, value) => setKey.run(value, provider) };
}
