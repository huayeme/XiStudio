export const offer = 'v=0\r\ns=offer\r\n';
export const answer = 'v=0\r\nm=audio 1234 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 127.0.0.1\r\n' +
  'a=ice-pwd:local-test-only-password\r\na=candidate:2 1 udp 123 127.0.0.1 1234 typ host\r\n';
export const relayed = /a=candidate:1 1 udp \d+ 127\.0\.0\.1 (\d+) typ host/;
