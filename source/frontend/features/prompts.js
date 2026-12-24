import { i18n } from '../../interface/i18n/index.js';
import { unavailable } from '../unavailable.js';
import {
  setFormActions, createButton, createFormSection, createIconButton,
  createSwitch, createSwitchRow, el,
} from '../../interface/components/index.js';

function renderPromptInput(body, label, draft, rows) {
  const input = el('textarea', 'ui-textarea');
  input.ariaLabel = label;
  input.rows = rows;
  input.maxLength = 100000;
  input.value = draft.body;
  input.disabled = !draft.enabled;
  input.oninput = () => { draft.body = input.value; };
  const toggle = createSwitch({
    label: i18n.prompts.enable(label), checked: draft.enabled,
    onChange(enabled) {
      draft.enabled = enabled;
      input.disabled = !enabled;
    },
  });
  const section = createFormSection(label, { actions: toggle.root });
  section.append(input);
  body.append(section);
  return draft.enabled ? input : toggle.input;
}

export function openPromptPage(modal, prompt, scope) {
  const title = i18n.prompts[scope];
  const label = scope === 'project' ? i18n.prompts.projectInstructions : i18n.prompts.systemInstructions;
  const draft = structuredClone(prompt);
  const isDirty = () => JSON.stringify(draft) !== JSON.stringify(prompt);
  modal.pushSubpage({
    title, isDirty,
    render(body) {
      renderPromptInput(body, label, draft, 16);

      const save = createButton(i18n.prompts.save, {
        variant: 'submit',
        onClick() {
          unavailable();
        },
      });
      setFormActions(body, { submit: save, isDirty });
    },
  });
}

export function openSessionSettings(item, confirmDiscard) {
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

  const initial = {
    prompt: item.prompt ?? { enabled: true, body: '' },
    tools: item.tools ?? {},
  };
  const draft = structuredClone(initial);
  const field = renderPromptInput(body, i18n.prompts.conversation, draft.prompt, 3);
  const tools = createFormSection(i18n.prompts.tools);
  for (const { name, description } of item.toolCatalog ?? []) {
    const row = createSwitchRow(name, {
      description,
      checked: draft.tools[name],
      onChange(enabled) { draft.tools[name] = enabled; },
    });
    tools.append(row.root);
  }
  body.append(tools);

  const cancel = createButton(i18n.chat.cancel, { onClick: requestClose });
  const save = createButton(i18n.prompts.save, {
    variant: 'submit',
    onClick() {
      unavailable();
    },
  });
  const isDirty = () => JSON.stringify(draft) !== JSON.stringify(initial);
  dialog.append(head, body);
  setFormActions(body, { secondary: cancel, submit: save, isDirty });

  function dismiss() {
    backdrop.remove();
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  }

  async function requestClose() {
    if (isDirty() && !await confirmDiscard()) return;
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
    const last = save.disabled ? cancel : save;
    if (event.key === 'Tab' && (event.shiftKey ? event.target === close || event.target === dialog : event.target === last)) {
      event.preventDefault();
      (event.shiftKey ? last : close).focus();
    }
  };
  backdrop.append(dialog);
  document.body.append(backdrop);
  field.focus({ preventScroll: true });
}
