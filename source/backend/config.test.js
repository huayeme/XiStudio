import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture } from '../../tests/i18n/index.js';
import { i18n } from '../interface/i18n/index.js';
import { loadConfig } from './config.js';

const defaults = { host: '127.0.0.1', port: 5600, dataDir: './data', defaultWorkspace: './data/workspace' };

async function project(t) {
  const temp = fileURLToPath(new URL('../../temp/', import.meta.url));
  await mkdir(temp, { recursive: true });
  const root = await mkdtemp(join(temp, 'config-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, file: join(root, 'config.json') };
}

test(fixture.configDefaults, async t => {
  const { root, file } = await project(t);
  const config = await loadConfig(root);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), defaults);
  assert.deepEqual(config, { ...defaults, dataDir: join(root, 'data'), defaultWorkspace: join(root, 'data/workspace') });
  assert.ok((await stat(config.defaultWorkspace)).isDirectory());
  const before = await stat(file);
  assert.deepEqual(await loadConfig(root), config);
  assert.equal((await stat(file)).mtimeMs, before.mtimeMs);
});

test(fixture.configInvalid, async t => {
  const { root, file } = await project(t);
  const invalid = ['', '{', 'null', '[]', 'false', '42', '{"port":80,"port":81}',
    JSON.stringify(defaults).replace('{', '{"p\\u006frt":80,'), Buffer.from([0xff])];
  for (const name of Object.keys(defaults)) {
    const partial = { ...defaults };
    delete partial[name];
    invalid.push(JSON.stringify(partial));
  }
  for (const [key, entries] of Object.entries({
    host: [null, false, 0, 'localhost', '10.0.0.256', '::1%a', ''],
    port: [null, '5600', false, 0, -1, 1.2, 65536],
    dataDir: [42, [], '', '  ', 'a\0b'],
    defaultWorkspace: [null, {}, '', '\n', '\ud800'],
    extra: [true],
  })) {
    for (const value of entries) invalid.push(JSON.stringify({ ...defaults, [key]: value }));
  }
  for (const bytes of invalid) {
    await writeFile(file, bytes);
    await assert.rejects(loadConfig(root), /config\.json/);
    assert.deepEqual(await readFile(file), Buffer.from(bytes));
    assert.deepEqual(await readdir(root), ['config.json']);
  }
});

test(fixture.configPaths, async t => {
  const { root, file } = await project(t);
  const workspace = join(root, 'custom');
  const config = { ...defaults, host: '::1', port: 65535, dataDir: 'nested/../store', defaultWorkspace: workspace };
  await writeFile(file, JSON.stringify(config));
  await assert.rejects(loadConfig(root), /ENOENT/);
  assert.deepEqual(await readdir(root), ['config.json']);
  await writeFile(workspace, '');
  await assert.rejects(loadConfig(root), /ENOTDIR/);
  await rm(workspace);
  await mkdir(workspace);
  const loaded = await loadConfig(root);
  assert.deepEqual(loaded, { ...config, dataDir: join(root, 'store') });
  assert.ok((await stat(loaded.dataDir)).isDirectory());
  await writeFile(file, JSON.stringify({ ...config, dataDir: file }));
  await assert.rejects(loadConfig(root), /EEXIST|ENOTDIR/);
});

test(fixture.configAbort, async t => {
  const { root, file } = await project(t);
  const { startSite } = await import('./server.js');
  await writeFile(file, '{}');
  await assert.rejects(startSite(root), { message: i18n.config.missing('host') });
  assert.deepEqual(await readdir(root), ['config.json']);
});

test(fixture.configServer, async t => {
  const { root, file } = await project(t);
  const { startSite } = await import('./server.js');
  const reservation = createServer();
  await new Promise((resolve, reject) => reservation.once('error', reject).listen(0, defaults.host, resolve));
  const { port } = reservation.address();
  const workspace = join(root, 'work');
  await mkdir(workspace);
  await writeFile(file, JSON.stringify({ ...defaults, port, defaultWorkspace: './work' }));
  try {
    await assert.rejects(startSite(root), { message: i18n.server.occupied(`${defaults.host}:${port}`) });
  } finally { await new Promise(resolve => reservation.close(resolve)); }
  process.env.PORT = '0';
  process.env.XISTUDIO_ORIGIN = 'https://other.invalid';
  process.env.XISTUDIO_WORKSPACE = join(root, 'missing');
  const site = await startSite(root);
  t.after(() => site.close());
  assert.equal(site.address().address, defaults.host);
  assert.equal(site.address().port, port);
  const base = `http://${defaults.host}:${port}`;
  const response = await fetch(base, { headers: { Origin: base } });
  assert.equal(response.status, 200);
  assert.equal((await fetch(base, { headers: { Origin: 'https://other.invalid' } })).status, 403);
});
