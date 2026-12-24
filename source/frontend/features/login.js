import { i18n } from '../../interface/i18n/index.js';
import { login, answer } from '../chat.js';
import {
  createButton, createFormSection, createSettingRow, el, setFormActions, showToast,
} from '../../interface/components/index.js';
import { copyText } from './clipboard.js';

export function openLogin(modal, provider, method, key, onSuccess, onFinish) {
  const controller = new AbortController();
  const { signal } = controller;
  const oauth = method === 'oauth';
  const text = i18n.login;
  let ctx, section, status, prompt, done;
  let respond;

  function showPage() {
    if (ctx) return;
    ctx = modal.pushSubpage({
      title: oauth ? text.authTitle(provider.name) : text.title(provider.name),
      refreshParent: false,
      onBack: () => controller.abort(),
      render(container, page) {
        section = createFormSection(oauth ? text.steps : i18n.providers.connection);
        status = el('p', 't-caption', text.connecting);
        status.setAttribute('role', 'status');
        section.append(status);
        container.append(section);
        const cancel = createButton(i18n.chat.cancel, { onClick: () => page.back() });
        done = createButton(oauth ? text.done : text.continue, {
          variant: 'submit', onClick: () => respond?.(),
        });
        done.hidden = true;
        setFormActions(container, { secondary: cancel, submit: done });
      },
    });
  }

  function notice(event) {
    showPage();
    status.textContent = event.text || text.authorize;
    if (event.url && URL.canParse(event.url) && new URL(event.url).protocol === 'https:') {
      const open = createButton(text.open, {
        icon: 'externalLink', onClick: () => window.open(event.url, '_blank', 'noopener,noreferrer'),
      });
      section.append(createSettingRow(text.link, open, { description: event.url }));
    }
    if (event.code) {
      const copy = createButton(text.copy, {
        icon: 'copy', onClick: () => copyText(event.code, { button: copy }),
      });
      section.append(createSettingRow(text.deviceCode, copy, { description: event.code }));
    }
  }

  function ask(step) {
    async function submit(value) {
      prompt?.remove();
      if (ctx) {
        done.hidden = true;
        status.textContent = text.waiting;
      }
      try { await answer(step.id, value, signal); }
      catch {
        if (signal.aborted) return;
        showToast(text.submitFailed, 'error');
        controller.abort();
        ctx?.back();
      }
    }
    if (!oauth && step.secret && key) {
      void submit(key);
      key = '';
      return;
    }
    showPage();
    prompt = el('div');
    section.append(prompt);
    if (step.choices) {
      status.textContent = text.chooseMethod;
      for (const choice of step.choices) {
        const button = createButton(choice.label, { onClick: () => submit(choice.id) });
        prompt.append(createSettingRow(choice.description || step.label, button));
      }
      return;
    }
    status.textContent = text.instructions;
    const input = el('input', 'ui-input');
    input.type = step.secret ? 'password' : 'text';
    input.autocomplete = 'off';
    input.placeholder = step.hint || '';
    respond = () => {
      if (step.secret && !input.value.trim()) return input.focus();
      void submit(input.value);
      input.value = '';
    };
    done.hidden = false;
    input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) done.click(); };
    prompt.append(createSettingRow(step.label, input, { fullWidth: true }));
  }

  if (oauth) showPage();
  login(provider.id, method, signal, event => {
    if (signal.aborted) return;
    if (event.type === 'notice') notice(event);
    if (event.type === 'prompt') ask(event);
  }).then(async () => {
    if (signal.aborted) return;
    if (ctx) await ctx.back();
    await onSuccess();
  }).catch(() => {
    if (signal.aborted) return;
    if (!ctx) return showToast(i18n.providers.saveFailed, 'error');
    prompt?.remove();
    done.hidden = true;
    status.textContent = text.failed;
  }).finally(onFinish);
  return controller;
}
