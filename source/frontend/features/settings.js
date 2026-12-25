import { i18n } from '../../interface/i18n/index.js';
import { applyTheme, encodeAvatar } from '../preferences.js';
import { openLogin } from './login.js';
import { catalog, logout, saveDefault } from '../chat.js';
import { unavailable } from '../unavailable.js';
import {
  closeMenu,
  createActionBar,
  createButton,
  createEmptyState,
  createField,
  createFormSection,
  createIconButton,
  createNavigationModal,
  createPasswordInput,
  createSearchInput,
  createSegmented,
  createSelect,
  createSettingRow,
  createSwitch,
  createSwitchRow,
  el,
  iconEl,
  openConfirmDialog,
  setFormActions,
  showToast,
  trapModalTab,
} from '../../interface/components/index.js';
import { renderVoiceSettings } from './voice-settings.js';
import { openPromptPage } from './prompts.js';
import { searchableSettings, archiveEntry, systemPromptEntry } from './settings-index.js';
const keyLabels = { 'amazon-bedrock': i18n.settings.awsCredentials, 'google-vertex': i18n.settings.googleCredentials, 'github-copilot': i18n.providers.token, huggingface: i18n.providers.token };

export function createSettings({
  app, mobile, workspaces, syncModel, preferences,
  syncProfile, syncAppearance, confirmDiscardChanges, renderPrivacy, showHistory, confirmLogout,
}) {
  const { profile: profileState, appearance } = preferences;
  let returnToChat = false;
  let avatarBusy = false;

  async function changeAppearance(key, value) {
    const saving = preferences.update('appearance', key, value);
    if (key === 'theme') applyTheme(value);
    else syncAppearance();
    if (!await saving) {
      applyTheme(appearance.theme);
      syncAppearance();
      if (settingsModal.getActive() === 'appearance') settingsModal.refresh();
      showToast(i18n.settings.saveFailed, 'error');
    }
  }

  async function changeAvatar(file) {
    if (avatarBusy) return;
    avatarBusy = true;
    try {
      const image = file && await encodeAvatar(file).catch(() => null);
      if (file && !image) return showToast(i18n.settings.invalidAvatar, 'error');
      await preferences.setAvatar(image);
      syncProfile();
    } catch {
      showToast(i18n.settings.avatarFailed, 'error');
    } finally {
      avatarBusy = false;
      const active = settingsModal.getActive();
      if (!active || active === 'general') settingsModal.refresh();
    }
  }

  function revealSetting({ section, title }) {
    const pane = settingsModal.root.querySelector('.ui-modal-subpage:not([hidden]) .ui-modal-subpage-body')
      || settingsModal.root.querySelector('.ui-settings-content');
    const heading = [...pane.querySelectorAll('.ui-section-title')].find(el => el.textContent === (section || title));
    const group = heading?.closest('.ui-section');
    const labels = (group || pane).querySelectorAll('.ui-row-label, .ui-btn-label');
    const match = [...labels].find(el => el.textContent === title);
    const target = match?.closest('.ui-row') || match || heading;
    target?.scrollIntoView({ block: 'center', container: 'nearest' });
  }

  const stage = el('div', 'ui-backdrop ui-settings');
  let settingsTrigger, stopTracking;
  if (mobile) stage.classList.add('xs-mobile-settings');

  function closeSettings() {
    document.body.removeEventListener('keydown', onSettingsKey);
    stage.remove();
    stopTracking?.(returnToChat);
    returnToChat = false;
    app.inert = false;
    if (settingsTrigger?.isConnected) settingsTrigger.focus({ preventScroll: true });
  }

  function onSettingsKey(event) {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === 'Tab') {
      const modal = settingsModal.root;
      if (!stage.contains(event.target) && event.target !== document.body && !event.target.closest('.ui-menu')) return;
      closeMenu({ restoreFocus: true });
      trapModalTab(event, modal);
      return;
    }
    if (event.key !== 'Escape') return;
    if (document.querySelector('.ui-menu') || (event.target !== document.body && !stage.contains(event.target))) return;
    event.preventDefault();
    event.stopPropagation();
    settingsModal.escape();
  }

  const API_PROTOCOLS = [
    { value: 'openai-completions', label: i18n.providers.completions },
    { value: 'openai-responses', label: i18n.providers.responses },
    { value: 'anthropic-messages', label: i18n.providers.messages },
    { value: 'google-generative-ai', label: i18n.providers.googleGemini },
    { value: 'mistral-conversations', label: i18n.providers.mistral },
    { value: 'azure-openai-responses', label: i18n.providers.azure },
    { value: 'bedrock-converse-stream', label: i18n.providers.bedrock },
    { value: 'google-vertex', label: i18n.providers.vertex },
  ];

  function formatContextWindow(tokens) {
    const n = Number(tokens);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n >= 1000000) return i18n.models.millions(Number((n / 1000000).toFixed(1)));
    if (n >= 1000) return i18n.models.thousands(Math.round(n / 1000));
    return String(n);
  }

  function modelRowOptions(m) {
    const ctx = formatContextWindow(m.contextWindow);
    const list = [];
    if (ctx) list.push(ctx);
    list.push(i18n.settings.text);
    if (m.image) list.push(i18n.settings.image);
    if (m.thinking) list.push(i18n.settings.thinking);
    return {
      description: m.name && m.name !== m.id ? m.id : '',
      badges: list,
      badgesBelow: !!mobile,
    };
  }

  let providersState = [];
  let readOnly = true;
  let catalogState = 'loading';
  let savedDefault;
  function applyCatalog(data) {
    catalogState = 'ready';
    savedDefault = data.defaultModel;
    providersState = data.providers;
    readOnly = data.readOnly;
    defaultModelState.provider = data.defaultModel?.provider ?? '';
    defaultModelState.model = data.defaultModel?.id ?? '';
    syncModel();
  }
  async function loadCatalog() {
    try {
      await catalog(applyCatalog);
    } catch {
      catalogState = 'error';
      syncModel();
    }
    if (settingsModal.getActive() === 'models') settingsModal.refresh();
  }
  const THINKING_LEVEL_OPTIONS = [
    { value: 'auto', label: i18n.settings.modelDefault },
    { value: 'off', label: i18n.chat.close },
    { value: 'minimal', label: i18n.settings.minimal },
    { value: 'low', label: i18n.chat.low },
    { value: 'medium', label: i18n.chat.medium },
    { value: 'high', label: i18n.chat.high },
    { value: 'xhigh', label: i18n.chat.extraHigh },
    { value: 'max', label: i18n.settings.maximum },
  ];

  const defaultModelState = {
    provider: '',
    model: '',
    thinking: 'auto',
  };

  const hiddenModels = new Map();
  const enabledModels = provider => provider.models.filter(model => model.enabled && !hiddenModels.get(provider.id)?.has(model.id));

  const modelGroups = () => providersState.filter(p => p.connected).map(p => ({
    label: p.name,
    items: enabledModels(p).map(m => ({
      value: p.id + '/' + m.id,
      levels: m.thinking ? THINKING_LEVEL_OPTIONS.filter(option => m.levels.includes(option.value)) : [],
      label: m.name || m.id, ref: { provider: p.id, id: m.id },
    })),
  })).filter(group => group.items.length);
  function composerModel(selection) {
    if (catalogState === 'loading') return { label: i18n.chat.loading, hint: i18n.custom.loading };
    if (catalogState === 'error') return { label: i18n.custom.reload, hint: i18n.chat.catalogFailed };
    const groups = modelGroups();
    if (!groups.length) return { label: i18n.chat.configureModel, hint: i18n.errors.noModel };
    const selected = selection ?? savedDefault;
    const choice = selected && groups.flatMap(group => group.items).find(item =>
      item.ref.provider === selected.provider && item.ref.id === selected.id);
    return { groups, choice, label: choice?.label || i18n.chat.selectModel,
      hint: choice ? '' : selection ? i18n.errors.modelUnavailable : i18n.chat.chooseBeforeSend };
  }

  const compactionState = {
    enabled: true,
    reserveTokens: 16384,
    keepRecentTokens: 20000,
  };

  const advancedDefaults = () => ({
    budgets: { minimal: 1024, low: 2048, medium: 8192, high: 16384 },
    transport: 'auto',
    cacheWarming: 'off',
    retryEnabled: true,
    maxRetries: 3,
    baseDelayMs: 1000,
    httpIdleTimeoutMs: 120000,
  });
  const advancedState = advancedDefaults();
  let rootDirty;

  const settingsModal = createNavigationModal({
    title: i18n.chat.systemSettings,
    active: 'general',
    searchable: true,
    searchPlaceholder: mobile ? i18n.settings.searchSettings : i18n.settings.search,
    categories: [
      { id: 'general', label: i18n.settings.general, icon: 'sliders', renderProfile(button) {
        const avatar = el('span', 'xs-avatar');
        syncProfile(avatar);
        avatar.ariaHidden = 'true';
        const text = el('span', 'xs-profile-text');
        text.append(el('span', 't-heading', profileState.displayName), el('span', 't-caption', this.label));
        button.append(avatar, text);
      } },
      { id: 'appearance', label: i18n.settings.appearance, icon: 'palette', dividerBefore: true },
      { id: 'models', label: i18n.settings.models, icon: 'cpu' },
      { id: 'voice', label: i18n.chat.voice, icon: 'mic' },
      { id: 'workspace', label: i18n.settings.workspace, icon: 'folder' },
      { id: 'privacy', label: i18n.settings.privacy, icon: 'database' },
      { id: 'security', label: i18n.security.title, icon: 'shield' },
      { id: 'advanced', label: i18n.settings.advanced, icon: 'wrench', dividerBefore: true },
    ].map(category => {
      const entries = searchableSettings.filter(item => item.catId === category.id);
      return {
        ...category,
        matches: query => entries.some(item => item.title.toLowerCase().includes(query)),
        onSearch(query) {
          const hit = entries.find(item => item.title.toLowerCase() === query)
            || entries.find(item => item.title.toLowerCase().includes(query));
          if (hit) revealSetting(hit);
        },
      };
    }),
    isDirty: () => rootDirty?.(),
    confirmDiscard: confirmDiscardChanges,
    onClose: closeSettings,
    renderContent(content, catId) {
      rootDirty = null;

      if (catId === 'voice') {
        rootDirty = renderVoiceSettings(content, preferences.voice);
        return;
      }
      if (catId === 'general') {
        const s1 = createFormSection(i18n.settings.profile);
        const avatarEl = el('span', 'xs-avatar');
        syncProfile(avatarEl);
        const pickAvatarBtn = createButton(i18n.settings.change, {
          onClick() {
            const picker = el('input');
            picker.type = 'file';
            picker.accept = 'image/*';
            picker.onchange = () => {
              const file = picker.files[0];
              if (file) changeAvatar(file);
            };
            picker.click();
          },
        });
        const clearAvatarBtn = profileState.avatar
          ? createButton(i18n.settings.clear, {
              variant: 'destructive',
              onClick: () => openConfirmDialog({
                title: i18n.settings.avatarTitle, description: i18n.settings.avatarText,
                onConfirm: () => changeAvatar(null),
              }),
            })
          : null;
        const avatarControls = [avatarEl, pickAvatarBtn, clearAvatarBtn].filter(Boolean);

        const nameInput = el('input', 'ui-input');
        nameInput.classList.add('xs-profile-name');
        nameInput.value = profileState.displayName;
        nameInput.maxLength = 128;
        nameInput.onkeydown = event => {
          if (event.key === 'Enter' && !event.isComposing) nameInput.blur();
        };
        nameInput.onchange = async () => {
          const name = nameInput.value.trim() || i18n.chat.user;
          nameInput.value = name;
          if (name === profileState.displayName) return;
          const saving = preferences.update('profile', 'displayName', name);
          syncProfile(avatarEl);
          if (await saving) showToast(i18n.settings.nameUpdated);
          else {
            syncProfile(avatarEl);
            if (!settingsModal.getActive() || settingsModal.getActive() === 'general') settingsModal.refresh();
            showToast(i18n.settings.saveFailed, 'error');
          }
        };

        s1.append(
          createSettingRow(i18n.settings.avatar, avatarControls),
          createSettingRow(i18n.settings.displayName, nameInput),
        );
        content.append(s1);
      } else if (catId === 'appearance') {
        const s = createFormSection(i18n.settings.reading);
        s.classList.add('xs-appearance-section');
        const settingsThemeOpt = createSegmented({
          value: appearance.theme,
          options: [
            { value: 'system', label: i18n.settings.system },
            { value: 'light', label: i18n.settings.light },
            { value: 'dark', label: i18n.settings.dark },
          ],
          onChange: value => changeAppearance('theme', value),
        });
        const greetRow = createSwitchRow(i18n.settings.greeting, {
          checked: appearance.greeting,
          onChange: value => changeAppearance('greeting', value),
        });
        const thinkRow = createSwitchRow(i18n.settings.showThinking, {
          checked: appearance.thinking,
          onChange: value => changeAppearance('thinking', value),
        });
        const toolOpt = createSegmented({
          value: appearance.tools,
          options: [
            { value: 'expanded', label: i18n.settings.expanded },
            { value: 'collapsed', label: i18n.settings.collapsed },
          ],
          onChange: value => changeAppearance('tools', value),
        });
        s.append(
          createSettingRow(i18n.settings.theme, settingsThemeOpt.root),
          greetRow.root,
          thinkRow.root,
          createSettingRow(i18n.settings.toolDetails, toolOpt.root),
        );
        content.append(s);
      } else if (catId === 'models') {
        renderModelsPane(content);
      } else if (catId === 'workspace') {
        workspaces.render(content, settingsModal);
      } else if (catId === 'privacy') {
        renderPrivacy(content);
      } else if (catId === 'security') {
        const login = createFormSection(i18n.security.sessions);
        const password = createFormSection(i18n.security.change);
        const duration = createSelect({
          value: '7',
          options: [7, 30, 90].map(n => ({ value: String(n), label: i18n.security.days(n) }))
            .concat({ value: 'forever', label: i18n.security.forever }),
        });
        duration.root.disabled = true;
        const oldPw = createPasswordInput({ placeholder: i18n.security.enterOld });
        const oldPwField = createField(oldPw.root);
        const newPw = createPasswordInput({ placeholder: i18n.security.enterNew });
        const newPwField = createField(newPw.root);
        const confirmPw = createPasswordInput({ placeholder: i18n.security.enterConfirm });
        const confirmField = createField(confirmPw.root);
        for (const field of [oldPw, newPw, confirmPw]) {
          field.input.disabled = true;
          field.root.querySelector('button').disabled = true;
        }
        const logout = createButton(i18n.security.logout, { onClick: confirmLogout });
        duration.root.classList.add('xs-login-duration');
        login.append(
          createSettingRow(i18n.security.duration, duration.root),
          createSettingRow(i18n.security.current, logout),
        );
        password.append(
          createSettingRow(i18n.security.oldPassword, oldPwField.root),
          createSettingRow(i18n.security.newPassword, newPwField.root),
          createSettingRow(i18n.security.confirm, confirmField.root),
        );
        const updatePassword = createButton(i18n.security.update, { variant: 'submit', disabled: true });
        content.append(login, password);
        if (mobile) setFormActions(content, { submit: updatePassword });
        else password.append(createActionBar({ right: updatePassword }));
      } else if (catId === 'advanced') {
        renderAdvancedPane(content);
      }
    },
  });

  function normalizeHeaders(headers) {
    return headers
      .map(({ key, value }) => ({ key: key.trim(), value: value.trim() }))
      .filter(({ key, value }) => key || value);
  }

  function createHeadersSection(headers) {
    const fields = new Map();
    const onClick = () => appendBlankRow().focus();
    const add = mobile
      ? createIconButton('plus', { label: i18n.providers.addRow, onClick })
      : createButton(i18n.providers.addRow, { icon: 'plus', onClick });
    const root = createFormSection(i18n.providers.headers, { actions: add });

    function appendBlankRow() {
      const header = { key: '', value: '' };
      headers.push(header);
      return appendRow(header);
    }

    function appendRow(header) {
      const row = el('div', 'ui-kv-row');
      function inputFor(key, label, placeholder) {
        const input = el('input', 'ui-input');
        input.ariaLabel = label;
        input.placeholder = placeholder;
        input.value = header[key];
        const field = createField(input);
        input.oninput = () => {
          header[key] = input.value;
          keyField.setError('');
          valueField.setError('');
        };
        row.append(field.root);
        return { input, setError: field.setError, fail: field.fail };
      }
      const keyField = inputFor('key', i18n.providers.headerName, i18n.providers.nameExample);
      const valueField = inputFor('value', i18n.providers.headerValue, i18n.providers.value);
      fields.set(header, { key: keyField, value: valueField });
      row.append(createIconButton('trash', {
        label: i18n.providers.removeHeader,
        onClick() {
          headers.splice(headers.indexOf(header), 1);
          fields.delete(header);
          row.remove();
          if (!headers.length) appendBlankRow().focus();
        },
      }));
      root.append(row);
      return keyField.input;
    }

    if (headers.length) headers.forEach(appendRow);
    else appendBlankRow();

    function validate() {
      for (const [header, { key, value }] of fields) {
        const hasKey = Boolean(header.key.trim());
        const hasValue = Boolean(header.value.trim());
        if (hasKey === hasValue) continue;
        const missing = hasKey ? value : key;
        missing.fail(hasKey ? i18n.providers.valueRequired : i18n.providers.nameRequired);
        return false;
      }
      return true;
    }

    return { root, validate };
  }

  function openOfficialProviderSubpage(providerId, { fromPicker = false, onBack } = {}) {
    const provider = providersState.find(p => p.id === providerId);
    if (!provider) return;

    const selected = id => !hiddenModels.get(providerId)?.has(id);
    const draft = {
      authMode: provider.authMode,
      apiKey: '',
      baseUrl: '',
      headers: (provider.headers || []).map(h => ({ ...h })),
      models: provider.models.map(m => ({ ...m, enabled: selected(m.id) })),
    };
    let modelQuery = '';
    let busy = false;
    let active;
    const changedOptions = () => !!draft.baseUrl.trim() || normalizeHeaders(draft.headers).length > 0;
    const modelsChanged = () => draft.models.some(m => m.enabled !== selected(m.id));
    const isDirty = () => modelsChanged() ||
      draft.authMode !== provider.authMode || (draft.authMode === 'apikey' && (!!draft.apiKey.trim() || changedOptions()));

    function finish() {
      const message = modelsChanged() ? i18n.providers.sessionModels : i18n.providers.saved;
      hiddenModels.set(providerId, new Set(draft.models.filter(m => !m.enabled).map(m => m.id)));
      syncModel();
      if (fromPicker) settingsModal.clearSubpages({ refreshRoot: true });
      else settingsModal.popSubpage({ force: true });
      showToast(message, 'success');
    }

    settingsModal.pushSubpage({
      title: provider.name,
      layout: 'single',
      onBack() { active?.abort(); onBack?.(); },
      isDirty,
      render(container, ctx) {
        const mismatch = provider.removable && provider.authMode !== draft.authMode;
        const sAuth = createFormSection(i18n.providers.connection);
        const keyLabel = keyLabels[provider.id] || i18n.providers.apiKey;
        const supports = provider.supports || ['oauth', 'apikey'];
        if (supports.length > 1) {
          const authSeg = createSegmented({
            value: draft.authMode,
            options: [
              { value: 'oauth', label: i18n.providers.oauthAccount },
              { value: 'apikey', label: keyLabel },
            ],
            onChange(next) {
              draft.authMode = next;
              ctx.rerender();
            },
          });
          sAuth.append(createSettingRow(i18n.providers.authMethod, authSeg.root));
        }

        const authorized = provider.connected && provider.authMode === 'oauth';
        const disconnectLabel = authorized ? i18n.providers.revoke : i18n.providers.disconnect;
        const disconnectBtn = provider.removable
          ? createButton(disconnectLabel, {
              variant: 'destructive',
              onClick: () => openConfirmDialog({
                title: authorized ? i18n.providers.revokeTitle(provider.name) : i18n.providers.disconnectTitle(provider.name),
                description: authorized
                  ? i18n.providers.revokeText
                  : i18n.providers.disconnectText,
                async onConfirm() {
                  try {
                    applyCatalog(await logout(providerId));
                    hiddenModels.delete(providerId);
                    if (!container.isConnected) return;
                    settingsModal.clearSubpages({ refreshRoot: true });
                    showToast(authorized ? i18n.providers.revoked(provider.name) : i18n.providers.disconnected(provider.name));
                  } catch { showToast(i18n.providers.removeFailed, 'error'); }
                },
              }),
            })
          : null;

        let keyField, headersSection;
        const oauth = draft.authMode === 'oauth';
        if (oauth) {
          const authorize = createButton(authorized ? i18n.providers.relogin : i18n.providers.authorize, {
            variant: provider.connected ? 'default' : 'primary',
            disabled: readOnly || mismatch,
            onClick() {
              active = openLogin(settingsModal, provider, 'oauth', '', async () => {
                await loadCatalog();
                if (!container.isConnected) return;
                settingsModal.clearSubpages({ refreshRoot: true });
                showToast(i18n.providers.connected(provider.name), 'success');
              });
            },
          });
          sAuth.append(createSettingRow(i18n.providers.oauthLabel, authorized && disconnectBtn ? [disconnectBtn, authorize] : authorize));
        } else {
          const keyInput = createPasswordInput({ placeholder: keyLabels[provider.id] || i18n.providers.keyExample, value: draft.apiKey });
          keyInput.input.autocomplete = 'off';
          keyInput.input.disabled = readOnly || mismatch;
          keyField = createField(keyInput.root);
          keyInput.input.oninput = () => {
            draft.apiKey = keyInput.input.value;
            keyField.setError('');
          };
          const urlInput = el('input', 'ui-input');
          urlInput.value = draft.baseUrl;
          urlInput.placeholder = i18n.providers.endpointHint;
          urlInput.oninput = () => { draft.baseUrl = urlInput.value; };
          sAuth.append(
            createSettingRow(keyLabel, keyField.root, { fullWidth: true }),
            createSettingRow(i18n.custom.endpoint, urlInput, { fullWidth: true }),
          );
          headersSection = createHeadersSection(draft.headers);
        }
        if (disconnectBtn && authorized && !oauth) {
          sAuth.append(createSettingRow(i18n.providers.loggedIn, disconnectBtn));
        }

        const searchModels = createSearchInput({
          placeholder: i18n.chat.searchModels,
          onChange(q) {
            modelQuery = q;
            renderModelRows();
          },
        });
        searchModels.input.value = modelQuery;
        const sModels = createFormSection(i18n.providers.chatModels, { actions: searchModels.root });
        const headAnchor = sModels.firstElementChild;

        function renderModelRows() {
          while (headAnchor.nextSibling) headAnchor.nextSibling.remove();
          const q = modelQuery.trim().toLowerCase();
          const matched = draft.models.filter(m =>
            !q || `${m.name} ${m.id}`.toLowerCase().includes(q));
          if (!matched.length) {
            sModels.append(createEmptyState({ title: q ? i18n.providers.noMatches : i18n.providers.noModels }));
            return;
          }
          for (const m of matched) {
            const sw = createSwitch({
              checked: m.enabled,
              label: m.name, disabled: readOnly || mismatch || (oauth && !authorized),
              onChange(v) { m.enabled = v; },
            });
            sModels.append(createSettingRow(m.name || m.id, sw.root, modelRowOptions(m)));
          }
        }
        if (modelQuery) searchModels.input.dispatchEvent(new Event('input'));
        else renderModelRows();

        if (sAuth.children.length > 1) container.append(sAuth);
        if (headersSection) container.append(headersSection.root);
        container.append(sModels);
        const left = authorized ? null : disconnectBtn;
        if (readOnly || mismatch || (oauth && !authorized)) {
          if (left) setFormActions(container, { left });
          return;
        }
        const save = createButton(i18n.prompts.save, {
          variant: 'submit',
          onClick() {
            if (busy) return;
            if (oauth) return finish();
            if (!headersSection.validate()) return;
            if (changedOptions()) return unavailable();
            const key = draft.apiKey.trim();
            if (!key && provider.connected) return finish();
            if (!key) return keyField.fail(i18n.providers.keyRequired(keyLabel));
            busy = true;
            save.setLoading(true);
            container.inert = true;
            active = openLogin(settingsModal, provider, 'apikey', key, async () => {
              draft.apiKey = '';
              await loadCatalog();
              if (container.isConnected) finish();
            }, () => {
              busy = false;
              container.inert = false;
              save.setLoading(false);
              sync();
            });
          },
        });
        const sync = setFormActions(container, {
          left, submit: save, isDirty: () => !busy && isDirty(),
          syncSecondary() { if (left) left.disabled = busy; },
        });
      },
    });
  }

  function openCustomProviderSubpage(existing) {
    const models = existing?.models ?? [];
    const switches = new Map();
    const draft = {
      name: existing?.name ?? '',
      protocol: existing?.protocol ?? 'openai-completions',
      baseUrl: existing?.baseUrl ?? '',
      apiKey: existing?.apiKey ?? '',
      headers: structuredClone(existing?.headers ?? []),
    };
    const snapshot = () => JSON.stringify({ ...draft, headers: normalizeHeaders(draft.headers) });
    const initialSnapshot = snapshot();
    const isDirty = () => switches.size > 0 || snapshot() !== initialSnapshot;

    function openModelEditorSubpage(source) {
      const modelDraft = source
        ? { ...source, cost: { input: '', output: '', cacheRead: '', cacheWrite: '', ...(source.cost || {}) } }
        : {
            id: '',
            name: '',
            contextWindow: 128000,
            maxTokens: 8192,
            image: false,
            thinking: false,
            cost: { input: '', output: '', cacheRead: '', cacheWrite: '' },
            enabled: true,
          };
      const modelSnapshot = () => JSON.stringify(modelDraft, (_, value) =>
        typeof value === 'number' ? String(value) : value);
      const initialModelSnapshot = modelSnapshot();
      const modelChanged = () => modelSnapshot() !== initialModelSnapshot;

      settingsModal.pushSubpage({
        title: source ? (source.name || source.id) : i18n.providers.addModel,
        layout: 'single',
        refreshParent: false,
        isDirty: modelChanged,
        render(container, ctx) {
          const sInfo = createFormSection(i18n.models.info);

          const idInput = el('input', 'ui-input');
          idInput.placeholder = i18n.models.idExample;
          idInput.value = modelDraft.id;
          const idField = createField(idInput);
          idInput.oninput = () => {
            modelDraft.id = idInput.value;
            idField.setError('');
          };

          const nameInput = el('input', 'ui-input');
          nameInput.placeholder = i18n.models.nameHint;
          nameInput.value = modelDraft.name;
          nameInput.oninput = () => { modelDraft.name = nameInput.value; };

          const ctxInput = el('input', 'ui-input');
          ctxInput.inputMode = 'numeric';
          ctxInput.placeholder = i18n.models.contextExample;
          ctxInput.value = modelDraft.contextWindow ? String(modelDraft.contextWindow) : '';
          const ctxField = createField(ctxInput);
          ctxInput.oninput = () => {
            modelDraft.contextWindow = ctxInput.value.trim();
            ctxField.setError('');
          };

          const maxTokInput = el('input', 'ui-input');
          maxTokInput.inputMode = 'numeric';
          maxTokInput.placeholder = i18n.models.outputExample;
          maxTokInput.value = modelDraft.maxTokens ? String(modelDraft.maxTokens) : '';
          const maxTokField = createField(maxTokInput);
          maxTokInput.oninput = () => {
            modelDraft.maxTokens = maxTokInput.value.trim();
            maxTokField.setError('');
          };

          sInfo.append(
            createSettingRow(i18n.models.id, idField.root),
            createSettingRow(i18n.settings.displayName, nameInput),
            createSettingRow(i18n.models.contextWindow, ctxField.root),
            createSettingRow(i18n.models.maxOutput, maxTokField.root),
          );

          const sCap = createFormSection(i18n.models.capabilities);
          const textRow = createSwitchRow(i18n.models.textInput, { checked: true, disabled: true });
          const imageRow = createSwitchRow(i18n.models.imageInput, {
            checked: Boolean(modelDraft.image),
            onChange(v) { modelDraft.image = v; },
          });
          const thinkRow = createSwitchRow(i18n.models.reasoning, {
            checked: Boolean(modelDraft.thinking),
            onChange(v) { modelDraft.thinking = v; },
          });
          sCap.append(textRow.root, imageRow.root, thinkRow.root);

          const sCost = createFormSection(i18n.models.pricing);
          const costFields = {};
          for (const [key, label, ph] of [
            ['input', i18n.models.inputPrice, i18n.models.priceExample],
            ['output', i18n.models.outputPrice, i18n.models.priceExample],
            ['cacheRead', i18n.models.cacheRead, i18n.models.priceExample],
            ['cacheWrite', i18n.models.cacheWrite, i18n.models.priceExample],
          ]) {
            const inp = el('input', 'ui-input');
            inp.inputMode = 'decimal';
            inp.placeholder = ph;
            const raw = modelDraft.cost[key];
            inp.value = raw === '' || raw == null ? '' : String(raw);
            const fld = createField(inp);
            inp.oninput = () => {
              modelDraft.cost[key] = inp.value.trim();
              fld.setError('');
            };
            costFields[key] = { inp, fld };
            sCost.append(createSettingRow(label, fld.root));
          }

          const deleteModelBtn = source && models.length > 1
            ? createButton(i18n.models.removeModel, {
                variant: 'destructive',
                onClick: () => openConfirmDialog({
                  title: i18n.models.removeTitle(source.name || source.id),
                  description: i18n.models.removeDescription(existing.name),
                  onConfirm: unavailable,
                }),
              })
            : null;

          const saveModelBtn = createButton(i18n.prompts.save, {
            variant: 'submit',
            onClick() {
              const id = idInput.value.trim();
              if (!id) return idField.fail(i18n.models.idRequired);
              if (models.some(m => m !== source && m.id === id)) return idField.fail(i18n.models.duplicateId);
              const ctxRaw = ctxInput.value.trim();
              const ctxNum = ctxRaw ? Number(ctxRaw) : 128000;
              if (ctxRaw && (!Number.isInteger(ctxNum) || ctxNum <= 0)) {
                ctxField.fail(i18n.models.positiveInteger);
                return;
              }
              const maxRaw = maxTokInput.value.trim();
              const maxNum = maxRaw ? Number(maxRaw) : 8192;
              if (maxRaw && (!Number.isInteger(maxNum) || maxNum <= 0)) {
                maxTokField.fail(i18n.models.positiveInteger);
                return;
              }

              for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
                const raw = costFields[key].inp.value.trim();
                const num = raw ? Number(raw) : 0;
                if (raw && (!Number.isFinite(num) || num < 0)) {
                  costFields[key].fld.fail(i18n.models.nonNegativeNumber);
                  return;
                }
                }
              unavailable();
            },
          });

          container.append(sInfo, sCap, sCost);
          setFormActions(container, { left: deleteModelBtn, submit: saveModelBtn, isDirty: modelChanged });
        },
      });
    }

    settingsModal.pushSubpage({
      title: existing ? existing.name : i18n.custom.compatible,
      layout: 'single',
      isDirty,
      render(container, ctx) {
        const sBase = createFormSection(i18n.custom.basic);
        const nameInput = el('input', 'ui-input');
        nameInput.placeholder = i18n.custom.nameExample;
        nameInput.value = draft.name;
        nameInput.oninput = () => { draft.name = nameInput.value; };

        const protoSelect = createSelect({
          label: i18n.custom.protocol,
          value: draft.protocol || 'openai-completions',
          variant: 'filled',
          options: API_PROTOCOLS,
          onChange(v) { draft.protocol = v; syncActions(); },
        });

        const urlInput = el('input', 'ui-input');
        urlInput.placeholder = i18n.custom.endpointExample;
        urlInput.value = draft.baseUrl;
        const urlField = createField(urlInput);
        urlInput.oninput = () => {
          draft.baseUrl = urlInput.value;
          urlField.setError('');
        };

        const keyInput = createPasswordInput({ placeholder: i18n.custom.optionalKey, value: draft.apiKey });
        keyInput.input.oninput = () => { draft.apiKey = keyInput.input.value; };

        sBase.append(
          createSettingRow(i18n.custom.providerName, nameInput),
          createSettingRow(i18n.custom.protocol, protoSelect.root),
          createSettingRow(i18n.custom.endpoint, urlField.root, { fullWidth: true }),
          createSettingRow(i18n.providers.apiKey, keyInput.root, { fullWidth: true }),
        );
        const headersSection = createHeadersSection(draft.headers);

        function validEndpoint() {
          const url = draft.baseUrl.trim();
          return /^https?:\/\//i.test(url) && URL.canParse(url);
        }
        function validateProvider() {
          if (!validEndpoint()) {
            urlField.fail(draft.baseUrl.trim() ? i18n.custom.invalidEndpoint : i18n.custom.endpointRequired);
            return false;
          }
          return headersSection.validate();
        }

        function editModel(model) {
          if (!existing && !validateProvider()) return;
          openModelEditorSubpage(model);
        }
        const addModelBtn = createButton(i18n.providers.addModel, { icon: 'plus', onClick: () => editModel() });
        const sList = createFormSection(i18n.custom.list, { actions: addModelBtn });
        for (const m of models) {
          const sw = createSwitch({
            checked: switches.get(m) ?? m.enabled,
            label: m.name || m.id,
            onChange(v) {
              if (v === m.enabled) switches.delete(m);
              else switches.set(m, v);
            },
          });
          sList.append(createSettingRow(
            m.name || m.id,
            [
              createIconButton('settings', {
                label: i18n.custom.configureModel(m.name || m.id),
                onClick: () => editModel(m),
              }),
              sw.root,
            ],
            modelRowOptions(m),
          ));
        }

        const deleteBtn = existing
          ? createButton(i18n.custom.deleteProvider, {
              variant: 'destructive',
              onClick: () => openConfirmDialog({
                title: i18n.custom.deleteTitle(existing.name),
                description: i18n.custom.deleteWarning,
                onConfirm: unavailable,
              }),
            })
          : null;

        const saveBtn = createButton(i18n.prompts.save, {
          variant: 'submit',
          onClick() {
            if (!validateProvider()) return;
            unavailable();
          },
        });

        container.append(sBase, headersSection.root, sList);
        const syncActions = setFormActions(container, { left: deleteBtn, submit: saveBtn, isDirty });
      },
    });
  }

  function openAddProviderSubpage() {
    function providerRow(name, badges, onClick) {
      const choice = createSettingRow(name, iconEl('chevronRight'), { badges, onClick });
      choice.ariaLabel = i18n.custom.configure(name);
      return choice;
    }

    let query = '';
    settingsModal.pushSubpage({
      title: i18n.custom.addProvider,
      layout: 'single',
      render(container) {
        const search = createSearchInput({
          placeholder: i18n.custom.search,
          onChange(q) {
            query = q;
            renderPickerList();
          },
        });
        search.input.value = query;

        const customRow = providerRow(
          i18n.providers.custom, [i18n.providers.openai, i18n.providers.anthropic, i18n.providers.gemini],
          () => openCustomProviderSubpage(),
        );

        container.append(search.root, customRow);

        function renderPickerList() {
          while (customRow.nextSibling) customRow.nextSibling.remove();
          const q = query.trim().toLowerCase();
          const available = providersState.filter(p => !p.custom && !p.connected && !p.removable);
          const matched = available.filter(p =>
            !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q));

          if (!matched.length) {
            if (q && 'custom'.includes(q)) return;
            container.append(createEmptyState({
              title: available.length ? i18n.custom.noMatches : i18n.custom.empty,
            }));
            return;
          }

          for (const p of matched) {
            const badges = (p.supports || []).map(m => m === 'oauth' ? i18n.providers.oauth : keyLabels[p.id] || i18n.providers.apiKey);
            container.append(providerRow(p.name, badges, () =>
              openOfficialProviderSubpage(p.id, {
                fromPicker: true,
                onBack: renderPickerList,
              }),
            ));
          }
        }

        renderPickerList();
      },
    });
  }

  function renderModelsPane(content) {
    content.replaceChildren();
    syncModel();

    if (catalogState !== 'ready' || !providersState.length) {
      content.append(catalogState === 'error' ? createButton(i18n.custom.reload, { onClick: loadCatalog }) : el('p', 't-caption', i18n.custom.loading));
      return;
    }
    const connectedProviders = providersState.filter(p => p.connected || p.removable);
    async function persistDefault() {
      const { provider, model: id } = defaultModelState;
      if (!id) return;
      try {
        applyCatalog(await saveDefault({ provider, id }));
        if (settingsModal.getActive() === 'models') settingsModal.refresh();
        showToast(i18n.custom.defaultSaved, 'success');
      } catch {
        showToast(i18n.custom.defaultFailed, 'error');
        await loadCatalog();
      }
    }
    const selectable = connectedProviders.filter(p => enabledModels(p).length);
    if (!selectable.some(p => p.id === defaultModelState.provider)) {
      defaultModelState.provider = '';
      defaultModelState.model = '';
    }
    const s1 = createFormSection(i18n.settings.defaultModel);
    const defProvider = createSelect({
      value: defaultModelState.provider,
      options: selectable.length
        ? [...(!defaultModelState.provider ? [{ value: '', label: i18n.custom.chooseProvider }] : []),
          ...selectable.map(p => ({ value: p.id, label: p.name }))]
        : [{ value: '', label: i18n.custom.noConnected }],
      onChange(next) {
        if (!next || next === defaultModelState.provider) return;
        defaultModelState.provider = next;
        defaultModelState.model = '';
        syncDefaultModel();
        persistDefault();
      },
    });
    defProvider.root.disabled = readOnly || !selectable.length;
    const providerRow = createSettingRow(i18n.settings.defaultProvider, defProvider.root);
    s1.append(providerRow);

    let modelRow;
    function syncDefaultModel() {
      modelRow?.remove();
      const provider = connectedProviders.find(p => p.id === defaultModelState.provider);
      if (!provider) return;
      const providerModels = enabledModels(provider).map(m => ({ value: m.id, label: m.name || m.id }));
      if (!providerModels.some(m => m.value === defaultModelState.model)) {
        defaultModelState.model = providerModels[0]?.value || '';
      }
      const defModel = createSelect({
        value: defaultModelState.model,
        options: providerModels.length ? providerModels : [{ value: '', label: i18n.custom.noModels }],
        onChange(next) {
          defaultModelState.model = next;
          persistDefault();
        },
      });
      defModel.root.disabled = readOnly || !providerModels.length;
      modelRow = createSettingRow(i18n.settings.defaultModel, defModel.root);
      providerRow.after(modelRow);
    }
    syncDefaultModel();

    const defThinking = createSelect({
      value: defaultModelState.thinking,
      options: THINKING_LEVEL_OPTIONS,
      onChange(next) {
        defaultModelState.thinking = next;
      },
    });
    defThinking.root.classList.add('xs-default-thinking');
    s1.append(
      createSettingRow(i18n.settings.defaultThinking, defThinking.root),
      createSettingRow(systemPromptEntry.title, createButton(i18n.custom.edit, {
        onClick: () => openPromptPage(settingsModal, 'system'),
      })),
    );

    const sCompact = createFormSection(i18n.settings.compression);
    function tokenRow(label, key) {
      const input = el('input', 'ui-input');
      input.inputMode = 'numeric';
      input.value = String(compactionState[key]);
      input.onchange = () => {
        const n = Number(input.value.trim());
        if (!Number.isInteger(n) || n <= 0) {
          input.value = String(compactionState[key]);
          showToast(i18n.custom.restored(label), 'error');
          return;
        }
        input.value = String(n);
        if (n === compactionState[key]) return;
        input.value = String(compactionState[key]);
        unavailable();
      };
      return createSettingRow(label, input);
    }
    const tokenRows = [tokenRow(i18n.settings.reserveTokens, 'reserveTokens'), tokenRow(i18n.settings.keepTokens, 'keepRecentTokens')];
    function syncTokenRows() {
      for (const row of tokenRows) row.hidden = !compactionState.enabled;
    }
    const compactToggle = createSwitchRow(i18n.settings.autoCompress, {
      checked: compactionState.enabled,
      onChange(v) {
        compactionState.enabled = v;
        syncTokenRows();
      },
    });
    sCompact.append(compactToggle.root, ...tokenRows);
    syncTokenRows();

    const addProvider = mobile
      ? createIconButton('plus', { label: i18n.custom.addProvider, onClick: openAddProviderSubpage })
      : createButton(i18n.custom.addProvider, { icon: 'plus', onClick: openAddProviderSubpage });
    const s2 = createFormSection(i18n.settings.provider, { actions: addProvider });
    if (connectedProviders.length) {
      for (const p of connectedProviders) {
        s2.append(createSettingRow(
          p.name,
          createButton(i18n.chat.manage, {
            onClick() {
              if (p.custom) openCustomProviderSubpage(p);
              else openOfficialProviderSubpage(p.id);
            },
          }),
          { description: i18n.custom.modelCount(enabledModels(p).length) },
        ));
      }
    } else {
      s2.append(createEmptyState({ icon: 'cpu', title: i18n.custom.none }));
    }
    content.append(s1, sCompact, s2);
  }

  function renderAdvancedPane(content) {
    content.replaceChildren();
    const draft = structuredClone(advancedState);
    const defaults = advancedDefaults();

    const fields = [];
    function integerRow(label, key, { group, min = 0 } = {}) {
      const input = el('input', 'ui-input');
      input.inputMode = 'numeric';
      const field = createField(input);
      const values = () => group ? draft[group] : draft;
      input.value = values()[key];
      input.oninput = () => {
        values()[key] = input.value.trim();
        field.setError('');
      };
      fields.push({ input, field, key, values, min });
      return createSettingRow(label, field.root);
    }
    const sBudget = createFormSection(i18n.settings.thinkingBudget);
    for (const [key, label] of [['minimal', i18n.settings.minimal], ['low', i18n.chat.low], ['medium', i18n.chat.medium], ['high', i18n.chat.high]]) {
      sBudget.append(integerRow(label, key, { group: 'budgets', min: 1 }));
    }

    const sConn = createFormSection(i18n.settings.connection);
    const transportSeg = createSegmented({
      value: draft.transport,
      options: [
        { value: 'auto', label: i18n.chat.auto },
        { value: 'sse', label: i18n.advanced.sse },
        { value: 'websocket', label: i18n.advanced.webSocket },
      ],
      onChange(v) { draft.transport = v; },
    });
    const cacheSeg = createSegmented({
      value: draft.cacheWarming,
      options: [
        { value: 'off', label: i18n.chat.close },
        { value: 'streaming', label: i18n.advanced.stream },
        { value: 'idle', label: i18n.advanced.idle },
      ],
      onChange(v) { draft.cacheWarming = v; },
    });
    sConn.append(
      createSettingRow(i18n.settings.transport, transportSeg.root),
      createSettingRow(i18n.settings.warmup, cacheSeg.root),
    );

    const sRetry = createFormSection(i18n.settings.retryTimeout);
    const retryRow = createSwitchRow(i18n.settings.autoRetry, {
      checked: draft.retryEnabled,
      onChange(v) { draft.retryEnabled = v; },
    });
    sRetry.append(
      retryRow.root,
      integerRow(i18n.settings.retries, 'maxRetries'),
      integerRow(i18n.settings.retryDelay, 'baseDelayMs'),
      integerRow(i18n.settings.idleTimeout, 'httpIdleTimeoutMs'),
    );

    const snapshot = state => JSON.stringify(state, (_, value) => typeof value === 'number' ? String(value) : value);
    rootDirty = () => snapshot(draft) !== snapshot(advancedState);
    const resetBtn = createButton(i18n.advanced.reset, {
      onClick() {
        Object.assign(draft, structuredClone(defaults));
        transportSeg.setValue(draft.transport);
        cacheSeg.setValue(draft.cacheWarming);
        retryRow.input.checked = draft.retryEnabled;
        for (const { input, field, key, values } of fields) {
          input.value = values()[key];
          field.setError('');
        }
        syncActions();
      },
    });
    const saveBtn = createButton(i18n.prompts.save, {
      variant: 'submit',
      onClick() {
        for (const { input, field, min } of fields) {
          const n = Number(input.value);
          if (!input.value.trim() || !Number.isInteger(n) || n < min) {
            field.fail(min ? i18n.models.positiveInteger : i18n.advanced.nonNegativeInteger);
            return;
          }
        }
        for (const { input, key, values } of fields) {
          values()[key] = Number(input.value);
          input.value = values()[key];
        }
        unavailable();
      },
    });

    content.append(sBudget, sConn, sRetry);
    const syncActions = setFormActions(content, {
      secondary: resetBtn, submit: saveBtn, isDirty: rootDirty,
      syncSecondary: () => { resetBtn.disabled = snapshot(draft) === snapshot(defaults); },
    });
  }

  loadCatalog();
  stage.append(settingsModal.root);
  settingsModal.root.tabIndex = -1;
  stage.onpointerdown = event => {
    if (event.target !== stage) return;
    event.preventDefault();
    settingsModal.requestClose();
  };

  const openSettingsCategory = async (id, page) => {
    if (id && !await settingsModal.select(id)) return false;
    closeMenu();
    settingsTrigger = document.activeElement;
    app.inert = true;
    document.body.append(stage);
    if (mobile) stopTracking = mobile.trackSettings(settingsModal.root);
    document.body.addEventListener('keydown', onSettingsKey);
    settingsModal.root.focus({ preventScroll: true });
    if (page === archiveEntry.page) showHistory();
    else if (page === systemPromptEntry.page) openPromptPage(settingsModal, 'system');
    else if (page) workspaces.open(page, settingsModal);
    return true;
  };

  return {
    settingsModal, openSettingsCategory, composerModel, loadCatalog, revealSetting,
    closeToChat() {
      returnToChat = !!mobile;
      settingsModal.requestClose();
    },
  };
}
