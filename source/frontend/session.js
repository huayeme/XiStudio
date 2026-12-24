let csrfToken;
let authenticated = false;
let signingOut = false;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('xi-session') : null;
if (channel) channel.onmessage = event => {
  if (authenticated && event.data === 'logout') lock();
};

function lock() {
  authenticated = false;
  document.body.replaceChildren();
  location.replace('/interface/login');
}

export async function readSession() {
  const response = await fetch('../api/me', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('DISCONNECTED');
  const state = await response.json();
  csrfToken = state.csrfToken;
  authenticated = state.authenticated;
  if (authenticated) setTimeout(lock, state.expiresInMs);
  return state;
}

export async function request(path, data, signal) {
  const binary = data instanceof Blob;
  const response = await fetch('../api/' + path, data === undefined ? { signal } : {
    method: 'POST', signal, keepalive: path === 'settings',
    headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json', 'X-CSRF-Token': csrfToken },
    body: binary ? data : JSON.stringify(data),
  });
  if (!response.ok) {
    const { code } = await response.json();
    if (authenticated && (code === 'UNAUTHORIZED' || code === 'FORBIDDEN')) lock();
    throw new Error(code);
  }
  return response;
}

export async function logoutSite() {
  if (signingOut) return;
  signingOut = true;
  try {
    await request('logout', {}, AbortSignal.timeout(15000));
    channel?.postMessage('logout');
    lock();
  } finally {
    signingOut = false;
  }
}

export function openVoiceSocket() {
  const url = new URL('/api/voice/stream', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return new WebSocket(url, `voice.${csrfToken}`);
}
