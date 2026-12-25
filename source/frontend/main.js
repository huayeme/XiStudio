import { readSession, traceStartup } from './session.js';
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
if (phone) {
  function fitViewport() {
    const viewport = window.visualViewport;
    if (!viewport || viewport.scale !== 1) return;
    const style = document.documentElement.style;
    style.setProperty('--viewport-height', `${viewport.height}px`);
    style.setProperty('--viewport-top', `${viewport.offsetTop}px`);
  }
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
async function start() {
  const state = await readSession();
  if (!state.authenticated) return showAccess(app, state.setupRequired);
  if (location.pathname === '/interface/login') return location.replace('./');
  const { loadPreferences } = await import('./preferences.js');
  const preferences = await loadPreferences();
  const layout = phone ? await import('./mobile/mobile.js') : await import('./desktop/desktop.js');
  const { mountApp } = await import('./app.js');
  mountApp(app, layout, compact, preferences);
  document.fonts.ready.then(() => traceStartup());
}
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
start().catch(() => { traceStartup(true); showRetry(app); });
