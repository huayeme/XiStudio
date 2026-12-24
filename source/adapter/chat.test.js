import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('text chat with real SDK and local streaming provider', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'xi-test-'));
  const dir = join(root, 'agent'), cwd = join(root, 'work');
  await mkdir(dir); await mkdir(cwd);
  process.env.PI_CODING_AGENT_DIR = dir;
  process.env.PI_OFFLINE = '1';
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    requests.push(request);
    const prompt = JSON.stringify(request.messages.at(-1));
    if (prompt.includes('simulate-failure')) {
      res.writeHead(400, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:{message:'private detail'}}));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({id:'test',object:'chat.completion.chunk',model:'local',choices:[{index:0,delta,finish_reason}]})}\n\n`);
    emit({role:'assistant',content:'你'});
    if (prompt.includes('wait-for-stop')) return;
    emit({content:'好'}); emit({}, prompt.includes('simulate-length') ? 'length' : 'stop'); res.end('data: [DONE]\n\n');
  });
  t.after(async () => {
    server.close(); server.closeAllConnections();
    await rm(root, {recursive:true,force:true});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  await writeFile(join(dir,'models.json'), JSON.stringify({providers:{fixture:{baseUrl,api:'openai-completions',apiKey:'test',models:[{id:'local'}]}}}));
  await writeFile(join(dir,'settings.json'), JSON.stringify({defaultProvider:'fixture',defaultModel:'local',retry:{enabled:false}}));
  const {createChat, listChats, openChat, ChatError} = await import('./index.js');
  await t.test('public session contract', async () => {
    await assert.rejects(createChat('.'), {code:'INVALID_WORKSPACE'});
    const a = await createChat(cwd);
    assert.deepEqual(await listChats(cwd), []);
    await assert.rejects(a.send('  '), {code:'INVALID_INPUT'});
    const chunks = [];
    assert.equal(await a.send('first', d => chunks.push(d)), 'done');
    assert.equal(chunks.join(''), '你好');
    assert.equal((await listChats(cwd))[0].id, a.id);
    await assert.rejects(openChat(root,a.id), {code:'NOT_FOUND'});
    await a.close();
    assert.throws(() => a.history(), {code:'CLOSED'});
    const [b,c] = await Promise.all([openChat(cwd,a.id),openChat(cwd,a.id)]);
    assert.equal(b,c);
    assert.deepEqual(b.history().map(m => m.text), ['first','你好']);
    await b.send('second');
    assert.ok(requests.at(-1).messages.some(m => m.role === 'assistant'));
    const started = Promise.withResolvers();
    const run = b.send('wait-for-stop',started.resolve);
    await started.promise;
    await assert.rejects(c.send('more'), {code:'BUSY'});
    await assert.rejects(c.close(), {code:'BUSY'});
    const other = await createChat(cwd);
    assert.notEqual(other.id,b.id);
    assert.equal(await other.send('parallel'), 'done');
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

  await t.test('README example: start, stream, resume, stop, fail and close', async () => {
    const doc = await readFile(new URL('./README.md', import.meta.url), 'utf8');
    const code = doc.split('```js\n')[1].split('```')[0];
    const example = code.replace('../adapter/index.js', new URL('./index.js', import.meta.url).href);
    const api = await import('data:text/javascript,' + encodeURIComponent(example));
    const events = [];
    const first = await api.reply(cwd, null, '早上好', event => events.push(event));
    const { id } = first;
    assert.deepEqual(events[0], {type:'chat', id});
    assert.equal(events.slice(1).map(event => event.text).join(''), '你好');
    assert.equal(first.status, 'done');
    assert.deepEqual(first.messages.map(m => m.role), ['user', 'assistant']);
    assert.ok(first.messages.every(m => Number.isFinite(m.timestamp)));
    const row = (await api.recent(cwd)).find(row => row.id === id);
    assert.equal(row.title, '早上好');
    assert.ok(Number.isFinite(row.updatedAt));
    assert.deepEqual(await api.resume(cwd, id), {id, busy:false, messages:first.messages});
    const next = await api.reply(cwd, id, 'simulate-length', event => {
      if (event.type === 'delta') throw new Error('socket closed');
    });
    assert.equal(next.status, 'truncated');
    assert.equal(next.messages.at(-1).text, '你好');
    const started = Promise.withResolvers();
    let freshId;
    const pending = api.reply(cwd, null, 'wait-for-stop', event => {
      if (event.type === 'chat') freshId = event.id;
      if (event.type === 'delta') started.resolve();
    });
    await started.promise;
    assert.equal((await api.resume(cwd, freshId)).busy, true);
    await api.stop(cwd, freshId);
    assert.equal((await pending).status, 'stopped');
    await assert.rejects(api.reply(cwd, id, 'simulate-failure', () => {}), err => {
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
