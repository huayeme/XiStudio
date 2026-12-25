import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { json } from './http.js';

const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };
const publicModules = new Set([
  '/frontend/main.js', '/frontend/access.js', '/frontend/session.js',
  '/interface/components/index.js', '/interface/icons/index.js',
  '/interface/i18n/index.js', '/interface/i18n/zh-CN.js',
]);

export async function loadAssets() {
  const files = new Map();
  async function collect(path) {
    const url = new URL('..' + path, import.meta.url);
    const entries = await readdir(url, { withFileTypes: true });
    await Promise.all(entries.map(async entry => {
      if (entry.isDirectory() && /^[\w-]+$/.test(entry.name)) return collect(path + entry.name + '/');
      if (!entry.isFile() || !/^[\w-]+\.(js|css|woff2)$/.test(entry.name)) return;
      files.set(path + entry.name, await readFile(new URL(entry.name, url)));
    }));
  }
  await Promise.all([collect('/interface/'), collect('/frontend/')]);
  files.set('/frontend/marked.js', await readFile(new URL(import.meta.resolve('marked'))));
  const hash = createHash('sha256');
  for (const path of [...files.keys()].sort()) {
    const bytes = files.get(path);
    hash.update(`${path}:${bytes.length}:`).update(bytes);
  }
  const prefix = '/assets/' + hash.digest('hex').slice(0, 24);
  const html = (await readFile(new URL('../interface/index.html', import.meta.url), 'utf8'))
    .replaceAll('href="./', `href="${prefix}/interface/`)
    .replaceAll('src="../frontend/', `src="${prefix}/frontend/`);
  const versioned = path => path.startsWith(prefix + '/');
  const resolve = path => versioned(path) ? path.slice(prefix.length) : path;
  function isPublic(path) {
    const file = resolve(path);
    return path === '/interface/login' || publicModules.has(file) || /^\/interface\/(?:styles|components|icons|fonts)\/[\w-]+\.(css|woff2)$/.test(file);
  }
  function serve(path, res) {
    if (path === '/' || path === '/interface') {
      res.writeHead(302, { Location: './interface/' });
      return res.end();
    }
    if (['/interface/', '/interface/index.html', '/interface/login'].includes(path)) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'private, no-cache' });
      return res.end(html);
    }
    const file = files.get(resolve(path));
    if (!file) return json(res, 404, { code: 'NOT_FOUND' });
    if (versioned(path)) res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)] });
    res.end(file);
  }
  return { isPublic, serve };
}
