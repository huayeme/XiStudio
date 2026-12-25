import assert from 'node:assert/strict';
import test from 'node:test';
import { createCache } from '../source/frontend/cache.js';

test('coalesce reads, isolate workspaces and invalidate pending pages', async () => {
  const cache = createCache();
  const key = ['history', 'one', 'chat', 'before', 'id'];
  const a = cache.read(key, () => 'old');
  assert.equal(a, cache.read([...key], assert.fail));
  cache.put(['history', 'two', 'chat'], 'other');
  cache.invalidate('history', 'one', 'chat');
  await assert.rejects(a, { name: 'AbortError' });
  assert.equal(cache.peek(key), undefined);
  assert.equal(cache.peek(['history', 'two', 'chat']), 'other');
});

test('writes supersede reads, expired or failed reads can be retried', async () => {
  const cache = createCache();
  const key = ['voice'];
  const stale = cache.read(key, () => 'old');
  const write = cache.read(key, () => 'new', { write: true });
  assert.equal(cache.read(key, assert.fail), write);
  await assert.rejects(stale, { name: 'AbortError' });
  assert.equal(await cache.read(key, assert.fail), 'new');
  cache.put(key, 'expired', 0);
  await assert.rejects(cache.read(key, () => { throw new Error('offline'); }));
  assert.equal(await cache.read(key, () => 'online'), 'online');
});
