import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { answer, relayed } from '../../tests/rtc.js';
import { mediaRelay, withoutCandidates } from './media-relay.js';

test('WebRTC relay accepts only authenticated ICE peers and forwards both directions', { timeout: 4000 }, async t => {
  const relay = mediaRelay();
  const provider = createSocket('udp4'), browser = createSocket('udp4');
  t.after(() => { relay.close(); browser.close(); provider.close(); });
  const host = '127.0.0.1';
  provider.bind(0, host);
  await once(provider, 'listening');
  const sdp = answer.replaceAll('1234', String(provider.address().port)) + 'a=candidate:3 1 tcp 123 10.0.0.2 5555 typ host\r\n';
  const controller = new AbortController();
  const response = await relay.answer(sdp, controller.signal);
  const port = Number(response.match(relayed)[1]);
  assert.ok(port >= 5600 && port <= 5631);
  assert.notEqual(port, provider.address().port);
  assert.equal(response.match(/a=candidate:/g).length, 1);
  assert.doesNotMatch(response, /10\.0\.0\.2/);
  await assert.rejects(relay.answer(withoutCandidates(sdp), controller.signal));
  const incoming = once(provider, 'message');
  const prefix = Buffer.alloc(20);
  prefix.writeUInt16BE(1);
  prefix.writeUInt16BE(24, 2);
  prefix.writeUInt32BE(0x2112a442, 4);
  const check = secret => Buffer.concat([prefix, Buffer.from([0, 8, 0, 20]), createHmac('sha1', secret).update(prefix).digest()]);
  browser.send(check('invalid'), port, host);
  const valid = check('local-test-only-password');
  browser.send(valid, port, host);
  const [packet, source] = await incoming;
  assert.deepEqual(packet, valid);
  const outgoing = once(browser, 'message');
  provider.send('media', source.port, source.address);
  const [data, remote] = await outgoing;
  assert.equal(remote.port, port);
  assert.equal(data.toString(), 'media');
  controller.abort();
});

test('relay skips occupied UDP ports and never advertises outside 5600–5631', async t => {
  const relay = mediaRelay(), other = mediaRelay();
  t.after(() => { relay.close(); other.close(); });
  const { signal } = new AbortController();
  const ports = new Set();
  for (let i = 0; i < 32; i++) {
    const sdp = await (i ? relay : other).answer(answer, signal);
    const port = Number(sdp.match(relayed)[1]);
    assert.ok(port >= 5600 && port <= 5631);
    ports.add(port);
  }
  assert.equal(ports.size, 32);
  await assert.rejects(relay.answer(answer, signal), /MEDIA_RELAY/);
  other.close();
  assert.match(await relay.answer(answer, signal), /127\.0\.0\.1 5600 typ host/);
});
