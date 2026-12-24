import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, readdir, symlink, mkdir } from 'node:fs/promises';
import { signedIn } from '../../tests/access.js';
import { setupModel } from '../../tests/model.js';
import { project } from '../../tests/project.js';
import { fixture } from '../../tests/i18n/index.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const binary = { 'Content-Type': 'application/octet-stream' };

let model;
before(async t => { model = await setupModel(t); });

test(fixture.uploads, { timeout: 30000 }, async t => {
  const { root, cwd, requests } = model;
  const request = await signedIn(t, { dataDir: root, defaultWorkspace: cwd });
  async function upload(name, bytes, id) {
    const params = new URLSearchParams({ name });
    if (id) params.set('id', id);
    const response = await request('/api/upload?' + params, bytes, binary);
    assert.equal(response.status, 201);
    return response.json();
  }
  const image = await upload('图.png', png);
  const id = image.chat;
  const file = Buffer.alloc(2 * 1024 * 1024, 123);
  const docs = await Promise.all([1, 2, 3].map(() => upload('file.pdf', file, id)));
  assert.deepEqual(docs.map(d => d.name).sort(), ['file (1).pdf', 'file (2).pdf', 'file.pdf']);
  const [key] = await readdir(join(root, 'uploads'));
  const dir = join(root, 'uploads', key, id);
  assert.deepEqual(await readFile(join(dir, image.name)), png);
  assert.deepEqual(await readFile(join(dir, docs[0].name)), file);
  const send = async (chat, attachments, text = '', model = 'local') => {
    const response = await request('/api/send', { id: chat, attachments, text, model: { provider: 'fixture', id: model } });
    const events = (await response.text()).trim().split('\n').map(JSON.parse);
    assert.equal(events[0].id, id, JSON.stringify(events));
    return events.at(-1);
  };
  const tokens = [image.token, docs[0].token];
  const first = await send(null, tokens, '', 'alt/model');
  assert.equal(first.status, 'done', JSON.stringify(first));
  assert.equal(first.messages[0].text, '');
  assert.deepEqual(first.messages[0].attachments.map(f => f.token), tokens);
  assert.ok(!JSON.stringify(first).includes(root));
  const content = requests.at(-1).messages.at(-1).content;
  assert.ok(content[0].text.includes(join(dir, docs[0].name)));
  assert.equal(content[1].image_url.url, 'data:image/png;base64,' + png.toString('base64'));
  const preview = await request('/api/preview?token=' + image.token);
  assert.equal(preview.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), png);
  assert.equal((await request('/api/preview?token=' + docs[0].token)).status, 404);
  assert.equal((await (await request('/api/chats')).json()).chats[0].title, image.name);
  const fallback = await send(id, tokens, fixture.first);
  assert.equal(fallback.status, 'done');
  assert.ok(!JSON.stringify(requests.at(-1)).includes('image_url'));
  assert.ok(requests.at(-1).messages.at(-1).content[0].text.includes(join(dir, image.name)));
  const other = await upload('图.png', png);
  assert.notEqual(other.chat, id);
  assert.equal((await request('/api/send', { id, text: '', attachments: [other.token] })).status, 400);
  assert.equal((await request('/api/send', { id: null, text: '', attachments: tokens })).status, 400);
  const failed = await send(id, tokens, 'simulate-failure');
  assert.equal(failed.code, 'SEND_FAILED');
  assert.equal((await send(id, tokens, fixture.second)).status, 'done');
  assert.equal((await readdir(dir)).length, 4);
  const { openChat } = await import('../adapter/index.js');
  await (await openChat(cwd, id)).close();
  const history = await (await request('/api/chat?id=' + id)).json();
  assert.deepEqual(history.messages[0], first.messages[0]);
});

test(fixture.uploadSafety, async t => {
  const { root } = await project(t);
  const request = await signedIn(t, { dataDir: root, defaultWorkspace: root });
  for (const name of ['', '..', '../a', '/b', 'a\\b', 'a\nb']) {
    assert.equal((await request('/api/upload?name=' + encodeURIComponent(name), png, binary)).status, 400);
  }
  assert.equal((await request('/api/upload?name=x&id=other', png, binary)).status, 404);
  assert.equal((await request('/api/upload?name=x', png, { ...binary, 'X-CSRF-Token': '' })).status, 403);
  const target = join(root, 'outside');
  await mkdir(target);
  await symlink(target, join(root, 'uploads'), 'junction');
  assert.equal((await request('/api/upload?name=x', png, binary)).status, 500);
  assert.deepEqual(await readdir(target), []);
});
