import { createAgentSession, SessionManager, ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent';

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
    get model() { return ref(session.model); },
    get busy() { return run !== null || !session.isIdle; },
    history: () => messages(manager),
    async send(text, onDelta, selection) {
      run = 'sending';
      let reason, unsubscribe, earlyAbort;
      try {
        if (selection && (session.model?.provider !== selection.provider || session.model?.id !== selection.id)) {
          const model = session.modelRuntime.getModel(selection.provider, selection.id);
          if (!model) throw new Error('Unknown model');
          await session.setModel(model, { persist: false });
        }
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

// Only public display fields cross the boundary. Raw providers may contain headers and keys.
function ref(model) {
  return model ? { provider: model.provider, id: model.id } : null;
}

async function withRuntime(action, builtin = false) {
  const runtime = await ModelRuntime.create(builtin ? { modelsPath: null, refreshOnCreate: false } : {});
  try { return await action(runtime); }
  finally { await runtime.dispose(); }
}

export function catalog(cwd) {
  return withRuntime(async runtime => {
    const available = new Set(cwd ? runtime.getAvailableSnapshot().map(m => JSON.stringify([m.provider, m.id])) : []);
    const stored = new Map(cwd ? (await runtime.listCredentials()).map(c => [c.providerId, c.type]) : []);
    const providers = runtime.getProviders().map(p => {
      const supports = [];
      if (p.auth?.oauth) supports.push('oauth');
      if (p.auth?.apiKey?.login) supports.push('apikey');
      const models = runtime.getModels(p.id).map(m => ({
        id: m.id, name: m.name || m.id, contextWindow: m.contextWindow, maxTokens: m.maxTokens,
        thinking: !!m.reasoning, image: m.input.includes('image'),
        enabled: available.has(JSON.stringify([p.id, m.id])),
      }));
      const connected = !!cwd && (runtime.hasConfiguredAuth(p.id) || models.some(m => m.enabled));
      const authMode = stored.get(p.id) === 'oauth' ? 'oauth' :
        stored.has(p.id) || supports.includes('apikey') ? 'apikey' : supports[0];
      return { id: p.id, name: p.name || p.id, supports, connected, authMode,
        removable: stored.get(p.id) === 'api_key', models };
    });
    const settings = cwd && SettingsManager.create(cwd);
    const provider = settings?.getDefaultProvider();
    const id = settings?.getDefaultModel();
    const defaultModel = provider && id ? ref(runtime.getModel(provider, id)) : null;
    return { providers, defaultModel, readOnly: !cwd };
  }, !cwd);
}

export function providerKey(provider, key) {
  return withRuntime(async runtime => {
    const type = (await runtime.listCredentials()).find(c => c.providerId === provider)?.type;
    if (key === null) {
      if (type !== 'api_key') return false;
      await runtime.logout(provider);
    } else {
      if (type === 'oauth' || !runtime.getProvider(provider)?.auth?.apiKey?.login) return false;
      let supplied = false;
      await runtime.login(provider, 'api_key', {
        async prompt(question) {
          if (supplied || question.type !== 'secret') throw new Error('Interactive login required');
          supplied = true;
          return key;
        },
        notify() {},
      });
    }
    return true;
  });
}

export function setDefault(cwd, model) {
  return withRuntime(async runtime => {
    if (!runtime.getAvailableSnapshot().some(m => m.provider === model.provider && m.id === model.id)) return false;
    const settings = SettingsManager.create(cwd);
    settings.setDefaultModelAndProvider(model.provider, model.id);
    await settings.flush();
    if (settings.drainErrors().length) throw new Error('Settings write failed');
    return true;
  });
}
