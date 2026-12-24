import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fixture } from '../../tests/i18n/index.js';
import { isolateAgent, project } from '../../tests/project.js';
import { i18n } from '../interface/i18n/index.js';
import { startSite } from './server.js';

before(isolateAgent);

async function configure(file) {
  const host = '127.0.0.1';
  const reservation = createServer();
  reservation.listen(0, host);
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  await writeFile(file, JSON.stringify({ host, port, dataDir: './data', defaultWorkspace: './data/workspace' }));
  return port;
}

function stop(site) {
  return new Promise(resolve => site.close(resolve));
}

test(fixture.instanceRace, async t => {
  const { root, file } = await project(t);
  await configure(file);
  const results = await Promise.allSettled([startSite(root), startSite(root)]);
  for (const result of results) if (result.status === 'fulfilled') await stop(result.value);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.message, i18n.server.alreadyRunning(root));
  await stop(await startSite(root));
});

test(fixture.instanceIsolation, async t => {
  const a = await project(t), b = await project(t);
  await configure(a.file);
  const first = await startSite(a.root);
  try {
    await configure(b.file);
    await stop(await startSite(b.root));
  } finally { await stop(first); }
});

test(fixture.instanceCrash, { timeout: 30000 }, async t => {
  const { root, file } = await project(t);
  const port = await configure(file);
  const child = fork(new URL('../../tests/instance.js', import.meta.url), [root]);
  const exit = once(child, 'exit');
  try {
    const [listening] = await Promise.race([once(child, 'message'), exit]);
    assert.equal(listening, port);
    assert.notEqual(await configure(file), port);
    await assert.rejects(startSite(root), { message: i18n.server.alreadyRunning(root) });
  } finally {
    child.kill('SIGKILL');
    await exit;
  }
  await stop(await startSite(root));
});

test(fixture.instanceError, async t => {
  const { root } = await project(t);
  await writeFile(join(root, 'temp'), '');
  await assert.rejects(startSite(root), /instance\.lock/);
});
