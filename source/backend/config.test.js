import { DatabaseSync } from 'node:sqlite';
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { isolateAgent, project } from '../../tests/project.js';
import { fixture } from '../../tests/i18n/index.js';
import { i18n } from '../interface/i18n/index.js';
import { loadConfig } from './config.js';

before(isolateAgent);

const defaults = { host: '127.0.0.1', port: 5600, dataDir: './data', defaultWorkspace: './data/workspace' };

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
  assert.deepEqual((await readdir(root)).sort(), ['config.json', 'temp']);
  await assert.rejects(startSite(root), { message: i18n.config.missing('host') });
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
  const response = await fetch(base + '/api/me', { headers: { Origin: base } });
  assert.equal(response.status, 200);
  assert.equal((await fetch(base, { headers: { Origin: 'https://other.invalid' } })).status, 403);
});

test(fixture.databaseStartup, async t => {
  const { root, file } = await project(t);
  const { startSite } = await import('./server.js');
  const directory = join(root, 'storage', 'database');
  const path = join(directory, 'xistudio.db');
  await mkdir(directory, { recursive: true });
  await writeFile(file, JSON.stringify({ ...defaults, dataDir: './storage' }));
  await writeFile(path, '');
  const message = i18n.database.failed(path, i18n.database.damaged);
  await assert.rejects(startSite(root), { message });
  await assert.rejects(startSite(root), { message });
  assert.equal((await stat(path)).size, 0);
});

test(fixture.databaseClose, async t => {
  const { root } = await project(t);
  const { createSite } = await import('./server.js');
  const config = await loadConfig(root);
  const close = t.mock.method(DatabaseSync.prototype, 'close');
  const server = await createSite(config);
  await new Promise(resolve => server.listen(0, config.host, resolve));
  await new Promise(resolve => server.close(resolve));
  assert.equal(close.mock.callCount(), 1);
  assert.equal(close.mock.calls[0].this.isOpen, false);
});
