import { login, answer } from '../chat.js';
import { createButton, createFormSection, createSettingRow, el, showToast } from '../../interface/components/index.js';
import { copyText } from './clipboard.js';

export function openLogin(modal, provider, method, key, onSuccess) {
  const controller = new AbortController();
  const { signal } = controller;
  const status = el('p', 't-caption', '正在连接服务商…');
  status.setAttribute('role', 'status');
  const notices = el('div', 'ui-section');
  const prompt = el('div', 'ui-section');
  const ctx = modal.pushSubpage({
    title: `${provider.name} 登录`,
    onBack: () => controller.abort(),
    render(body) {
      body.append(status, notices, prompt, createButton('取消登录', { onClick: () => ctx.back() }));
    },
  });

  function notice(event) {
    status.textContent = event.text || '请在服务商页面完成授权';
    if (event.code) {
      notices.append(createSettingRow('设备码', [el('code', '', event.code), createButton('复制', {
        onClick: () => copyText(event.code, { message: '设备码已复制' }),
      })]));
    }
    if (event.url && URL.canParse(event.url) && new URL(event.url).protocol === 'https:') {
      const link = el('a', 'ui-btn primary', '打开授权页面');
      link.href = event.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      notices.append(link);
    }
  }

  function ask(step) {
    async function submit(value) {
      prompt.replaceChildren();
      status.textContent = '正在等待服务商确认…';
      try { await answer(step.id, value, signal); }
      catch {
        if (!signal.aborted) {
          showToast('提交失败，请重新登录', 'error');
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
      status.textContent = '请选择登录方式。远程访问建议选择设备码或复制授权码。';
      for (const choice of step.choices) {
        section.append(createButton(choice.label, { onClick: () => submit(choice.id) }));
        if (choice.description) section.append(el('p', 't-caption', choice.description));
      }
      return;
    }
    if (!notices.childElementCount) status.textContent = '请按服务商提示继续';
    const input = el('input', 'ui-input');
    input.type = step.secret ? 'password' : 'text';
    input.autocomplete = 'off';
    input.ariaLabel = step.label;
    input.placeholder = step.hint || '';
    const next = createButton('继续', { variant: 'primary', onClick: () => {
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
    status.textContent = '登录未完成或已超时，请返回后重试。';
  });
}
