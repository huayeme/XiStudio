import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { isIPv4 } from 'node:net';
import { createHmac, timingSafeEqual } from 'node:crypto';

// Only the browser initiates ICE. Neither peer gets the other's candidates.
export function withoutCandidates(sdp) {
  return sdp.split(/\r\n|[\r\n]/).filter(line => !/^a=(?:candidate:|remote-candidates:|end-of-candidates|rtcp:)/i.test(line))
    .map(line => line.startsWith('c=') ? 'c=IN IP4 0.0.0.0' : line.replace(/^(o=\S+ \d+ \d+) IN IP[46] .+$/, '$1 IN IP4 0.0.0.0'))
    .join('\r\n');
}

// Authenticate ICE binding requests (RFC 8489 MESSAGE-INTEGRITY) before
// accepting the initial client address or a NAT rebinding. Do not terminate DTLS.
function binding(packet, password) {
  if (packet.length < 44 || packet.readUInt16BE(0) !== 1 || packet.readUInt32BE(4) !== 0x2112a442 ||
      packet.readUInt16BE(2) !== packet.length - 20) return false;
  for (let i = 20; i + 4 <= packet.length;) {
    const size = packet.readUInt16BE(i + 2);
    if (packet.readUInt16BE(i) === 8) {
      if (size !== 20 || i + 24 > packet.length) return false;
      const prefix = Buffer.from(packet.subarray(0, i));
      prefix.writeUInt16BE(i + 4, 2);
      const mac = createHmac('sha1', password).update(prefix).digest();
      return timingSafeEqual(mac, packet.subarray(i + 4, i + 24));
    }
    i += 4 + Math.ceil(size / 4) * 4;
  }
  return false;
}

// Only browser-facing UDP ports need inbound firewall rules (5600–5631).
const firstPort = 5600, capacity = 32;
export function mediaRelay() {
  let next = 0;
  async function bindClient(socket, address, signal) {
    for (let i = 0; i < capacity; i++) {
      signal.throwIfAborted();
      socket.bind(firstPort + next, address);
      next = (next + 1) % capacity;
      try {
        await once(socket, 'listening', { signal });
        return;
      } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error;
      }
    }
    throw new Error('MEDIA_RELAY');
  }
  const active = new Set();
  async function answer(sdp, signal) {
    // OpenAI uses BUNDLE and rtcp-mux: one UDP endpoint for all tracks and data.
    const password = /^a=ice-pwd:(\S+)/m.exec(sdp)?.[1];
    const candidate = /^a=candidate:\S+ 1 udp \d+ ([\d.]+) (\d+) typ \w+/im.exec(sdp);
    if (!password || !candidate || !isIPv4(candidate[1]) || !+candidate[2] || +candidate[2] > 65535 || active.size >= capacity) {
      throw new Error('MEDIA_RELAY');
    }
    // The destination is exclusively from the authenticated provider response,
    // never from the submitted offer. Route selection also gives our public IP.
    const address = candidate[1], port = Number(candidate[2]);
    const upstream = createSocket('udp4'), client = createSocket('udp4');
    let peer;
    const idle = setTimeout(close, 45000).unref();
    function close() {
      if (!active.delete(close)) return;
      clearTimeout(idle);
      signal.removeEventListener('abort', close);
      for (const socket of [upstream, client]) { try { socket.close(); } catch {} }
    }
    active.add(close);
    try {
      signal.throwIfAborted();
      upstream.connect(port, address);
      await once(upstream, 'connect', { signal });
      const local = upstream.address().address;
      await bindClient(client, local, signal);
      signal.throwIfAborted();
      signal.addEventListener('abort', close, { once: true });
      client.on('error', close);
      upstream.on('error', close);
      client.on('message', (packet, source) => {
        if (source.address !== peer?.address || source.port !== peer.port) {
          if (!binding(packet, password)) return;
          peer = source;
        }
        idle.refresh();
        upstream.send(packet);
      });
      upstream.on('message', packet => { if (peer) client.send(packet, peer.port, peer.address); });
      const relay = `a=candidate:1 1 udp 2130706431 ${local} ${client.address().port} typ host`;
      const [header, ...media] = withoutCandidates(sdp).trimEnd().split('\r\nm=');
      if (!media.length) throw new Error('MEDIA_SDP');
      return [header, ...media.map(section => {
        if (/^\S+ 0 /.test(section)) return section;
        return section.replace(/^(\S+) \d+ /, '$1 9 ') + '\r\n' + relay;
      })].join('\r\nm=') + '\r\n';
    } catch (error) { close(); throw error; }
  }
  return { answer, close() { for (const close of active) close(); } };
}
