import { openCall } from './call.js';
import { cache } from '../cache.js';
import { i18n } from '../../interface/i18n/index.js';
import { createButton, createFormSection, createIconButton, createPasswordInput, createSelect,
  createSettingRow, el, openConfirmDialog, showToast } from '../../interface/components/index.js';
import { requestJson } from '../session.js';

const text = i18n.voice;

const scope = ['voice'];

export function renderVoiceSettings(content) {
  const service = createFormSection(text.service);
  const modes = createFormSection(text.modes);
  const labels = i18n.call;
  const listen = createButton(labels.sample, { disabled: true, size: 'sm' });
  const calls = createFormSection(labels.title, { actions: listen });
  content.append(service, modes, calls);
  let editingKey = false, editor;
  function lockOthers(target) {
    editor = target;
    for (const section of [service, modes, calls]) {
      section.inert = !!editor && !section.contains(editor);
      for (const row of section.children) row.inert = !!editor && !row.contains(editor);
    }
  }

  async function refresh(data) {
    const saving = !!data || cache.saving(scope);
    if (saving || !cache.peek(scope)) service.inert = modes.inert = calls.inert = true;
    try {
      const state = await cache.read(scope, () => requestJson('voice', data, AbortSignal.timeout(15000)), { write: !!data });
      if (!content.contains(service) || state !== cache.peek(scope)) return;
      if (saving || (!editingKey && !editor)) render(state);
    } catch {
      if (!content.contains(service) || (!saving && cache.peek(scope))) return;
      showToast(saving ? i18n.settings.saveFailed : text.loadFailed, 'error');
      if (!saving) service.append(createButton(text.retry, { onClick() { this.remove(); refresh(); } }));
      else if (!data || !('key' in data)) render(cache.peek(scope));
    } finally {
      if (!cache.pending(scope)) lockOthers(editor);
    }
  }

  function render(state) {
    const { provider, configured, providers } = state;
    const save = patch => refresh({ provider, ...patch });
    const select = createSelect({ label: i18n.settings.provider, value: provider,
      options: Object.keys(providers).map(value => ({ value, label: text.names[value] })),
      onChange: value => save({ provider: value }) });
    function keyField(owner, configured) {
      const key = el('div', 'xs-voice-key');
      const saveKey = value => refresh({ provider: owner, key: value, credentialOnly: true });
      function showKey() {
        editingKey = false;
        lockOthers(null);
        key.replaceChildren(el('span', 't-caption', text.configured), createButton(i18n.settings.change, { onClick: editKey }));
      }
      function editKey() {
        editingKey = configured;
        const { root, input } = createPasswordInput({ placeholder: i18n.providers.apiKey });
        input.ariaLabel = i18n.providers.apiKey;
        input.autocomplete = 'off';
        input.maxLength = 4096;
        const submit = createButton(text.save, { size: 'sm', disabled: true, onClick: () => saveKey(input.value.trim()) });
        input.oninput = () => {
          editingKey = configured || !!input.value;
          submit.disabled = !input.value.trim();
          lockOthers(submit.disabled ? null : key);
        };
        input.onkeydown = event => { if (event.key === 'Enter') submit.click(); };
        key.replaceChildren(root, submit);
        if (configured) {
          key.append(createIconButton('trash', { size: 'sm', label: i18n.chat.delete, onClick: () => openConfirmDialog({
            title: i18n.providers.disconnectTitle(text.names[owner]), description: i18n.providers.disconnectText,
            onConfirm: () => saveKey(null),
          }) }), createIconButton('close', { size: 'sm', label: i18n.chat.cancel, onClick: showKey }));
          input.focus();
        }
      }
      if (configured) showKey(); else editKey();
      return createSettingRow(i18n.providers.apiKey, key);
    }
    lockOthers(null);
    service.replaceChildren(service.firstChild, createSettingRow(i18n.settings.provider, select.root), keyField(provider, configured));
    modes.replaceChildren(modes.firstChild);
    for (const [mode, models] of Object.entries(providers[provider])) {
      const card = el('div', 'xs-voice-mode');
      const choose = el('button', 'xs-voice-choose');
      choose.setAttribute('aria-pressed', String(state.mode === mode));
      choose.onclick = () => { if (state.mode !== mode) save({ mode }); };
      const price = models[state[mode]];
      const unit = provider === 'assemblyai' || provider === 'groq' ? text.hour : text.minute;
      choose.append(el('span', 't-heading', text[mode]), el('span', 't-caption', price == null ? text.variable : unit(price)));
      const options = Object.keys(models).map(value => ({ value, label: value }));
      card.append(choose, options.length === 1 ? el('span', 't-caption', state[mode]) : createSelect({
        options, value: state[mode], label: text[mode], onChange: model => save({ mode, model }),
      }).root);
      modes.append(card);
    }
    const { call, speech } = state;
    const agent = speech.mode === 'agent';
    const strings = i18n.agentCall;
    function setting(group, field, label, choices, names = {}, fullWidth = false) {
      const control = createSelect({ label, value: state[group][field],
        options: choices.map(value => ({ value, label: names[value] ?? value })),
        onChange: value => { if (value !== state[group][field]) refresh({ [group]: { [field]: value } }); } });
      return createSettingRow(label, control.root, { fullWidth });
    }
    calls.replaceChildren(calls.firstChild, setting('speech', 'mode', strings.mode, ['native', 'agent'], strings));
    listen.disabled = !(agent ? speech : call).configured;
    listen.onclick = () => openCall({ sample: agent ? speech : call });
    if (!agent) {
      const live = call.eagernessLevels;
      if (provider !== 'openai') calls.append(keyField('openai', call.configured));
      calls.append(setting('call', 'model', labels.model, call.models, {}, true),
        setting('call', 'voice', labels.voice, call.voices, live ? i18n.liveCall : {}));
      if (live) calls.append(setting('call', 'eagerness', i18n.liveCall.eagerness, live, i18n.liveCall));
      calls.append(el('p', 'ui-section-sub t-caption', !call.configured ? labels.missing : live ? i18n.liveCall.info : labels.sampleInfo));
      return;
    }
    calls.append(setting('speech', 'provider', strings.provider, Object.keys(speech.models), text.names));
    if (speech.provider !== provider) calls.append(keyField(speech.provider, speech.configured));
    const tts = i18n.speech;
    function editorRow(field, label, pattern, placeholder = '') {
      const input = el('input', 'ui-input');
      input.value = speech[field];
      input.maxLength = field === 'workspace' ? 63 : 128;
      input.ariaLabel = label;
      input.placeholder = placeholder;
      input.autocomplete = 'off';
      input.spellcheck = false;
      const submit = createButton(text.save, { size: 'sm', disabled: true,
        onClick: () => refresh({ speech: { [field]: input.value.trim() } }) });
      input.oninput = () => {
        lockOthers(input.value.trim() !== speech[field] ? input : null);
        submit.disabled = !editor || !pattern.test(input.value.trim());
      };
      input.onkeydown = event => { if (event.key === 'Enter') submit.click(); };
      const group = el('div', 'xs-voice-key');
      group.append(input, submit);
      return createSettingRow(label, group, { fullWidth: true });
    }
    if (speech.provider === 'azure') calls.append(setting('speech', 'region', tts.region, speech.regions));
    if (speech.provider === 'aliyun') calls.append(editorRow('workspace', tts.workspace, /^(?:[a-z0-9][a-z0-9-]{0,62})?$/, tts.optional));
    if (speech.provider !== 'azure') calls.append(setting('speech', 'model', strings.model, speech.models[speech.provider], {}, true));
    if (speech.provider === 'openai') calls.append(setting('speech', 'voice', labels.voice, speech.voices));
    else {
      const pattern = speech.provider === 'minimax' ? /^[a-zA-Z0-9_ ().-]+$/ : speech.provider === 'azure' ?
        /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9-]+$/ : /^[a-zA-Z0-9_-]+$/;
      const custom = editorRow('voice', strings.voiceId, pattern);
      const presets = tts.presets[speech.provider];
      if (presets) {
        custom.hidden = Object.hasOwn(presets, speech.voice);
        const select = createSelect({ label: labels.voice, value: custom.hidden ? speech.voice : 'custom',
          options: [...Object.entries(presets).map(([value, label]) => ({ value, label })), { value: 'custom', label: tts.custom }],
          onChange(value) {
            custom.hidden = value !== 'custom';
            if (!custom.hidden) custom.querySelector('input').select();
            else if (value !== speech.voice) refresh({ speech: { voice: value } });
          } });
        calls.append(createSettingRow(labels.voice, select.root));
      }
      calls.append(custom);
    }
    if (tts.hints[speech.provider]) calls.append(el('p', 'ui-section-sub t-caption', tts.hints[speech.provider]));
    calls.append(el('p', 'ui-section-sub t-caption', speech.configured ? strings.settings : strings.key(text.names[speech.provider])));
  }
  if (cache.peek(scope)) render(cache.peek(scope));
  if (!cache.fresh(scope)) refresh();
  return () => !!editor;
}
