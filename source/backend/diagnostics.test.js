import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { isolateAgent, project } from '../../tests/project.js';
import { agentRuntime } from '../adapter/runtime.js';
import { signedIn } from '../../tests/access.js';
import { fixture } from '../../tests/i18n/index.js';

test(fixture.diagnostics, { timeout: 30000 }, async t => {
  await isolateAgent(t);
  const { root } = await project(t);
  const request = await signedIn(t, { defaultWorkspace: root, dataDir: root });
  const id = 'a'.repeat(32);
  const result = await request('/api/voice?secret=private-value', undefined, { 'X-Request-ID': id });
  assert.equal(result.headers.get('x-request-id'), id);
  const event = { id, route: 'voice', outcome: 'timeout', ms: 15001, online: true, hidden: false, status: 0, extra: 'private-value' };
  const send = (data, headers) => request('/api/diagnostics', data, headers);
  assert.equal((await send([event], { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await send([{ ...event, route: 'private-value' }])).status, 400);
  assert.equal((await send([event])).status, 204);
  const { sdk } = await agentRuntime();
  t.mock.method(sdk.ModelRuntime.prototype, 'login', async () => {
    throw new Error('private-value requires a device ID (UUID)');
  });
  const response = await request('/api/provider-login', { provider: 'openai', method: 'oauth' });
  assert.match(await response.text(), /ENGINE_FAILED/);
  const path = join(root, 'logs', 'requests.jsonl');
  let text;
  for (let i = 0; i < 100; i++) {
    await sleep(10);
    text = await readFile(path, 'utf8');
    if (text.includes('MISSING_DEVICE_ID')) break;
  }
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.doesNotMatch(text, /private-value|csrf|cookie|password|api_key|requires a device ID/i);
  const rows = text.trim().split('\n').map(line => JSON.parse(line));
  assert.ok(rows.some(row => row.source === 'server' && row.id === id && row.status === 200));
  assert.ok(rows.some(row => row.source === 'browser' && row.id === id && row.outcome === 'timeout'));
  assert.ok(rows.some(row => row.status === 200 && row.outcome === 'error' && row.reason === 'MISSING_DEVICE_ID'));
});
