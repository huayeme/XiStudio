import { unavailable } from '../unavailable.js';
import {
  setFormActions, createButton, createFormSection, createIconButton, createReadOnlyText,
  createSwitch, createSwitchRow, el,
} from '../../interface/components/index.js';

function renderPromptInput(body, label, draft, { rows, onChange }) {
  const input = el('textarea', 'ui-textarea');
  input.ariaLabel = label;
  input.rows = rows;
  input.maxLength = 100000;
  input.value = draft.body;
  input.disabled = !draft.enabled;
  input.oninput = () => {
    draft.body = input.value;
    onChange?.();
  };
  const toggle = createSwitch({
    label: '启用' + label, checked: draft.enabled,
    onChange(enabled) {
      draft.enabled = enabled;
      input.disabled = !enabled;
      onChange?.();
    },
  });
  const section = createFormSection(label, { actions: toggle.root });
  section.append(input);
  body.append(section);
  return draft.enabled ? input : toggle.input;
}

function renderProjectPrompt(body, draft, sources) {
  const combinedSection = createFormSection('合并后的提示词');
  const output = createReadOnlyText({ label: '合并后的提示词' });
  combinedSection.append(output);

  function updateCombinedPrompt() {
    const parts = [
      draft.enabled && draft.body.trim(),
      ...sources.filter(file => draft.files[file.path]).map(file => file.text),
    ];
    output.textContent = parts.filter(Boolean).join('\n') || '暂无内容';
  }

  renderPromptInput(body, '项目指令', draft, { rows: 3, onChange: updateCombinedPrompt });
  for (const [index, file] of sources.entries()) {
    const label = '使用' + file.label;
    const content = createReadOnlyText({ label: file.label + ' 正文（只读）', text: file.text });
    content.id = 'workspace-prompt-file-' + index;
    content.hidden = !draft.files[file.path];
    const include = createSwitch({
      label,
      checked: draft.files[file.path],
      onChange(value) {
        draft.files[file.path] = value;
        content.hidden = !value;
        updateCombinedPrompt();
      },
    });
    include.input.setAttribute('aria-controls', content.id);
    const section = createFormSection(label, { actions: include.root });
    section.append(content);
    body.append(section);
  }
  body.append(combinedSection);
  updateCombinedPrompt();
}

export function openPromptPage(modal, prompt, sources) {
  const title = sources ? '项目提示词' : '系统提示词';
  const draft = structuredClone(prompt);
  const isDirty = () => JSON.stringify(draft) !== JSON.stringify(prompt);
  modal.pushSubpage({
    title, isDirty,
    render(body, ctx) {
      if (sources) renderProjectPrompt(body, draft, sources);
      else renderPromptInput(body, '系统指令', draft, { rows: 16 });

      const save = createButton('保存', {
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
  dialog.ariaLabel = '对话设置';
  const head = el('div', 'ui-topbar ui-modal-head');
  const left = el('div', 'ui-modal-head-left');
  left.append(el('h3', 't-heading', '对话设置'));
  const right = el('div', 'ui-modal-head-right');
  const close = createIconButton('close', { label: '关闭对话设置', onClick: requestClose });
  right.append(close);
  head.append(left, right);
  const body = el('div', 'ui-modal-subpage-body');

  const initial = {
    prompt: item.prompt ?? { enabled: true, body: '' },
    tools: item.tools ?? {},
  };
  const draft = structuredClone(initial);
  const field = renderPromptInput(body, '对话提示词', draft.prompt, { rows: 3 });
  const tools = createFormSection('工具');
  for (const { name, description } of item.toolCatalog ?? []) {
    const row = createSwitchRow(name, {
      description,
      checked: draft.tools[name],
      onChange(enabled) { draft.tools[name] = enabled; },
    });
    tools.append(row.root);
  }
  body.append(tools);

  const cancel = createButton('取消', { onClick: requestClose });
  const save = createButton('保存', {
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
