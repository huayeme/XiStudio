import { fixture } from '../../tests/i18n/index.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupModel } from '../../tests/model.js';

test(fixture.chat, { timeout: 30000 }, async t => {
  const {root, cwd, requests} = await setupModel(t);
  const {createChat, listChats, openChat, ChatError} = await import('./index.js');
  await t.test(fixture.credentials, async () => {
    const {getBuiltinCatalog, getCatalog, setProviderKey} = await import('./index.js');
    const builtin = await getBuiltinCatalog();
    assert.ok(builtin.readOnly && builtin.providers.every(p => !p.connected && !p.removable));
    assert.ok(!builtin.providers.some(p => p.id === 'fixture'));
    const provider = builtin.providers.find(p => p.id === 'anthropic');
    assert.ok(provider.supports.includes('oauth') && provider.supports.includes('apikey'));
    assert.ok(provider.models.length);
    const key = 'isolated-test-literal';
    await setProviderKey('deepseek', key);
    const result = await getCatalog(cwd);
    assert.ok(!JSON.stringify(result).includes(key));
    assert.ok(result.providers.find(p => p.id === 'deepseek').removable);
    await setProviderKey('deepseek', null);
    assert.ok(!(await getCatalog(cwd)).providers.find(p => p.id === 'deepseek').removable);
    await assert.rejects(setProviderKey('fixture', null), {code:'INVALID_INPUT'});
  });
  await t.test(fixture.contract, async () => {
    await assert.rejects(createChat('.'), {code:'INVALID_WORKSPACE'});
    const a = await createChat(cwd);
    assert.deepEqual(await listChats(cwd), []);
    await assert.rejects(a.send('  '), {code:'INVALID_INPUT'});
    const chunks = [];
    assert.equal(await a.send(fixture.first, d => chunks.push(d)), 'done');
    assert.equal(chunks.join(''), fixture.reply);
    assert.equal((await listChats(cwd))[0].id, a.id);
    await assert.rejects(openChat(root,a.id), {code:'NOT_FOUND'});
    await a.close();
    assert.throws(() => a.history(), {code:'CLOSED'});
    const [b,c] = await Promise.all([openChat(cwd,a.id),openChat(cwd,a.id)]);
    assert.equal(b,c);
    assert.deepEqual(b.history().map(m => m.text), [fixture.first,fixture.reply]);
    await b.send(fixture.second);
    assert.ok(requests.at(-1).messages.some(m => m.role === 'assistant'));
    const started = Promise.withResolvers();
    const run = b.send('wait-for-stop',started.resolve);
    await started.promise;
    await assert.rejects(c.send(fixture.more), {code:'BUSY'});
    await assert.rejects(c.close(), {code:'BUSY'});
    const other = await createChat(cwd);
    assert.notEqual(other.id,b.id);
    assert.equal(await other.send(fixture.parallel), 'done');
    assert.equal(b.busy,true);
    await c.stop();
    assert.equal(await run,'stopped');
    const early = other.send('wait-for-stop');
    await other.stop();
    assert.equal(await early,'stopped');
    await assert.rejects(other.send('simulate-failure'), {code:'SEND_FAILED',message:'SEND_FAILED'});
    assert.equal(other.busy,false);
    await other.close();
    await b.close();
  });

  await t.test(fixture.lifecycle, async () => {
    async function reply(workspace, id, text, push) {
      if (typeof text !== 'string' || !text.trim()) throw new ChatError('INVALID_INPUT', 'send');
      const chat = id === null ? await createChat(workspace) : await openChat(workspace, id);
      push({ type: 'chat', id: chat.id });
      const status = await chat.send(text, delta => push({ type: 'delta', text: delta }));
      return { id: chat.id, status, messages: chat.history() };
    }

    async function resume(workspace, id) {
      const chat = await openChat(workspace, id);
      return { id: chat.id, busy: chat.busy, messages: chat.history() };
    }

    const events = [];
    const first = await reply(cwd, null, fixture.greeting, event => events.push(event));
    const { id } = first;
    assert.deepEqual(events[0], {type:'chat', id});
    assert.equal(events.slice(1).map(event => event.text).join(''), fixture.reply);
    assert.equal(first.status, 'done');
    assert.deepEqual(first.messages.map(m => m.role), ['user', 'assistant']);
    assert.ok(first.messages.every(m => Number.isFinite(m.timestamp)));
    const row = (await listChats(cwd)).find(row => row.id === id);
    assert.equal(row.title, fixture.greeting);
    assert.ok(Number.isFinite(row.updatedAt));
    assert.deepEqual(await resume(cwd, id), {id, busy:false, messages:first.messages});
    const next = await reply(cwd, id, 'simulate-length', event => {
      if (event.type === 'delta') throw new Error(fixture.socketClosed);
    });
    assert.equal(next.status, 'truncated');
    assert.equal(next.messages.at(-1).text, fixture.reply);
    const started = Promise.withResolvers();
    let freshId;
    const pending = reply(cwd, null, 'wait-for-stop', event => {
      if (event.type === 'chat') freshId = event.id;
      if (event.type === 'delta') started.resolve();
    });
    await started.promise;
    assert.equal((await resume(cwd, freshId)).busy, true);
    await (await openChat(cwd, freshId)).stop();
    assert.equal((await pending).status, 'stopped');
    await assert.rejects(reply(cwd, id, 'simulate-failure', () => {}), err => {
      assert.ok(err instanceof ChatError);
      assert.deepEqual({...err}, {code:'SEND_FAILED', operation:'send'});
      return true;
    });
    for (const current of [id, freshId]) {
      const chat = await openChat(cwd, current);
      await chat.stop();
      await chat.close();
      await chat.close();
    }
  });
});
