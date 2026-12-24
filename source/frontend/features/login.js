import { i18n } from '../../interface/i18n/index.js';
import { login, answer } from '../chat.js';
import { createButton, createFormSection, createSettingRow, el, showToast } from '../../interface/components/index.js';
import { copyText } from './clipboard.js';

export function openLogin(modal, provider, method, key, onSuccess) {
  const controller = new AbortController();
  const { signal } = controller;
  const status = el('p', 't-caption', i18n.login.connecting);
  status.setAttribute('role', 'status');
  const notices = el('div', 'ui-section');
  const prompt = el('div', 'ui-section');
  const ctx = modal.pushSubpage({
    title: i18n.login.title(provider.name),
    onBack: () => controller.abort(),
    render(body) {
      body.append(status, notices, prompt, createButton(i18n.login.cancel, { onClick: () => ctx.back() }));
    },
  });

  function notice(event) {
    status.textContent = event.text || i18n.login.authorize;
    if (event.code) {
      notices.append(createSettingRow(i18n.login.deviceCode, [el('code', '', event.code), createButton(i18n.login.copy, {
        onClick: () => copyText(event.code, { message: i18n.login.copied }),
      })]));
    }
    if (event.url && URL.canParse(event.url) && new URL(event.url).protocol === 'https:') {
      const link = el('a', 'ui-btn primary', i18n.login.open);
      link.href = event.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      notices.append(link);
    }
  }

  function ask(step) {
    async function submit(value) {
      prompt.replaceChildren();
      status.textContent = i18n.login.waiting;
      try { await answer(step.id, value, signal); }
      catch {
        if (!signal.aborted) {
          showToast(i18n.login.submitFailed, 'error');
          ctx.back();
        }
      }
    }
    if (step.secret && key && method === 'apikey') {
      submit(key);
      key = '';
      return;
    }
    const section = createFormSection(step.label);
    prompt.replaceChildren(section);
    if (step.choices) {
      status.textContent = i18n.login.chooseMethod;
      for (const choice of step.choices) {
        section.append(createButton(choice.label, { onClick: () => submit(choice.id) }));
        if (choice.description) section.append(el('p', 't-caption', choice.description));
      }
      return;
    }
    if (!notices.childElementCount) status.textContent = i18n.login.instructions;
    const input = el('input', 'ui-input');
    input.type = step.secret ? 'password' : 'text';
    input.autocomplete = 'off';
    input.ariaLabel = step.label;
    input.placeholder = step.hint || '';
    const next = createButton(i18n.login.continue, { variant: 'primary', onClick: () => {
      if (step.secret && !input.value.trim()) return input.focus();
      submit(input.value);
      input.value = '';
    } });
    input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) next.click(); };
    section.append(input, next);
  }

  login(provider.id, method, signal, event => {
    if (signal.aborted) return;
    if (event.type === 'notice') notice(event);
    if (event.type === 'prompt') ask(event);
  }).then(() => {
    if (!signal.aborted) onSuccess();
  }).catch(() => {
    if (signal.aborted) return;
    notices.replaceChildren();
    prompt.replaceChildren();
    status.textContent = i18n.login.failed;
  });
}
