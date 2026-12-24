import { createAgentSession, SessionManager } from '@earendil-works/pi-coding-agent';

async function records(cwd) {
  return (await SessionManager.list(cwd)).filter(row => row.cwd === cwd);
}

export async function list(cwd) {
  return (await records(cwd)).map(row => ({
    id: row.id, title: row.name || row.firstMessage, updatedAt: row.modified.getTime(),
  }));
}

export function create(cwd) {
  return connect(cwd, SessionManager.create(cwd));
}

export async function open(cwd, id) {
  const row = (await records(cwd)).find(item => item.id === id);
  if (!row) return null;
  const manager = SessionManager.open(row.path);
  if (manager.getSessionId() !== id || manager.getCwd() !== cwd) return null;
  return connect(cwd, manager);
}

function messages(manager) {
  return manager.getBranch().flatMap(entry => {
    if (entry.type !== 'message') return [];
    const { role, timestamp, content } = entry.message;
    if (role !== 'user' && role !== 'assistant') return [];
    const text = typeof content === 'string' ? content :
      content.filter(part => part.type === 'text').map(part => part.text).join('');
    return text ? [{ role, text, timestamp }] : [];
  });
}

async function connect(cwd, manager) {
  const { session } = await createAgentSession({ cwd, sessionManager: manager });
  // Pi is still idle during asynchronous prompt validation. Reserve that gap too.
  let run = null;
  return {
    id: session.sessionId,
    get busy() { return run !== null || !session.isIdle; },
    history: () => messages(manager),
    async send(text, onDelta) {
      run = 'sending';
      let reason, unsubscribe, earlyAbort;
      try {
        unsubscribe = session.subscribe(event => {
          if (event.type === 'message_end' && event.message.role === 'assistant') {
            reason = event.message.stopReason;
          }
          if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
            onDelta(event.assistantMessageEvent.delta);
          }
        });
        await session.prompt(text, {
          preflightResult(result) {
            if (result === 'started' && run === 'stopping') {
              // abort waits for idle; never await it inside a startup callback.
              earlyAbort = session.abort().then(() => true, () => false);
            }
          },
        });
        if (earlyAbort && !(await earlyAbort)) throw new Error('Abort failed');
        if (reason === 'error') throw new Error('Generation failed');
        if (run === 'stopping' || reason === 'aborted') return 'stopped';
        return reason === 'length' ? 'truncated' : 'done';
      } finally {
        run = null;
        unsubscribe?.();
      }
    },
    async stop() {
      if (run) run = 'stopping';
      if (!session.isIdle) await session.abort();
    },
    close() {
      session.dispose();
      return session.modelRuntime.dispose();
    },
  };
}
