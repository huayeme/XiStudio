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
  let dirty = false, editingKey = false;

  async function refresh(data) {
    const saving = !!data || cache.saving(scope);
    if (saving || !cache.peek(scope)) service.inert = modes.inert = calls.inert = true;
    try {
      const state = await cache.read(scope, () => requestJson('voice', data, AbortSignal.timeout(15000)), { write: !!data });
      if (!content.contains(service) || state !== cache.peek(scope)) return;
      if (saving || !editingKey) render(state);
    } catch {
      if (!content.contains(service) || (!saving && cache.peek(scope))) return;
      showToast(saving ? i18n.settings.saveFailed : text.loadFailed, 'error');
      if (!saving) service.append(createButton(text.retry, { onClick() { this.remove(); refresh(); } }));
      else if (!data || !('key' in data)) render(cache.peek(scope));
    } finally {
      if (!cache.pending(scope)) {
        service.inert = false;
        modes.inert = calls.inert = dirty;
      }
    }
  }

  function render(state) {
    const { provider, configured, providers } = state;
    const save = patch => refresh({ provider, ...patch });
    const select = createSelect({ label: i18n.settings.provider, value: provider,
      options: Object.keys(providers).map(value => ({ value, label: text.names[value] })),
      onChange: value => save({ provider: value }) });
    const key = el('div', 'xs-voice-key');
    function editing(value) {
      dirty = value;
      select.root.disabled = value;
      modes.inert = calls.inert = value;
    }
    function showKey() {
      editingKey = false;
      editing(false);
      key.replaceChildren(el('span', 't-caption', text.configured), createButton(i18n.settings.change, { onClick: editKey }));
    }
    function editKey() {
      editingKey = configured;
      const { root, input } = createPasswordInput({ placeholder: i18n.providers.apiKey });
      input.ariaLabel = i18n.providers.apiKey;
      input.autocomplete = 'off';
      input.maxLength = 4096;
      const submit = createButton(text.save, { size: 'sm', disabled: true, onClick: () => save({ key: input.value.trim() }) });
      input.oninput = () => {
        editingKey = configured || !!input.value;
        submit.disabled = !input.value.trim();
        editing(!submit.disabled);
      };
      input.onkeydown = event => { if (event.key === 'Enter') submit.click(); };
      key.replaceChildren(root, submit);
      if (configured) {
        key.append(createIconButton('trash', { size: 'sm', label: i18n.chat.delete, onClick: () => openConfirmDialog({
          title: i18n.providers.disconnectTitle(text.names[provider]), description: i18n.providers.disconnectText,
          onConfirm: () => save({ key: null }),
        }) }), createIconButton('close', { size: 'sm', label: i18n.chat.cancel, onClick: showKey }));
        input.focus();
      }
    }
    editing(false);
    service.replaceChildren(service.firstChild, createSettingRow(i18n.settings.provider, select.root),
      createSettingRow(i18n.providers.apiKey, key));
    if (configured) showKey(); else editKey();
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
    const { call } = state;
    function callSetting(field, choices) {
      const control = createSelect({ label: labels[field], value: call[field],
        options: choices.map(value => ({ value, label: value })),
        onChange: value => { if (value !== call[field]) refresh({ call: { [field]: value } }); } });
      return createSettingRow(labels[field], control.root, { fullWidth: field === 'model' });
    }
    listen.disabled = !call.configured;
    listen.onclick = () => openCall({ sample: call });
    calls.replaceChildren(calls.firstChild, callSetting('model', call.models), callSetting('voice', call.voices),
      el('p', 'ui-section-sub t-caption', call.configured ? labels.sampleInfo : labels.missing));
  }
  if (cache.peek(scope)) render(cache.peek(scope));
  if (!cache.fresh(scope)) refresh();
  return () => dirty;
}
