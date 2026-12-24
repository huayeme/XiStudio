import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { browser, launch } from '../../tests/access.js';
import { fixture } from '../../tests/i18n/index.js';
import { isolateAgent, project } from '../../tests/project.js';
import { openDatabase } from './database.js';

before(isolateAgent);

const password = randomBytes(24).toString('base64url');

async function deployment(t) {
  const { root } = await project(t);
  return { defaultWorkspace: root, dataDir: root };
}

test(fixture.access, { timeout: 30000 }, async t => {
  const config = await deployment(t);
  const { base, code, close } = await launch(t, config);
  const client = browser(base);
  assert.ok(code);
  const guest = await client.state();
  assert.equal(guest.authenticated, false);
  assert.equal(guest.setupRequired, true);
  assert.ok(!JSON.stringify(guest).includes(code));
  const old = client.cookie;
  for (const path of ['/', '/interface', '/interface/', '/interface/index.html']) {
    const response = await client.request(path);
    assert.equal(response.status, 200);
    assert.equal(response.url, base + '/interface/login');
  }
  for (const path of ['/frontend/access.js', '/frontend/session.js', '/frontend/main.js', '/interface/components/index.js']) {
    assert.equal((await client.request(path)).status, 200);
  }
  for (const path of ['/frontend/app.js', '/frontend/chat.js', '/frontend/features/settings.js', '/api/chats', '/api/chat', '/api/models']) {
    assert.equal((await client.request(path)).status, 401);
  }
  for (const path of ['send', 'stop', 'provider-login', 'provider-answer', 'provider-key', 'provider-logout', 'default-model']) {
    assert.equal((await client.request('/api/' + path, {})).status, 401);
  }
  const data = { code, password };
  assert.equal((await client.request('/api/setup', data, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await client.request('/api/setup', data, { Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await client.request('/api/setup', { code, password: '12345678' })).status, 400);
  assert.equal((await client.request('/api/setup', { code, password: 'a'.repeat(9000) })).status, 400);
  assert.equal((await client.request('/api/login', { password })).status, 409);
  const success = await client.request('/api/setup', data);
  assert.equal(success.status, 201);
  assert.match(success.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Max-Age=/);
  assert.notEqual(old, client.cookie);
  assert.equal((await browser(base, old).request('/api/chats')).status, 401);
  assert.equal((await client.request('/api/stop', {})).status, 403);
  const active = await client.state();
  assert.equal(active.setupRequired, false);
  assert.equal(active.authenticated, true);
  assert.ok(active.expiresInMs > 0 && active.expiresInMs <= 7 * 86400000);
  assert.notEqual(active.csrfToken, guest.csrfToken);
  assert.equal((await client.request('/frontend/app.js')).status, 200);
  assert.equal((await client.request('/api/setup', data)).status, 409);
  assert.equal((await client.request('/api/register', data)).status, 404);
  assert.equal((await client.request('/api/stop', {})).status, 400);
  await close();
  const second = await launch(t, config);
  assert.equal(second.code, undefined);
  assert.ok((await browser(second.base, client.cookie).state()).authenticated);
  const fresh = browser(second.base);
  assert.equal((await fresh.state()).setupRequired, false);
  assert.equal((await fresh.request('/api/login', { password: password + 'x' })).status, 401);
  assert.equal((await fresh.request('/api/login', { password })).status, 200);
  assert.ok((await fresh.state()).authenticated);
  const db = await openDatabase(config.dataDir);
  try {
    const row = db.prepare('SELECT * FROM auth_owner').get();
    assert.equal(row.password_hash.length, 64);
    assert.equal(row.salt.length, 16);
    assert.equal(db.prepare('SELECT count(*) AS n FROM auth_sessions').get().n, 2);
    assert.ok(!db.prepare('SELECT id FROM auth_sessions WHERE id=?').get(fresh.cookie.split('=')[1]));
    db.exec('UPDATE auth_sessions SET expires=0');
  } finally { db.close(); }
  assert.equal((await fresh.state()).authenticated, false);
  assert.equal((await fresh.request('/api/models')).status, 401);
});

test(fixture.logout, { timeout: 30000 }, async t => {
  const config = await deployment(t);
  const { base, code, close } = await launch(t, config);
  const client = browser(base);
  const other = browser(base);
  await client.state();
  assert.equal((await client.request('/api/logout', {})).status, 401);
  assert.equal((await client.request('/api/setup', { code, password })).status, 201);
  await client.state();
  await other.state();
  assert.equal((await other.request('/api/login', { password })).status, 200);
  const old = client.cookie;
  assert.equal((await client.request('/api/logout', {}, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await client.request('/api/logout', {}, { origin: 'https://other.invalid' })).status, 403);
  assert.ok((await client.state()).authenticated);
  const response = await client.request('/api/logout', {});
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /^[^=]+=; .*Max-Age=0/);
  assert.equal((await client.state()).authenticated, false);
  const tab = browser(base, old);
  assert.equal((await tab.request('/interface/')).url, base + '/interface/login');
  assert.equal((await tab.request('/api/chats')).status, 401);
  assert.ok((await other.state()).authenticated);
  await close();
  const next = await launch(t, config);
  assert.equal((await browser(next.base, old).state()).authenticated, false);
  assert.ok((await browser(next.base, other.cookie).state()).authenticated);
});

test(fixture.install, { timeout: 30000 }, async t => {
  const config = await deployment(t);
  const first = await launch(t, config);
  const client = browser(first.base);
  await client.state();
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 16 * 60_000);
  assert.equal((await client.request('/api/setup', { code: first.code, password })).status, 401);
  clock.mock.restore();
  await first.close();
  const second = await launch(t, config);
  assert.notEqual(second.code, first.code);
  const fresh = browser(second.base);
  await fresh.state();
  for (let i = 0; i < 5; i++) {
    assert.equal((await fresh.request('/api/setup', { code: first.code, password })).status, 401);
  }
  const setup = () => fresh.request('/api/setup', { code: second.code, password });
  assert.equal((await setup()).status, 429);
  t.mock.method(Date, 'now', () => now + 6 * 60_000);
  const results = await Promise.all([setup(), setup()]);
  assert.equal(results.filter(r => r.status === 201).length, 1);
  assert.ok(results.some(r => r.status === 409 || r.status === 429));
});

test(fixture.rollback, { timeout: 30000 }, async t => {
  const config = await deployment(t);
  const { base, code } = await launch(t, config);
  const client = browser(base);
  await client.state();
  const db = await openDatabase(config.dataDir);
  try {
    db.exec(`CREATE TRIGGER fail_session BEFORE INSERT ON auth_sessions BEGIN SELECT RAISE(ABORT, 'TEST'); END`);
    assert.equal((await client.request('/api/setup', { code, password })).status, 500);
    assert.equal((await client.state()).setupRequired, true);
    db.exec('DROP TRIGGER fail_session');
    assert.equal((await client.request('/api/setup', { code, password })).status, 201);
  } finally { db.close(); }
});
