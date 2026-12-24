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
  const sheet = document.getElementById('mobileStyles');
  await new Promise((resolve, reject) => {
    sheet.onload = resolve;
    sheet.onerror = reject;
    sheet.disabled = false;
  });
}
const layout = phone ? await import('./mobile/mobile.js') : await import('./desktop/desktop.js');
const { mountApp } = await import('./app.js');
mountApp(document.getElementById('app'), layout, compact);
