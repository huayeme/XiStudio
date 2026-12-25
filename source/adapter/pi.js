import { historyPage } from './history-page.js';
import { i18n } from '../interface/i18n/index.js';
import { constants } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { join } from 'node:path';
import { agentRuntime } from './runtime.js';

const { sdk, agentDir } = await agentRuntime();
const { getSupportedThinkingLevels } = await import('@earendil-works/pi-ai/compat');
const { createAgentSession, DefaultResourceLoader, SessionManager, ModelRuntime, SettingsManager } = sdk;

function settingsFor(cwd) {
  return SettingsManager.create(cwd, agentDir, { projectTrusted: false });
}

async function records(cwd) {
  return (await SessionManager.list(cwd)).filter(row => row.cwd === cwd);
}

export async function list(cwd) {
  return (await records(cwd)).map(row => ({
    id: row.id, title: row.name || row.firstMessage, updatedAt: row.modified.getTime(),
  }));
}

export function create(cwd, id) {
  return connect(cwd, SessionManager.create(cwd, undefined, { id }));
}

export async function open(cwd, id) {
  const row = (await records(cwd)).find(item => item.id === id);
  if (!row) return null;
  const manager = SessionManager.open(row.path);
  if (manager.getSessionId() !== id || manager.getCwd() !== cwd) return null;
  return connect(cwd, manager);
}

const attachmentEntry = 'xistudio.attachments';

async function originalImage(file) {
  const handle = await openFile(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== file.size || info.nlink !== 1) throw new Error(i18n.errors.sendFailed);
    return { type: 'image', mimeType: file.type, data: await handle.readFile('base64') };
  } finally { await handle.close(); }
}

const thinkingEntry = 'xistudio.thinking';

function output(content) {
  if (typeof content === 'string') return content;
  return (content ?? []).map(part => part.type === 'text' ? part.text : part.type === 'image' ? i18n.settings.image : '').join('\n');
}

function messages(branch, busy) {
  const tools = new Map();
  return branch.flatMap((entry, index) => {
    if (entry.type !== 'message') return [];
    const { role, timestamp, content, toolCallId, isError } = entry.message;
    if (role === 'user') {
      tools.clear();
      const previous = branch[index - 1];
      if (previous?.type === 'custom' && previous.customType === attachmentEntry) {
        const { text, attachments } = previous.data;
        return [{ role, timestamp, text, attachments }];
      }
      return [{ role, timestamp, text: output(content) }];
    }
    if (role === 'toolResult') {
      const tool = tools.get(toolCallId);
      if (tool) Object.assign(tool, { text: output(content), status: isError ? 'failed' : 'done' });
      tools.delete(toolCallId);
      return [];
    }
    if (role !== 'assistant') return [];
    return content.flatMap(part => {
      if (part.type === 'text' && part.text) return [{ role, text: part.text, timestamp }];
      if (part.type === 'thinking' && !part.redacted && part.thinking) {
        return [{ role: 'thinking', text: part.thinking, timestamp }];
      }
      if (part.type !== 'toolCall') return [];
      const tool = { role: 'tool', id: part.id, name: part.name, args: part.arguments,
        text: '', status: busy ? 'running' : 'stopped', timestamp };
      tools.set(part.id, tool);
      return [tool];
    });
  });
}

function activity(event) {
  const id = event.toolCallId;
  if (event.type === 'tool_execution_start') {
    return { type: 'tool', id, name: event.toolName, args: event.args, status: 'running', text: '' };
  }
  if (event.type === 'tool_execution_update' || event.type === 'tool_execution_end') {
    const status = event.type === 'tool_execution_update' ? 'running' : event.isError ? 'failed' : 'done';
    return { type: 'result', id, status, text: output((event.result ?? event.partialResult)?.content) };
  }
  if (event.type !== 'message_update') return;
  const part = event.assistantMessageEvent;
  if (part.type === 'thinking_delta' && !part.partial.content[part.contentIndex]?.redacted) {
    return { type: 'thinking', text: part.delta };
  }
}

export class InvalidThinkingLevel extends Error {}
export class ProviderAuthError extends Error {}

