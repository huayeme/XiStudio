import test from 'node:test';
import assert from 'node:assert/strict';
import { setupModel } from '../../tests/model.js';

// Real SDK exchanges and file persistence, but never navigate or send traffic to a provider.
test('provider sign-in over HTTP', {timeout: 30000}, async t => {
  const { cwd } = await setupModel(t);
  const { createSite } = await import('./server.js');
  const site = await createSite(cwd);
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  t.after(() => { site.close(); site.closeAllConnections(); });
  const base = `http://127.0.0.1:${site.address().port}/api/`;
  const client = globalThis.fetch;
  const post = (path, data) => client(base + path, {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data),
  });
  const answer = (event,value) => post('provider-answer', {id:event.id,value});
  const state = async provider => {
    const text = await (await client(base + 'models')).text();
    assert.doesNotMatch(text, /fixture-(access|refresh|secret)/);
    return JSON.parse(text).providers.find(p => p.id === provider);
  };
  let exchanges = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const target = new URL(url);
    if (target.pathname === '/api/oauth/device_authorization') return Response.json({
      device_code:'fixture-private-device', user_code:'KIMI-TEST', interval:0.1, expires_in:60,
      verification_uri:'https://example.org/device', verification_uri_complete:'https://example.org/device?user=KIMI-TEST',
    });
    if (target.pathname === '/api/oauth/token') return Response.json({
      access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600,
    });
    assert.equal(target.pathname, '/v1/oauth/token');
    assert.equal(JSON.parse(options.body).code, 'fixture-auth-code');
    exchanges++;
    return Response.json({access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600});
  });
  async function flow(provider, method, replies) {
    const response = await post('provider-login', {provider,method});
    const events = [];
    let rest = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        assert.doesNotMatch(line, /fixture-(access|refresh|secret)/);
        const step = JSON.parse(line);
        events.push(step);
        if (step.type !== 'prompt') continue;
        assert.ok(replies.length);
        const reply = replies.shift();
        assert.equal((await answer(step, reply)).status, 200);
        assert.equal((await answer(step, reply)).status, 400);
      }
    }
    assert.equal(replies.length,0);
    return events;
  }
  await t.test('OAuth selection, code exchange, persisted state and logout', async () => {
    const events = await flow('anthropic','oauth',['copy_code','fixture-auth-code']);
    assert.ok(events.some(e => e.url?.startsWith('https://claude.ai/')));
    assert.equal(events.at(-1).type,'end');
    assert.equal(exchanges,1);
    const provider = await state('anthropic');
    assert.equal(provider.authMode,'oauth');
    assert.ok(provider.connected && provider.removable);
    assert.ok(provider.models.some(m => m.enabled));
    assert.equal((await post('provider-logout',{provider:'anthropic'})).status,200);
    assert.ok(!(await state('anthropic')).removable);
  });
  await t.test('device-code login exposes only user code', async () => {
    const events = await flow('kimi-coding','oauth',[]);
    assert.equal(events.at(-1).type,'end');
    assert.ok(events.some(e => e.code === 'KIMI-TEST' && e.url.startsWith('https://')));
    assert.doesNotMatch(JSON.stringify(events), /fixture-private-device/);
    assert.ok((await state('kimi-coding')).removable);
    assert.equal((await post('provider-logout',{provider:'kimi-coding'})).status,200);
  });
  await t.test('multi-field service provider login', async () => {
    const events = await flow('cloudflare-workers-ai','apikey',['fixture-secret','fixture-account']);
    assert.equal(events.at(-1).type,'end');
    assert.ok((await state('cloudflare-workers-ai')).removable);
    assert.equal((await post('provider-logout',{provider:'cloudflare-workers-ai'})).status,200);
  });
  await t.test('failed or cancelled login never reports success', async () => {
    const events = await flow('anthropic','oauth',['invalid-choice']);
    assert.equal(events.at(-1).type, 'error');
    const request = {provider:'anthropic',method:'oauth'};
    const response = await post('provider-login', request);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const prompt = JSON.parse((await reader.read()).value);
    assert.equal((await post('provider-login',request)).status,409);
    await reader.cancel();
    await new Promise(resolve => setTimeout(resolve,100));
    assert.equal((await answer(prompt, 'copy_code')).status,400);
    assert.ok(!(await state('anthropic')).removable);
  });
});
