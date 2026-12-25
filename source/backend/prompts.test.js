import { answer, offer, relayed } from '../../tests/rtc.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { signedIn } from '../../tests/access.js';
import { fixture } from '../../tests/i18n/index.js';
import { setupModel } from '../../tests/model.js';
import { project } from '../../tests/project.js';
import { openDatabase } from './database.js';
import { createPrompts } from './prompts.js';

const prompt = (body, enabled = true) => ({ enabled, body });

test(fixture.prompts, { timeout: 30000 }, async t => {
  const { root, cwd, requests } = await setupModel(t);
  const request = await signedIn(t, { defaultWorkspace: cwd, dataDir: root });
  const endpoint = scope => '/api/prompt?scope=' + scope;
  const save = async (scope, value) => {
    const response = await request(endpoint(scope), value);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), value);
  };
  const send = async (id, initialPrompt) => {
    const response = await request('/api/send', { id, text: fixture.first, initialPrompt });
    const events = (await response.text()).trim().split('\n').map(JSON.parse);
    assert.equal(events.at(-1).status, 'done', JSON.stringify(events));
    assert.equal(events.at(-1).messages.at(-2).text, fixture.first);
    const messages = requests.at(-1).messages;
    assert.deepEqual(messages.at(-1).content, [{ type: 'text', text: fixture.first }]);
    return { id: events[0].id, instructions: messages[0].content };
  };
  assert.deepEqual(await (await request(endpoint('system'))).json(), prompt(''));
  assert.equal((await request(endpoint('session&id=missing'))).status, 404);
  for (const scope of ['session', 'bad', 'project&id=1', 'system&id=1', 'system&workspace=other', 'session&id=1&id=2']) {
    assert.equal((await request(endpoint(scope), prompt('bad'))).status, 400);
  }
  for (const bad of [prompt('x', 1), prompt(42), prompt('x'.repeat(100001)), prompt('a\0b')]) {
    assert.equal((await request(endpoint('project'), bad)).status, 400);
  }
  await save('system', prompt('global-rule'));
  await save('project', prompt('project-rule'));
  const { id, instructions } = await send(null, prompt('session-rule'));
  assert.match(instructions, /^global-rule\n\n<addendum>\nproject-rule\n\nsession-rule\n<\/addendum>/);
  assert.doesNotMatch(instructions, /coding assistant|<rules>/);
  await request('/api/voice', { provider: 'openai', key: 'test-key' });
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://api.openai.com/v1/realtime/calls') return new Response(answer);
    assert.equal(url, 'https://api.openai.com/v1/realtime/client_secrets');
    const { session } = JSON.parse(options.body);
    assert.match(session.instructions, /global-rule\n\nproject-rule\n\nsession-rule/);
    return Response.json({ value: 'temporary' });
  });
  const params = { id, sdp: offer, model: 'gpt-realtime-2.1' };
  const call = await request('/api/voice-call', params);
  upstream.mock.restore();
  assert.equal(call.status, 200);
  const { history, sdp } = await call.json();
  assert.match(sdp, relayed);
  assert.deepEqual(history[0], { role: 'user', text: fixture.first });
  assert.equal(history.at(-1).role, 'assistant');
  assert.equal((await request('/api/voice-call', { ...params, id: 'missing' })).status, 404);
  const session = 'session&id=' + id;
  assert.deepEqual(await (await request(endpoint(session))).json(), prompt('session-rule'));
  assert.equal((await request('/api/send', { id, text: fixture.first, initialPrompt: prompt('bad') })).status, 400);
  const other = await send(null);
  assert.match(other.instructions, /^global-rule[\s\S]*project-rule/);
  assert.doesNotMatch(other.instructions, /session-rule/);
  await save('system', prompt('global-rule', false));
  await save('project', prompt('project-rule', false));
  await save(session, prompt('new-rule'));
  const updated = (await send(id)).instructions;
  assert.match(updated, /coding assistant[\s\S]*new-rule/);
  assert.doesNotMatch(updated, /global-rule|project-rule|session-rule/);
  await save(session, prompt('new-rule', false));
  assert.doesNotMatch((await send(id)).instructions, /<addendum>|new-rule/);
  assert.deepEqual(await (await request(endpoint(session))).json(), prompt('new-rule', false));
  await save('system', prompt(join(root, 'agent', 'settings.json')));
  assert.ok((await send(id)).instructions.startsWith(join(root, 'agent', 'settings.json')));
});

test(fixture.promptStorage, async t => {
  const { root } = await project(t);
  const db = await openDatabase(root);
  try {
    const store = createPrompts(db, root);
    db.exec("INSERT INTO prompts VALUES ('', '', 1, 'global')");
    db.prepare('INSERT INTO prompts VALUES (?, ?, ?, ?)').run(root, '', 1, 'local');
    store.forSend('one', prompt('private'));
  } finally { db.close(); }
  const reopened = await openDatabase(root);
  try {
    assert.deepEqual(createPrompts(reopened, root).forSend('one'), { system: 'global', project: 'local', session: 'private' });
    assert.deepEqual(createPrompts(reopened, join(root, 'other')).forSend('one'), { system: 'global', project: '', session: '' });
  } finally { reopened.close(); }
});