async function connect(cwd, manager) {
  const settingsManager = settingsFor(cwd);
  let instructions;
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    noContextFiles: true,
    systemPrompt: '',
    appendSystemPrompt: [],
    extensionFactories: [pi => {
      pi.on('context', (event, ctx) => {
        if (ctx.model?.input.includes('image')) return;
        for (const message of event.messages) {
          if (message.role === 'user' && Array.isArray(message.content)) {
            message.content = message.content.filter(part => part.type !== 'image');
          }
        }
      });
      pi.on('before_agent_start', ({ systemPromptOptions }) => {
        if (!instructions) return;
        if (instructions.system) systemPromptOptions.customPrompt = instructions.system;
        const extra = [instructions.project, instructions.session].filter(Boolean);
        if (extra.length) systemPromptOptions.appendSystemPrompt = extra.join('\n\n');
      });
    }],
  });
  await resourceLoader.reload();
  settingsManager.applyOverrides({ images: { autoResize: false } });
  const { session } = await createAgentSession({ cwd, agentDir, sessionManager: manager, settingsManager, resourceLoader });
  let thinking = manager.getBranch().findLast(entry => entry.type === 'custom' && entry.customType === thinkingEntry)?.data ?? 'auto';
  let run = null;
  return {
    id: session.sessionId,
    get model() { return ref(session.model); },
    get busy() { return run !== null || !session.isIdle; },
    get thinking() { return thinking; },
    history(options) {
      const branch = manager.getBranch();
      return options ? historyPage(branch, options, entries => messages(entries, this.busy)) : messages(branch, this.busy);
    },
    async send(text, onDelta, selection, prompts, files, level, onActivity) {
      instructions = prompts;
      run = 'sending';
      let reason, rejected, unsubscribe, earlyAbort;
      try {
        if (selection && (session.model?.provider !== selection.provider || session.model?.id !== selection.id)) {
          const model = session.modelRuntime.getModel(selection.provider, selection.id);
          if (!model) throw new Error(i18n.errors.unknownModel);
          await session.setModel(model, { persist: false });
        }
        const model = session.model;
        const available = session.getAvailableThinkingLevels();
        const selected = level ?? (available.includes(thinking) ? thinking : 'auto');
        if (selected !== 'auto' && !available.includes(selected)) throw new InvalidThinkingLevel();
        const defaultLevel = model && settingsManager.getModelThinkingLevel(model.provider, model.id);
        session.setThinkingLevel(selected === 'auto' ? defaultLevel ?? settingsManager.getDefaultThinkingLevel() ?? 'medium' : selected);
        if (thinking !== selected) {
          manager.appendCustomEntry(thinkingEntry, selected);
          thinking = selected;
        }
        const images = [];
        let metadata;
        let input = text;
        if (files.length) {
          const attachments = files.map(({ token, name, type, size }) => ({ token, name, type, size }));
          metadata = { text, attachments };
          input = [text, i18n.agent.attachments(files.map(file => JSON.stringify(file.path)).join('\n'))].filter(Boolean).join('\n\n');
          if (session.model?.input.includes('image') && !settingsManager.getBlockImages()) {
            for (const file of files) if (file.type) images.push(await originalImage(file));
          }
          if (!manager.getBranch().some(entry => entry.type === 'message' && entry.message.role === 'user')) {
            manager.appendSessionInfo((text.trim() || files[0].name).slice(0, 64));
          }
        }
        unsubscribe = session.subscribe(event => {
          if (metadata && event.type === 'message_end' && event.message.role === 'user') {
            manager.appendCustomEntry(attachmentEntry, metadata);
            metadata = undefined;
          }
          if (event.type === 'message_end' && event.message.role === 'assistant') {
            reason = event.message.stopReason;
            rejected = reason === 'error' && /^(?:HTTP\s+)?401\b/i.test(event.message.errorMessage ?? '');
          }
          if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
            onDelta(event.assistantMessageEvent.delta);
          } else {
            const update = activity(event);
            if (update) onActivity(update);
          }
        });
        await session.prompt(input, {
          images: images.length ? images : undefined,
          expandPromptTemplates: !files.length,
          preflightResult(result) {
            if (result === 'started' && run === 'stopping') {
              earlyAbort = session.abort().then(() => true, () => false);
            }
          },
        });
        if (earlyAbort && !(await earlyAbort)) throw new Error(i18n.errors.abortFailed);
        if (rejected) throw new ProviderAuthError();
        if (reason === 'error') throw new Error(i18n.errors.generationFailed);
        if (run === 'stopping' || reason === 'aborted') return 'stopped';
        return reason === 'length' ? 'truncated' : 'done';
      } finally {
        instructions = undefined;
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

function ref(model) {
  return model ? { provider: model.provider, id: model.id } : null;
}

async function withRuntime(action, builtin = false) {
  const runtime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: builtin ? null : join(agentDir, 'models.json'),
    refreshOnCreate: !builtin,
  });
  try { return await action(runtime); }
  finally { await runtime.dispose(); }
}

