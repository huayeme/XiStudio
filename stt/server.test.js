import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createLab } from './server.js';

test('STT: local origin, multipart request, transcript and upstream errors', async t => {
  const calls = [];
  const lab = createLab('test-secret', async (url, options) => {
    calls.push({url,...options});
    return calls.length === 1 ? Response.json({text:'测试'}) : new Response('test-secret',{status:401});
  });
  lab.listen(0,'127.0.0.1');
  await once(lab,'listening');
  t.after(() => lab.close());
  const origin = `http://127.0.0.1:${lab.address().port}`;
  const html = await (await fetch(origin)).text();
  assert.ok(!html.includes('test-secret'));
  const post = (body, site = origin) => fetch(origin+'/transcribe', {method:'POST', headers:{origin:site,'x-audio-format':'webm'},body});
  assert.equal((await post('fixture','https://example.org')).status,403);
  assert.equal((await post('')).status,400);
  assert.equal((await post(new Uint8Array(25000001))).status,413);
  const audio = Uint8Array.of(0x1a,0x45,0xdf,0xa3);
  assert.deepEqual(await (await post(audio)).json(),{text:'测试'});
  assert.equal(calls.length,1);
  const call = calls[0];
  assert.equal(call.url,'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(new Headers(call.headers).get('authorization'),'Bearer test-secret');
  assert.equal(call.body.get('model'),'gpt-transcribe');
  assert.match(new Headers(call.headers).get('user-agent'), /ai-sdk-provider-utils\//);
  assert.equal(call.body.get('file').type,'audio/webm');
  assert.deepEqual(new Uint8Array(await call.body.get('file').arrayBuffer()), audio);
  const denied = await post('fixture');
  assert.equal(denied.status,401);
  assert.ok(!(await denied.text()).includes('test-secret'));
});
