import { i18n } from '../interface/i18n/index.js';
import { createButton, createField, createPasswordInput, el } from '../interface/components/index.js';
import { readSession, request } from './session.js';

const text = i18n.access;

function panel(app) {
  const page = el('section', 'xs-access');
  const panel = el('div', 'xs-access-panel');
  panel.append(el('h1', 't-title', i18n.app.name));
  page.append(panel);
  app.replaceChildren(page);
  return panel;
}

export function showRetry(app) {
  panel(app).append(el('p', 't-body', text.failed), createButton(text.retry, { onClick: () => location.reload() }));
}

export function showAccess(app, setup) {
  const form = el('form', 'xs-access-form');
  form.method = 'post';
  form.noValidate = true;
  const alert = el('div', 'ui-field-error');
  alert.setAttribute('role', 'alert');
  function field(name, title, placeholder, autocomplete) {
    const isCode = name === 'code';
    const { input, root } = createPasswordInput(isCode
      ? { placeholder, showLabel: text.showCode, hideLabel: text.hideCode } : { placeholder });
    input.name = name;
    input.id = 'access-' + name;
    input.autocomplete = autocomplete;
    input.spellcheck = false;
    input.autocapitalize = 'none';
    input.required = true;
    const control = createField(root);
    control.errorElement.id = input.id + '-error';
    input.setAttribute('aria-describedby', control.errorElement.id);
    if (setup) {
      const label = el('label', 't-body', title);
      label.htmlFor = input.id;
      control.root.prepend(label);
    } else input.ariaLabel = title;
    input.oninput = () => {
      control.setError('');
      alert.textContent = '';
      if (name === 'password' && confirm) confirm.setError('');
    };
    form.append(control.root);
    return { input, ...control };
  }
  const code = setup && field('code', text.code, text.enterCode, 'one-time-code');
  const password = field('password', setup ? text.setPassword : text.password,
    setup ? text.requirements : text.enterPassword, setup ? 'new-password' : 'current-password');
  const confirm = setup && field('confirm', text.confirm, text.repeat, 'new-password');
  const submit = createButton(setup ? text.initialize : text.login, { variant: 'primary', type: 'submit' });
  form.append(alert, submit);
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    alert.textContent = '';
    const data = { password: password.input.value };
    if (setup) data.code = code.input.value.trim();
    if (setup && !data.code) return code.fail(text.missingCode);
    if (!data.password) return password.fail(text.missingPassword);
    if (setup && !confirm.input.value) return confirm.fail(text.missingConfirm);
    if (setup && data.password !== confirm.input.value) return confirm.fail(text.mismatch);
    submit.setLoading(true);
    const fields = form.querySelectorAll('input');
    for (const input of fields) input.readOnly = true;
    try {
      await request(setup ? 'setup' : 'login', data, AbortSignal.timeout(30000));
      form.reset();
      if ((await readSession()).authenticated) return location.replace('./');
      alert.textContent = text.cookies;
    } catch (error) {
      switch (error.message) {
        case 'INVALID_CODE': return code.fail(text.invalidCode);
        case 'WEAK_PASSWORD': return password.fail(text.weakPassword);
        case 'INVALID_PASSWORD': return password.fail(text.invalidPassword);
        case 'STATE_CHANGED': return location.reload();
        case 'RATE_LIMIT': alert.textContent = text.limited; break;
        case 'FORBIDDEN': {
          const state = await readSession().catch(() => null);
          if (state?.authenticated) return location.replace('./');
          if (state && state.setupRequired !== setup) return location.reload();
          alert.textContent = state ? text.cookies : text.failed;
          break;
        }
        default: alert.textContent = text.failed;
      }
    } finally {
      for (const input of fields) input.readOnly = false;
      submit.setLoading(false);
    }
  };
  panel(app).append(form);
}