export function availableModels() {
  return withRuntime(runtime => runtime.getAvailableSnapshot().map(ref));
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
        thinking: !!m.reasoning, levels: getSupportedThinkingLevels(m), image: m.input.includes('image'),
        enabled: available.has(JSON.stringify([p.id, m.id])),
      }));
      const connected = !!cwd && (runtime.hasConfiguredAuth(p.id) || models.some(m => m.enabled));
      const authMode = stored.get(p.id) === 'oauth' ? 'oauth' :
        stored.has(p.id) || supports.includes('apikey') ? 'apikey' : supports[0];
      return { id: p.id, name: p.name || p.id, supports, connected, authMode,
        removable: stored.has(p.id), models };
    });
    const settings = cwd && settingsFor(cwd);
    const provider = settings?.getDefaultProvider();
    const id = settings?.getDefaultModel();
    const defaultModel = provider && id ? ref(runtime.getModel(provider, id)) : null;
    return { providers, defaultModel, readOnly: !cwd };
  }, !cwd);
}

export function login(provider, method, interaction) {
  return withRuntime(async runtime => {
    const type = method === 'oauth' ? 'oauth' : 'api_key';
    const auth = runtime.getProvider(provider)?.auth;
    if (!(method === 'oauth' ? auth?.oauth : auth?.apiKey)?.login) return false;
    const stored = (await runtime.listCredentials()).find(c => c.providerId === provider);
    if (stored && stored.type !== type) return false;
    await runtime.login(provider, type, {
      signal: interaction.signal,
      async prompt(q) {
        const choices = q.options?.map(({ id, label, description }) => ({ id, label, description }));
        const signal = AbortSignal.any([interaction.signal, q.signal].filter(Boolean));
        const answer = await interaction.ask({
          label: q.message, hint: q.placeholder, choices, secret: q.type === 'secret' || q.type === 'manual_code',
        }, signal);
        signal.throwIfAborted();
        if (typeof answer !== 'string' || (choices && !choices.some(c => c.id === answer)) ||
            (q.type === 'secret' && !answer.trim()) ||
            (type === 'api_key' && (/^[!$]/.test(answer.trim()) || /[\r\n]/.test(answer)))) {
          throw new Error(i18n.errors.invalidLogin);
        }
        return answer.trim();
      },
      notify(event) {
        if (event.type === 'device_code') {
          interaction.show({ url: event.verificationUriComplete || event.verificationUri, code: event.userCode });
        } else if (event.type === 'auth_url') {
          interaction.show({ url: event.url, text: event.instructions });
        } else {
          interaction.show({ text: event.message });
          for (const link of event.links ?? []) interaction.show({ url: link.url, text: link.label });
        }
      },
    });
    return true;
  });
}

export function logout(provider, keyOnly = false) {
  return withRuntime(async runtime => {
    const entry = (await runtime.listCredentials()).find(c => c.providerId === provider);
    if (!entry || (keyOnly && entry.type !== 'api_key')) return false;
    await runtime.logout(provider);
    return true;
  });
}

export function setDefault(cwd, model) {
  return withRuntime(async runtime => {
    if (!runtime.getAvailableSnapshot().some(m => m.provider === model.provider && m.id === model.id)) return false;
    const settings = settingsFor(cwd);
    settings.setDefaultModelAndProvider(model.provider, model.id);
    await settings.flush();
    if (settings.drainErrors().length) throw new Error(i18n.errors.settingsFailed);
    return true;
  });
}
