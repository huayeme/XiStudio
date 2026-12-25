let csrfToken;
let authenticated = false;
let expiryTimer;
let signingOut = false;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('xi-session') : null;
if (channel) channel.onmessage = event => {
  if (authenticated && event.data === 'logout') lock();
};

export function lock() {
  window.dispatchEvent(new Event('xs-lock'));
  clearTimeout(expiryTimer);
  authenticated = false;
  document.body.replaceChildren();
  location.replace('/interface/login');
}

const events = [];
let timer, sending = false;
function schedule(delay = 650) {
  if (!timer && authenticated && events.length && !sending) timer = setTimeout(flush, delay);
}
async function flush() {
  clearTimeout(timer);
  timer = undefined;
  if (sending || !authenticated || !events.length) return;
  sending = true;
  const batch = events.splice(0, 16);
  let retry = false;
  try {
    const response = await fetch('../api/diagnostics', {
      method: 'POST', keepalive: true, signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify(batch),
    });
    retry = response.status >= 500;
  } catch { retry = true; }
  finally {
    if (retry) {
      events.unshift(...batch.filter(event => !event.retried).map(event => ({ ...event, retried: true })));
      if (events.length > 64) events.length = 64;
    }
    sending = false;
    schedule(retry ? 5000 : 650);
  }
}
window.addEventListener('online', flush);
window.addEventListener('pagehide', flush);

function report(event) {
  if (!authenticated) return;
  if (events.length >= 64) events.shift();
  events.push({ ...event, online: navigator.onLine, hidden: document.hidden, pageMs: Math.round(performance.now()) });
  schedule();
}

function requestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function traceStartup(failed = false) {
  const fonts = performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('.woff2'));
  report({ id: requestId(), route: 'me', outcome: failed ? 'render' : 'startup', status: 0,
    ms: performance.now(), fontMs: Math.max(0, ...fonts.map(font => font.duration)),
    fontBytes: fonts.reduce((sum, font) => sum + font.transferSize, 0) });
}

export async function readSession(signal = AbortSignal.timeout(15000)) {
  return requestJson('me', undefined, signal, state => {
    signal.throwIfAborted();
    if (typeof state?.authenticated !== 'boolean' || typeof state.csrfToken !== 'string' ||
      (state.authenticated && !Number.isFinite(state.expiresInMs))) throw new Error('DISCONNECTED');
    clearTimeout(expiryTimer);
    csrfToken = state.csrfToken;
    authenticated = state.authenticated;
    if (authenticated) expiryTimer = setTimeout(lock, state.expiresInMs);
  });
}

export function requestJson(path, data, signal, apply) {
  return request(path, data, signal, { json: true, apply });
}

export async function request(path, data, signal, read = {}) {
  const binary = data instanceof Blob;
  const id = requestId();
  const route = path.split('?', 1)[0];
  const start = performance.now();
  let status = 0, headersMs, jsonMs, stage = 'network';
  const record = outcome => report({ id, route, outcome, status, headersMs, jsonMs, ms: performance.now() - start });
  const slow = setTimeout(() => record('slow'), 5000);
  const headers = { 'X-Request-ID': id };
  try {
    const response = await fetch('../api/' + path, data === undefined ? { signal, headers, cache: route === 'models' ? 'default' : 'no-store' } : {
      method: 'POST', signal, keepalive: path === 'settings',
      headers: { ...headers, 'Content-Type': binary ? 'application/octet-stream' : 'application/json', 'X-CSRF-Token': csrfToken },
      body: binary ? data : JSON.stringify(data),
    });
    status = response.status;
    headersMs = performance.now() - start;
    if (!response.ok) {
      stage = 'http';
      const { code } = await response.json();
      if (authenticated && (code === 'UNAUTHORIZED' || code === 'FORBIDDEN')) lock();
      throw new Error(code);
    }
    let result = response;
    if (read.json) {
      stage = 'parse';
      result = await response.json();
      jsonMs = performance.now() - start;
      stage = 'render';
      read.apply?.(result);
    } else if (read.stream) {
      stage = 'stream';
      result = await read.stream(response);
    }
    record(route === 'models' && result.providers?.length === 0 ? 'empty' : 'ok');
    return result;
  } catch (error) {
    if (error?.name === 'TimeoutError') stage = 'timeout';
    else if (error?.name === 'AbortError') stage = 'abort';
    else if (stage === 'parse' && error instanceof TypeError) stage = 'network';
    record(stage);
    throw error;
  } finally { clearTimeout(slow); }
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
