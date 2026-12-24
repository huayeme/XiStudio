import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture } from '../../tests/i18n/index.js';
import { setupModel } from '../../tests/model.js';

test(fixture.promptIsolation, { timeout: 30000 }, async t => {
  const { root, cwd, requests } = await setupModel(t);
  const agent = join(root, 'agent');
  const project = join(cwd, '.pi');
  await mkdir(project);
  for (const dir of [agent, project]) {
    for (const name of ['SYSTEM.md', 'APPEND_SYSTEM.md']) {
      await writeFile(join(dir, name), fixture.globalMarker);
    }
  }
  await writeFile(join(agent, 'AGENTS.md'), fixture.globalMarker);
  await writeFile(join(root, 'CLAUDE.md'), fixture.globalMarker);
  await writeFile(join(cwd, 'AGENTS.override.md'), fixture.globalMarker);
  const { createChat, openChat } = await import('./index.js');
  const chat = await createChat(cwd);
  try { await chat.send(fixture.first); } finally { await chat.close(); }
  const reopened = await openChat(cwd, chat.id);
  try { await reopened.send(fixture.first); } finally { await reopened.close(); }
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.ok(!JSON.stringify(request).includes(fixture.globalMarker));
    assert.match(request.messages[0].content, /<cwd>/);
  }
});
