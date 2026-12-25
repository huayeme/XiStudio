import { body, json } from './http.js';

export function validPrompt(value) {
  return typeof value?.enabled === 'boolean' && typeof value.body === 'string' &&
    Object.keys(value).length === 2 && value.body.length <= 100000 && value.body.isWellFormed() && !value.body.includes('\0');
}

export function createPrompts(database, workspace, hasChat) {
  database.exec(`CREATE TABLE IF NOT EXISTS prompts (
    workspace TEXT NOT NULL,
    chat TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
    body TEXT NOT NULL,
    PRIMARY KEY (workspace, chat)
  ) STRICT`);
  const read = database.prepare('SELECT enabled, body FROM prompts WHERE workspace = ? AND chat = ?');
  const write = database.prepare(`INSERT INTO prompts(workspace, chat, enabled, body) VALUES (?, ?, ?, ?)
    ON CONFLICT(workspace, chat) DO UPDATE SET enabled = excluded.enabled, body = excluded.body`);

  function get(dir, id) {
    const row = read.get(dir, id);
    return row ? { enabled: !!row.enabled, body: row.body } : { enabled: true, body: '' };
  }

  function active(dir, id) {
    const prompt = get(dir, id);
    return prompt.enabled && prompt.body.trim() ? prompt.body : '';
  }

  function context(id) {
    return { system: active('', ''), project: active(workspace, ''), session: id ? active(workspace, id) : '' };
  }

  return {
    forCall: context,
    forSend(id, initial) {
      if (initial) write.run(workspace, id, Number(initial.enabled), initial.body);
      return context(id);
    },
    async handle(req, res, params) {
      const scope = params.get('scope');
      const id = params.get('id');
      const validTarget = scope === 'session' ? id && params.size === 2 : params.size === 1 && ['system', 'project'].includes(scope);
      if (!validTarget) {
        return json(res, 400, { code: 'INVALID_INPUT' });
      }
      if (id && !await hasChat(id)) return json(res, 404, { code: 'NOT_FOUND' });
      const dir = scope === 'system' ? '' : workspace;
      if (req.method === 'POST') {
        const prompt = await body(req);
        if (!validPrompt(prompt)) return json(res, 400, { code: 'INVALID_INPUT' });
        write.run(dir, id ?? '', Number(prompt.enabled), prompt.body);
      } else if (req.method !== 'GET') return json(res, 405, { code: 'INVALID_INPUT' });
      return json(res, 200, get(dir, id ?? ''));
    },
  };
}
