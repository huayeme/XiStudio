import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogCache } from './catalog.js';
import { fixture } from '../../tests/i18n/index.js';

test(fixture.catalogCache, async () => {
  let calls = 0;
  const first = Promise.withResolvers();
  const cache = catalogCache(async () => {
    calls++;
    if (calls === 1) return first.promise;
    if (calls === 3) throw new Error();
    return { revision: calls };
  });
  const read = () => cache.send({ method: 'GET', headers: {} }, {
    setHeader() {}, writeHead() {}, end(data) { return JSON.parse(data).revision; },
  });
  const pending = Promise.all([read(), read()]);
  cache.invalidate();
  assert.equal(await read(), 2);
  first.resolve({ revision: 1 });
  assert.deepEqual(await pending, [1, 1]);
  assert.equal(await read(), 2);
  cache.invalidate();
  await assert.rejects(read());
  assert.equal(await read(), 4);
});
