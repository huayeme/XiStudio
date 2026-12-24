import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const page = await readFile(new URL('./index.html', import.meta.url));
const formats = new Set(['flac', 'mp3', 'mp4', 'mpeg', 'mpga', 'm4a', 'ogg', 'wav', 'webm']);
const errors = {
  400: '音频格式或请求参数不受支持', 401: 'API 密钥无效', 403: '没有访问权限',
  404: '当前项目无法访问该模型', 429: '请检查 API 额度或请求频率',
};

export function createLab(key, send = fetch) {
  return createServer(async (req, res) => {
    const host = `127.0.0.1:${req.socket.localPort}`;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'");
    const reply = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (req.headers.host !== host || req.headers['sec-fetch-site'] === 'cross-site') return reply(403, {});
    if (req.method === 'GET' && req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
    if (req.method !== 'POST' || req.url !== '/transcribe') return reply(404, {});
    if (req.headers.origin !== `http://${host}`) return reply(403, {});
    if (!key) return reply(503, { error: '请设置 OPENAI_API_KEY 后重新启动' });
    const ext = req.headers['x-audio-format'];
    if (!formats.has(ext)) return reply(415, { error: '不支持该文件格式' });
    const cancel = new AbortController();
    res.on('close', () => cancel.abort());
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 25000000) {
          req.resume();
          return reply(413, { error: '文件超过 25 MB' });
        }
        chunks.push(chunk);
      }
      if (!size) return reply(400, { error: '录音为空' });
      const body = new FormData();
      body.set('model', 'gpt-transcribe');
      body.set('file', new Blob(chunks, { type: `audio/${ext}` }), `speech.${ext}`);
      const response = await send('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST', headers: { Authorization: `Bearer ${key}` }, body,
        signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(90000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return reply(response.status, { error: errors[response.status] ?? `OpenAI 请求失败（${response.status}）` });
      }
      const { text } = await response.json();
      if (typeof text !== 'string') return reply(502, { error: '未收到转写结果' });
      reply(200, { text });
    } catch (e) {
      if (!res.destroyed) reply(502, { error: e.name === 'TimeoutError' ? '转写超时' : '请求失败，请检查网络' });
    }
  });
}

if (import.meta.main) {
  createLab(process.env.OPENAI_API_KEY?.trim()).listen(5610, '127.0.0.1', () => console.log('http://127.0.0.1:5610'));
}
