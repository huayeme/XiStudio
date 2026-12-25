import { i18n } from '../../interface/i18n/index.js';
import { request, requestJson } from '../session.js';
import {
  setFormActions, createButton, createFormSection, createIconButton, createSwitch, el, showToast,
} from '../../interface/components/index.js';

const text = i18n.prompts;

function createEditor(scope, item) {
  const path = 'prompt?scope=' + scope + (item?.id ? '&id=' + encodeURIComponent(item.id) : '');
  const pending = item && !item.id;
  const label = text[scope];
  let original, input, toggle, saving = false;
  const isDirty = () => !!original && (input.value !== original.body || toggle.input.checked !== original.enabled);
  const save = createButton(text.save, { variant: 'submit', disabled: true });

  async function render(body, done, cancel) {
    body.textContent = i18n.chat.loading;
    try {
      original = pending ? item.initialPrompt ?? { enabled: true, body: '' } :
        await requestJson(path, undefined, AbortSignal.timeout(15000));
    } catch {
      body.textContent = text.loadFailed;
      return;
    }
    input = el('textarea', 'ui-textarea');
    input.ariaLabel = label;
    input.rows = 16;
    input.maxLength = 100000;
    input.value = original.body;
    original.body = input.value;
    input.disabled = !original.enabled;
    toggle = createSwitch({
      label: text.enable(label), checked: original.enabled,
      onChange(enabled) { input.disabled = !enabled; },
    });
    const section = createFormSection(label, { actions: toggle.root });
    section.append(input);
    body.replaceChildren(section);
    const sync = setFormActions(body, { secondary: cancel, submit: save, isDirty: () => !saving && isDirty() });
    save.onclick = async () => {
      if (saving || !isDirty()) return;
      const draft = { enabled: toggle.input.checked, body: input.value };
      saving = true;
      save.setLoading(true);
      body.inert = true;
      try {
        if (pending) item.initialPrompt = draft;
        else await request(path, draft, AbortSignal.timeout(15000));
        original = draft;
        if (body.isConnected) {
          done();
          showToast(pending ? text.prepared : text.saved, 'success');
        }
      } catch {
        showToast(text.saveFailed, 'error');
      } finally {
        saving = false;
        body.inert = false;
        save.setLoading(false);
        sync();
      }
    };
    if (cancel && body.isConnected) (original.enabled ? input : toggle.input).focus({ preventScroll: true });
  }
  return { render, isDirty, save, get saving() { return saving; } };
}

export function openPromptPage(modal, scope) {
  const editor = createEditor(scope);
  modal.pushSubpage({
    title: text[scope], isDirty: editor.isDirty,
    render(body, ctx) { editor.render(body, () => ctx.back()); },
  });
}

export function openSessionSettings(item, confirmDiscard, mobile) {
  const editor = createEditor('session', item);
  const previousFocus = document.activeElement;
  const backdrop = el('div', 'ui-backdrop');
  const dialog = el('div', 'ui-modal');
  dialog.tabIndex = -1;
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.ariaLabel = i18n.chat.settings;
  const head = el('div', 'ui-topbar ui-modal-head');
  const left = el('div', 'ui-modal-head-left');
  left.append(el('h3', 't-heading', i18n.chat.settings));
  const right = el('div', 'ui-modal-head-right');
  const close = createIconButton('close', { label: i18n.prompts.closeSettings, onClick: requestClose });
  right.append(close);
  head.append(left, right);
  const body = el('div', 'ui-modal-subpage-body');

  const cancel = createButton(i18n.chat.cancel, { onClick: requestClose });
  dialog.append(head, body);

  function dismiss() {
    stopTracking?.();
    backdrop.remove();
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  }

  async function requestClose() {
    if (editor.saving || (editor.isDirty() && !await confirmDiscard())) return;
    dismiss();
  }

  backdrop.onpointerdown = event => {
    if (event.target !== backdrop) return;
    event.preventDefault();
    requestClose();
  };
  dialog.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      requestClose();
    }
    const last = !cancel.isConnected ? close : editor.save.disabled ? cancel : editor.save;
    if (event.key === 'Tab' && (event.shiftKey ? event.target === close || event.target === dialog : event.target === last)) {
      event.preventDefault();
      (event.shiftKey ? last : close).focus();
    }
  };
  backdrop.append(dialog);
  document.body.append(backdrop);
  const stopTracking = mobile?.trackSettings(dialog);
  close.focus({ preventScroll: true });
  editor.render(body, dismiss, cancel);
}
