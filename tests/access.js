import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createSite } from '../source/backend/server.js';

export function browser(base, initialCookie = '') {
  const client = globalThis.fetch;
  let cookie = initialCookie;
  let csrfToken;
  async function request(path, data, headers = {}) {
    const response = await client(base + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        ...(cookie && { cookie }),
        ...(data !== undefined && { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken || '' }),
        ...headers,
      },
      body: Buffer.isBuffer(data) ? data : JSON.stringify(data),
    });
    const issued = response.headers.get('set-cookie');
    if (issued) cookie = issued.split(';')[0];
    return response;
  }
  async function state() {
    const response = await request('/api/me');
    assert.equal(response.status, 200);
    const info = await response.json();
    csrfToken = info.csrfToken;
    return info;
  }
  return { request, state, get cookie() { return cookie; } };
}

export async function launch(t, config) {
  const site = await createSite(config);
  let code;
  site.once('setupCode', value => { code = value; });
  await new Promise((resolve, reject) => site.once('error', reject).listen(0, '127.0.0.1', resolve));
  const close = async () => {
    if (!site.listening) return;
    await new Promise(resolve => { site.close(resolve); site.closeAllConnections(); });
  };
  t.after(close);
  const base = `http://127.0.0.1:${site.address().port}`;
  return { base, code, close };
}

export async function signedIn(t, config) {
  const { base, code } = await launch(t, config);
  const client = browser(base);
  await client.state();
  const password = randomBytes(24).toString('base64url');
  assert.equal((await client.request('/api/setup', { code, password })).status, 201);
  assert.ok((await client.state()).authenticated);
  return client.request;
}
