import { fixture } from '../../tests/i18n/index.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupModel } from '../../tests/model.js';

test(fixture.http, { timeout: 30000 }, async t => {
  const { root, cwd, requests } = await setupModel(t);
  const { createSite } = await import('./server.js');
  const server = await createSite({ defaultWorkspace: cwd, dataDir: root });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path);
  const post = (path, data, origin = base) => fetch(base + '/api/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', origin }, body: JSON.stringify(data),
  });
  const events = async response => (await response.text()).trim().split('\n').map(JSON.parse);
  assert.match(await (await get('/')).text(), /<script type="module" src="\.\.\/frontend\/main\.js"/);
  for (const file of ['index', 'zh-CN']) {
    const response = await get(`/interface/i18n/${file}.js`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
  }
  for (const path of ['/adapter/index.js','/backend/server.js','/package.json','/data/workspace/file.txt']) {
    assert.equal((await get(path)).status, 404);
  }
  assert.equal((await post('send', {id:null,text:fixture.hello}, 'https://other.invalid')).status, 403);
  assert.equal((await post('send', {id:null,text:' '})).status, 400);
  assert.equal((await get('/api/chat?id=missing')).status, 404);
  const info = await (await get('/api/models')).json();
  assert.deepEqual(info.defaultModel, { provider:'fixture', id:'local' });
  const provider = info.providers.find(p => p.id === 'fixture');
  assert.equal(provider.connected, true);
  assert.equal(provider.models.length, 2);
  assert.ok(provider.models.every(m => m.enabled));
  assert.doesNotMatch(JSON.stringify(info), /"(baseUrl|apiKey|headers|accessToken)":/);
  assert.equal((await post('provider-key', {provider:'fixture', key:'!invalid'})).status, 400);
  assert.equal((await post('default-model', {provider:'fixture', id:'missing'})).status, 400);
  const first = await events(await post('send', {id:null,text:fixture.hello}));
  const { id } = first[0];
  assert.ok(id);
  assert.equal(first.filter(e => e.type === 'delta').map(e => e.text).join(''), fixture.reply);
  assert.equal(first.at(-1).status, 'done');
  assert.equal((await (await get('/api/chats')).json()).chats[0].id, id);
  const model = {provider:'fixture',id:'alt/model'};
  const again = await events(await post('send', {id,text:'again',model}));
  assert.deepEqual(again.at(-1).model, model);
  assert.equal(requests.at(-1).model, model.id);
  assert.deepEqual((await (await get('/api/models')).json()).defaultModel, info.defaultModel);
  assert.deepEqual((await (await post('default-model', model)).json()).defaultModel, model);
  assert.equal(again.at(-1).messages.length, 4);
  assert.equal((await (await get('/api/chat?id=' + id)).json()).messages.length, 4);
  const run = await post('send', {id,text:'wait-for-stop'});
  const reader = run.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  while (!text.includes(fixture.reply[0])) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    text += chunk.value;
  }
  await reader.cancel();
  const [active] = (await (await get('/api/chats')).json()).chats;
  assert.equal(active.title, fixture.hello);
  assert.equal(active.busy, true);
  assert.equal((await (await get('/api/chat?id=' + id)).json()).busy, true);
  assert.equal((await post('send', {id,text:'duplicate'})).status, 409);
  assert.equal((await post('stop', {id})).status, 200);
  assert.equal(requests.length, 3);
  const failed = await events(await post('send', {id:null,text:'simulate-failure'}));
  assert.deepEqual(failed.at(-1), {type:'error',code:'SEND_FAILED'});
});
