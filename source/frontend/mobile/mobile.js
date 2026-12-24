import { i18n } from '../../interface/i18n/index.js';
import { closeMenu, el } from '../../interface/components/index.js';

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

function swipe(node, direction, run) {
  let start;
  node.addEventListener('touchstart', event => {
    start = null;
    if (event.touches.length !== 1 || event.target.closest('input, textarea, pre, .ui-attachments, [contenteditable]')) return;
    start = event.touches[0];
    if (direction === 1 && start?.clientX > 36) start = null;
  }, { passive: true });
  node.addEventListener('touchcancel', () => { start = null; });
  node.addEventListener('touchend', event => {
    if (!start) return;
    const end = event.changedTouches[0];
    const dx = (end.clientX - start.clientX) * direction;
    if (dx > 55 && dx > 2 * Math.abs(end.clientY - start.clientY)) run();
    start = null;
  });
}

export function mountSidebar({ frame, side, pane, expand, collapse }) {
  frame.classList.add('drawer-mode');
  expand.hidden = false;
  const shade = el('div', 'xs-side-shade');
  side.before(shade);
  side.id = 'sessionDrawer';
  side.ariaLabel = i18n.ui.sidebar;
  expand.setAttribute('aria-controls', side.id);
  let confirmDialog;
  function toggle(open) {
    if (expand.getAttribute('aria-expanded') === String(open)) return;
    closeMenu();
    if (!open && side.contains(document.activeElement)) document.activeElement.blur();
    side.hidden = shade.hidden = !open;
    pane.inert = open;
    expand.setAttribute('aria-expanded', String(open));
    if (side.isConnected) (open ? collapse : expand).focus({ preventScroll: true });
  }
  function open() {
    if (!side.hidden) return;
    document.activeElement.blur();
    history.pushState({ drawer: true }, '');
    toggle(true);
  }
  function close() {
    if (side.hidden) return;
    toggle(false);
    if (history.state?.drawer) history.back();
  }
  expand.onclick = open;
  collapse.onclick = shade.onclick = close;
  swipe(pane.querySelector('.xs-chat-body'), 1, open);
  swipe(side, -1, close);
  window.addEventListener('popstate', () => {
    if (!side.hidden && !history.state?.drawer) {
      if (confirmDialog || document.querySelector('.ui-menu')) {
        history.pushState({ drawer: true }, '');
        if (confirmDialog) confirmDialog.close();
        else closeMenu({ restoreFocus: true });
        return;
      }
    }
    toggle(!!history.state?.drawer);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || side.hidden || event.isComposing || event.target.matches('input,textarea')) return;
    if (!document.querySelector('.ui-menu,.ui-backdrop,dialog[open]')) close();
  }, true);
  toggle(!!history.state?.drawer);
  return { close, setConfirmDialog(dialog) { confirmDialog = dialog; } };
}

export function trackSearch(dialog) {
  history.pushState({ search: true }, '');
  const onBack = () => dialog.close();
  window.addEventListener('popstate', onBack, { once: true });
  return () => {
    window.removeEventListener('popstate', onBack);
    if (history.state?.search) history.back();
  };
}

export function trackSettings(root) {
  const state = { ...history.state, settings: true };
  const push = () => history.pushState(state, '');
  function back() {
    push();
    const target = document.querySelector('.ui-dialog') || root;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  }
  push();
  window.addEventListener('popstate', back);
  return (toChat = false) => {
    window.removeEventListener('popstate', back);
    if (history.state?.settings) history.go(toChat && state.drawer ? -2 : -1);
  };
}
