import { i18n } from '../../interface/i18n/index.js';
import { closeMenu, el } from '../../interface/components/index.js';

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

export function mountSidebar({ frame, side, pane, expand, collapse, warmRecent }) {
  frame.classList.add('drawer-mode');
  expand.hidden = false;
  const shade = el('div', 'xs-side-shade');
  side.before(shade);
  side.id = 'sessionDrawer';
  side.ariaLabel = i18n.ui.sidebar;
  expand.setAttribute('aria-controls', side.id);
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
    toggle(true);
    warmRecent();
  }
  function close() {
    if (side.hidden) return;
    toggle(false);
  }
  expand.onclick = open;
  collapse.onclick = shade.onclick = close;
  swipe(pane.querySelector('.xs-chat-body'), 1, open);
  swipe(side, -1, close);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || side.hidden || event.isComposing || event.target.matches('input,textarea')) return;
    if (!document.querySelector('.ui-menu,.ui-backdrop,dialog[open]')) close();
  }, true);
  toggle(false);
  return { close, get open() { return !side.hidden; } };
}
