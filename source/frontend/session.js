let csrfToken;
let authenticated = false;

function lock() {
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
  const response = await fetch('../api/' + path, data && {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const { code } = await response.json();
    if (authenticated && (code === 'UNAUTHORIZED' || code === 'FORBIDDEN')) lock();
    throw new Error(code);
  }
  return response;
}
