import { i18n } from '../../interface/i18n/index.js';
import { createButton, createFormSection, createIconButton, createPasswordInput, createSelect,
  createSettingRow, el, openConfirmDialog, showToast } from '../../interface/components/index.js';
import { request } from '../session.js';

const text = i18n.voice;

export function renderVoiceSettings(content) {
  const service = createFormSection(text.service);
  const modes = createFormSection(text.modes);
  content.append(service, modes);
  let dirty = false, saved;

  async function refresh(data) {
    service.inert = modes.inert = true;
    try {
      const response = await request('voice', data, AbortSignal.timeout(15000));
      const state = await response.json();
      if (!content.contains(service)) return;
      saved = state;
      render(state);
    } catch {
      if (!content.contains(service)) return;
      showToast(data ? i18n.settings.saveFailed : text.loadFailed, 'error');
      if (!data) service.append(createButton(text.retry, { onClick() { this.remove(); refresh(); } }));
      else if (!('key' in data)) render(saved);
    } finally {
      service.inert = false;
      modes.inert = dirty;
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
      modes.inert = value;
    }
    function showKey() {
      editing(false);
      key.replaceChildren(el('span', 't-caption', text.configured), createButton(i18n.settings.change, { onClick: editKey }));
    }
    function editKey() {
      const { root, input } = createPasswordInput({ placeholder: i18n.providers.apiKey });
      input.ariaLabel = i18n.providers.apiKey;
      input.autocomplete = 'off';
      input.maxLength = 4096;
      const submit = createButton(text.save, { size: 'sm', disabled: true, onClick: () => save({ key: input.value.trim() }) });
      input.oninput = () => {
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
  }
  refresh();
  return () => dirty;
}
