import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';

function fail(statusCode = 502) {
  throw Object.assign(new Error('SPEECH_FAILED'), { statusCode });
}

async function post(url, headers, body, signal) {
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  if (!response.ok) {
    await response.body?.cancel();
    fail(response.status);
  }
  return response;
}

export async function minimaxSpeech(model, voice, key, text, signal) {
  const response = await post('https://api.minimax.cn/v1/t2a_v2', { Authorization: `Bearer ${key}` }, {
    model, text, stream: false, output_format: 'hex', voice_setting: { voice_id: voice },
    audio_setting: { format: 'mp3', sample_rate: 32000, bitrate: 128000, channel: 1 },
  }, signal);
  const { base_resp, data } = await response.json();
  const code = base_resp?.status_code;
  if (code !== 0) fail(({ 1004: 401, 1002: 429, 1008: 429 })[code]);
  const audio = data?.audio;
  if (typeof audio !== 'string' || audio.length % 2 || !/^[a-fA-F0-9]+$/.test(audio)) fail();
  return Buffer.from(audio, 'hex');
}

export const azureRegions = [
  'eastasia', 'southeastasia', 'japaneast', 'japanwest', 'koreacentral', 'australiaeast', 'centralindia',
  'brazilsouth', 'canadacentral', 'canadaeast', 'centralus', 'eastus', 'eastus2', 'francecentral',
  'germanywestcentral', 'italynorth', 'northcentralus', 'northeurope', 'norwayeast', 'qatarcentral',
  'southafricanorth', 'southcentralus', 'swedencentral', 'switzerlandnorth', 'switzerlandwest',
  'uaenorth', 'uksouth', 'ukwest', 'westcentralus', 'westeurope', 'westus', 'westus2', 'westus3',
];

export async function azureSpeech(region, voice, key, text, signal) {
  if (!azureRegions.includes(region) || !/^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9-]+$/.test(voice)) fail();
  const xml = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${voice.split('-').slice(0, 2).join('-')}"><voice name="${voice}">${xml}</voice></speak>`;
  const response = await post(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    'Content-Type': 'application/ssml+xml', 'Ocp-Apim-Subscription-Key': key,
    'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3', 'User-Agent': 'XiStudio',
  }, ssml, signal);
  const audio = Buffer.from(await response.arrayBuffer());
  if (!audio.length || !response.headers.get('content-type')?.startsWith('audio/')) fail();
  return audio;
}

export function aliyunSpeech({ model, voice, workspace }, key, text, signal, Socket = WebSocket) {
  signal.throwIfAborted();
  if (workspace && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(workspace)) fail();
  const host = workspace ? `${workspace}.cn-beijing.maas.aliyuncs.com` : 'dashscope.aliyuncs.com';
  return new Promise((resolve, reject) => {
    const ws = new Socket(`wss://${host}/api-ws/v1/inference`, {
      headers: { Authorization: `Bearer ${key}` }, handshakeTimeout: 12000, perMessageDeflate: false,
    });
    const task_id = randomUUID();
    const frames = [];
    let done = false;
    function send(action, payload) {
      ws.send(JSON.stringify({ header: { action, task_id, streaming: 'duplex' }, payload }));
    }
    function finish(error) {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      if (error) { ws.terminate(); reject(error); }
      else { ws.close(); resolve(Buffer.concat(frames)); }
    }
    const abort = () => finish(signal.reason);
    const failed = statusCode => finish(Object.assign(new Error('SPEECH_FAILED'), { statusCode }));
    signal.addEventListener('abort', abort, { once: true });
    ws.on('error', () => failed(502));
    ws.on('close', () => failed(502));
    ws.on('unexpected-response', (_, response) => { response.destroy(); failed(response.statusCode); });
    ws.on('open', () => send('run-task', {
      task_group: 'audio', task: 'tts', function: 'SpeechSynthesizer', model, input: {},
      parameters: { text_type: 'PlainText', voice, format: 'mp3', sample_rate: 22050, enable_ssml: false },
    }));
    ws.on('message', (bytes, binary) => {
      if (done) return;
      if (binary) { if (bytes.length) frames.push(bytes); return; }
      try {
        const { header } = JSON.parse(bytes);
        if (header.task_id && header.task_id !== task_id) return failed(502);
        if (header.event === 'task-started') {
          send('continue-task', { input: { text } });
          send('finish-task', { input: {} });
        } else if (header.event === 'task-finished') {
          if (frames.length) finish(); else failed(502);
        } else if (header.event === 'task-failed' || header.event === 'error') {
          failed(/Throttl|Quota|RateLimit/i.test(header.error_code) ? 429 : 502);
        }
      } catch { failed(502); }
    });
  });
}
