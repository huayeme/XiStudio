import { createHash } from 'node:crypto';

export function catalogCache(load) {
  let current;
  function invalidate() { current = undefined; }
  function read() {
    if (current && performance.now() < current.expires) return current.pending;
    const entry = { expires: Infinity };
    entry.pending = Promise.resolve().then(load).then(data => {
      const body = Buffer.from(JSON.stringify(data));
      const etag = '"' + createHash('sha256').update(body).digest('hex') + '"';
      entry.expires = performance.now() + 30000;
      return { body, etag };
    }).catch(error => {
      if (entry === current) invalidate();
      throw error;
    });
    current = entry;
    return entry.pending;
  }
  async function send(req, res) {
    const { body, etag } = await read();
    if (req.method === 'GET') {
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('Vary', 'Cookie');
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304);
        return res.end();
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(body);
  }
  return { invalidate, send };
}
