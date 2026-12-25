import { i18n } from '../../interface/i18n/index.js';
import { workspaceEntries } from './workspace.js';

export const archiveEntry = { catId: 'privacy', page: 'archive', title: i18n.settings.archived, detail: i18n.settings.privacy };
export const importEntry = { catId: 'privacy', title: i18n.settings.importChat, detail: i18n.settings.privacy };
export const systemPromptEntry = { catId: 'models', page: 'systemPrompt', title: i18n.prompts.system, detail: i18n.settings.models };
function settingRows(catId, section, titles) {
  return titles.map(title => ({ catId, title, section, detail: section }));
}
export const searchableSettings = [
  { catId: 'general', title: i18n.settings.profile, detail: i18n.settings.general },
  ...settingRows('general', i18n.settings.profile, [i18n.settings.avatar, i18n.settings.displayName]),
  ...settingRows('appearance', i18n.settings.reading, [i18n.settings.theme, i18n.settings.greeting, i18n.settings.showThinking, i18n.settings.toolDetails]),
  ...settingRows('models', i18n.settings.defaultModel, [i18n.settings.defaultProvider, i18n.settings.defaultModel, i18n.settings.defaultThinking]),
  systemPromptEntry,
  { catId: 'models', title: i18n.settings.compression, detail: i18n.settings.models },
  ...settingRows('models', i18n.settings.compression, [i18n.settings.autoCompress, i18n.settings.reserveTokens, i18n.settings.keepTokens]),
  { catId: 'models', title: i18n.settings.provider, detail: i18n.settings.models },
  ...settingRows('voice', i18n.voice.service, [i18n.chat.voice, i18n.voice.service, i18n.providers.apiKey]),
  ...settingRows('voice', i18n.call.title, [i18n.call.title, i18n.call.model, i18n.call.voice, i18n.liveCall.eagerness, i18n.call.sample, i18n.agentCall.mode, i18n.agentCall.provider, i18n.agentCall.model]),
  ...settingRows('voice', i18n.voice.modes, [i18n.voice.modes, i18n.voice.file, i18n.voice.live]),
  ...workspaceEntries,
  archiveEntry,
  importEntry,
  ...settingRows('security', i18n.security.sessions, [i18n.security.duration, i18n.security.current, i18n.security.logout]),
  { catId: 'security', title: i18n.security.change, detail: i18n.security.title },
  { catId: 'advanced', title: i18n.settings.thinkingBudget, detail: i18n.settings.advanced },
  ...settingRows('advanced', i18n.settings.thinkingBudget, [i18n.settings.minimal, i18n.chat.low, i18n.chat.medium, i18n.chat.high]),
  { catId: 'advanced', title: i18n.settings.connection, detail: i18n.settings.advanced },
  ...settingRows('advanced', i18n.settings.connection, [i18n.settings.transport, i18n.settings.warmup]),
  { catId: 'advanced', title: i18n.settings.retryTimeout, detail: i18n.settings.advanced },
  ...settingRows('advanced', i18n.settings.retryTimeout, [i18n.settings.autoRetry, i18n.settings.retries, i18n.settings.retryDelay, i18n.settings.idleTimeout]),
];
