import { lock, readSession, traceStartup } from './session.js';
import { i18n } from '../interface/i18n/index.js';

const root = document.documentElement;
root.lang = i18n.app.locale;
document.title = i18n.app.name;
const ua = navigator.userAgent;
const desktopSafari = navigator.maxTouchPoints > 1 && /Macintosh/.test(ua);
if (desktopSafari) document.querySelector('meta[name=viewport]').content = 'width=980';
const compact = matchMedia('(max-width: 53.75em)');
const phone = !desktopSafari && (compact.matches ||
  (matchMedia('(width < 61.25em)').matches && /Mobi|iPhone/i.test(ua)));
root.toggleAttribute('data-mobile', phone);
root.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
function fitViewport() {
  const viewport = window.visualViewport;
  if (!viewport || viewport.scale !== 1) return;
  const style = document.documentElement.style;
  style.setProperty('--viewport-height', `${viewport.height}px`);
  style.setProperty('--viewport-top', `${viewport.offsetTop}px`);
}
if (phone) {
  window.visualViewport?.addEventListener('resize', fitViewport);
  window.visualViewport?.addEventListener('scroll', fitViewport);
  fitViewport();
  const sheet = document.getElementById('mobileStyles');
  await new Promise((resolve, reject) => {
    sheet.onload = resolve;
    sheet.onerror = reject;
    sheet.disabled = false;
  });
}
const app = document.getElementById('app');
const { showAccess, showRetry } = await import('./access.js');
let resumeApp, setupRequired;
async function start(state) {
  if (!state.authenticated) {
    setupRequired = state.setupRequired;
    return showAccess(app, setupRequired);
  }
  if (location.pathname === '/interface/login') return location.replace('./');
  const { loadPreferences } = await import('./preferences.js');
  const preferences = await loadPreferences();
  const layout = phone ? await import('./mobile/mobile.js') : await import('./desktop/desktop.js');
  const { mountApp } = await import('./app.js');
  app.replaceChildren();
  resumeApp = mountApp(app, layout, compact, preferences);
  document.fonts.ready.then(() => traceStartup());
}

const ready = readSession().then(start).catch(() => { traceStartup(true); showRetry(app); });
let restoring;
const shield = document.createElement('div');
shield.className = 'xs-session-shield';
shield.setAttribute('role', 'status');
const spinner = document.createElement('span');
spinner.className = 'ui-spinner';

async function verify() {
  if (!restoring || restoring.pending) return;
  const check = restoring;
  check.pending = true;
  clearTimeout(check.retry);
  await ready;
  if (check !== restoring) return;
  let state;
  try {
    const timeout = setTimeout(() => check.controller.abort(), 10000);
    try { state = await readSession(check.controller.signal); }
    finally { clearTimeout(timeout); }
  } catch {
    if (check !== restoring) return;
    check.pending = false;
    shield.replaceChildren(spinner, i18n.access.reconnecting);
    check.controller = new AbortController();
    check.retry = setTimeout(verify, check.delay);
    check.delay = Math.min(10000, check.delay * 2);
    return;
  }
  if (check !== restoring) return;
  restoring = null;
  if (resumeApp && !state.authenticated) return lock();
  shield.remove();
  root.removeAttribute('data-verifying');
  if (phone) fitViewport();
  if (resumeApp) resumeApp();
  else if (state.authenticated || state.setupRequired !== setupRequired) {
    start(state).catch(() => showRetry(app));
  }
}

window.addEventListener('pagehide', event => {
  clearTimeout(restoring?.retry);
  restoring?.controller.abort();
  restoring = null;
  if (!event.persisted) return;
  root.setAttribute('data-verifying', '');
  shield.replaceChildren(spinner);
  document.body.append(shield);
});
window.addEventListener('pageshow', event => {
  if (!event.persisted || restoring) return;
  restoring = { controller: new AbortController(), delay: 1500 };
  verify();
});
window.addEventListener('online', verify);
