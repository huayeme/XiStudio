import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, symlink, readdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { browser, launch } from '../../tests/access.js';
import { isolateAgent, project } from '../../tests/project.js';
import { fixture } from '../../tests/i18n/index.js';
import { i18n } from '../interface/i18n/index.js';
import { openDatabase } from './database.js';

before(isolateAgent);

async function setup(t, existing) {
  const { root } = await project(t);
  if (existing) await writeFile(join(root, 'settings.json'), JSON.stringify(existing));
  const config = { defaultWorkspace: root, dataDir: root };
  const { base, code, close } = await launch(t, config);
  const client = browser(base);
  const password = randomUUID();
  await client.state();
  for (const path of ['/api/settings', '/api/avatar']) {
    assert.equal((await client.request(path)).status, 401);
    assert.equal((await client.request(path, {})).status, 401);
  }
  assert.equal((await client.request('/api/setup', { code, password })).status, 201);
  await client.state();
  for (const path of ['/api/settings', '/api/avatar']) {
    assert.equal((await client.request(path, {}, { 'X-CSRF-Token': '' })).status, 403);
  }
  async function restart() {
    await close();
    const next = await launch(t, config);
    const other = browser(next.base);
    await other.state();
    assert.equal((await other.request('/api/login', { password })).status, 200);
    await other.state();
    return other.request;
  }
  return { root, request: client.request, restart };
}

test(fixture.preferences, async t => {
  const { root, request, restart } = await setup(t);
  const path = join(root, 'settings.json');
  const initial = { profile: { displayName: i18n.chat.user },
    appearance: { theme: 'system', greeting: true, thinking: true, tools: 'collapsed' } };
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.deepEqual(await (await request('/api/settings')).json(), { ...initial, avatar: null });
  const expected = { profile: { displayName: fixture.greeting },
    appearance: { theme: 'dark', greeting: false, thinking: false, tools: 'expanded' } };
  await Promise.all(Object.entries(expected).flatMap(([section, props]) => Object.entries(props).map(async ([key, value]) => {
    const response = await request('/api/settings', { [section]: { [key]: value } });
    assert.equal(response.status, 200);
  })));
  for (const patch of [{}, {host: 'localhost'}, {profile: {displayName: ' '}}, {profile: {avatar: true}},
    {appearance: {theme: 'blue'}}, {appearance: {thinking: 1}}, {appearance: {tools: false}}, {appearance: {greeting: null}}]) {
    assert.equal((await request('/api/settings', patch)).status, 400);
  }
  assert.deepEqual(await (await request('/api/settings')).json(), { ...expected, avatar: null });
  const next = await restart();
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.deepEqual(await (await next('/api/settings')).json(), { ...expected, avatar: null });
});

test(fixture.avatars, async t => {
  const { root, request, restart } = await setup(t);
  const dir = join(root, 'profile');
  const path = join(dir, 'avatar.webp');
  const initial = await (await request('/api/settings')).json();
  let version = null;
  for (const avatar of ['UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoEAAQAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=',
    'UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoEAAQAAUAmJaACdLoB+AADsAD+82mX/mwIGaH0wf+mkeNI8aR8poAA']) {
    const result = await (await request('/api/avatar', { avatar })).json();
    assert.notEqual(version, result.avatar);
    if (version) {
      const obsolete = await request('/api/avatar?v=' + version);
      assert.equal(obsolete.status, 404);
      assert.equal(obsolete.headers.get('cache-control'), 'no-store');
    }
    version = result.avatar;
    const cached = await request('/api/avatar?v=' + version);
    assert.equal(cached.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal(cached.headers.get('vary'), 'Cookie');
    assert.equal(Buffer.from(await cached.arrayBuffer()).toString('base64'), avatar);
    assert.equal((await request('/api/avatar', { avatar: avatar.slice(0, 40) })).status, 400);
    assert.deepEqual(await readdir(dir), ['avatar.webp']);
    assert.equal((await readFile(path)).toString('base64'), avatar);
  }
  const next = await restart();
  assert.equal((await (await next('/api/settings')).json()).avatar, version);
  const image = await next('/api/avatar');
  assert.equal(image.headers.get('cache-control'), 'no-store');
  assert.equal(image.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), await readFile(path));
  assert.equal((await next('/api/avatar', { avatar: null })).status, 200);
  assert.deepEqual(await readdir(dir), []);
  assert.equal((await next('/api/avatar')).status, 404);
  assert.equal((await next('/api/avatar?v=' + version)).status, 404);
  assert.equal((await (await next('/api/settings')).json()).avatar, null);
  assert.deepEqual(await (await next('/api/settings')).json(), initial);
});

test(fixture.importPreferences, async t => {
  const settings = { profile: { displayName: fixture.greeting },
    appearance: { theme: 'light', greeting: false, thinking: true, tools: 'expanded' } };
  const { root, request, restart } = await setup(t, settings);
  const path = join(root, 'settings.json');
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.deepEqual(await (await request('/api/settings')).json(), { ...settings, avatar: null });
  const database = await openDatabase(root);
  try {
    const row = database.prepare('SELECT * FROM system_settings').get();
    assert.deepEqual({ ...row }, { id: 1, display_name: fixture.greeting, theme: 'light', greeting: 0, thinking: 1, tools: 'expanded' });
  } finally { database.close(); }
  await writeFile(path, '{}');
  const next = await restart();
  assert.deepEqual(await (await next('/api/settings')).json(), { ...settings, avatar: null });
  assert.equal(await readFile(path, 'utf8'), '{}');
});

test(fixture.invalidPreferences, async t => {
  const { root } = await project(t);
  const path = join(root, 'settings.json');
  for (const content of ['{', '{}', 'null']) {
    await writeFile(path, content);
    await assert.rejects(launch(t, { defaultWorkspace: root, dataDir: root }), { message: i18n.settings.invalidFile(path) });
    assert.equal(await readFile(path, 'utf8'), content);
  }
  const dir = join(root, 'profile');
  await rm(dir, { recursive: true });
  await symlink(root, dir, 'junction');
  await assert.rejects(launch(t, { defaultWorkspace: root, dataDir: root }), { message: i18n.settings.invalidFile(dir) });
});
