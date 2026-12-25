import { createCache } from '../cache.js';
import { createButton, el } from '../../interface/components/index.js';
import { i18n } from '../../interface/i18n/index.js';

export function createTimeline(body, active, scope, loadPage, buildTurn) {
  const recent = createCache(3);
  let view, scrollTimer, previousTop = 0;
  function positionKey(item) { return 'xs:position:' + JSON.stringify(scope(item)); }
  function saved(item) {
    if (!item.id) return;
    try { return JSON.parse(sessionStorage.getItem(positionKey(item))); } catch { return null; }
  }
  function capture() {
    if (!view?.stream.isConnected || !view.nodes.size || !body.clientHeight) return;
    const top = body.scrollTop;
    if (!view.after.isConnected && body.scrollHeight - top - body.clientHeight < 48) return { bottom: true };
    const edge = body.getBoundingClientRect().top;
    const anchors = view.anchors;
    let lo = 0, hi = anchors.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (anchors[mid].getBoundingClientRect().bottom > edge) hi = mid;
      else lo = mid + 1;
    }
    const node = anchors[lo];
    return { top, anchor: node?.dataset.anchor, offset: node ? node.getBoundingClientRect().top - edge : 0 };
  }
  function save() {
    clearTimeout(scrollTimer);
    const position = capture();
    if (!view?.item.id || !position) return;
    try { sessionStorage.setItem(positionKey(view.item), JSON.stringify(position)); } catch {}
  }
  function restore(position) {
    if (!view) return;
    const node = position?.anchor && view.anchors.find(child => child.dataset.anchor === position.anchor);
    if (node) body.scrollTop += node.getBoundingClientRect().top - body.getBoundingClientRect().top - position.offset;
    else if (position && !position.bottom && !position.anchor) body.scrollTop = position.top ?? 0;
    else body.scrollTop = body.scrollHeight;
    previousTop = body.scrollTop;
  }
  function pageButton(direction) {
    const button = createButton(i18n.history[direction], { variant: 'ghost', size: 'sm', onClick: () => loadPage(direction) });
    button.classList.add('xs-history-page');
    button.dataset.page = direction;
    return button;
  }
  function render(item, placeholder) {
    if (view?.item !== item) {
      view = item?.id ? recent.peek(scope(item)) : null;
      if (item && !view) view = { item, stream: el('div', 'xs-stream'), nodes: new Map(),
        before: pageButton('before'), after: pageButton('after') };
      body.replaceChildren();
      if (view) body.append(view.stream);
    }
    if (!view) return [];
    if (item.id) recent.put(scope(item), view);
    const { stream, before, after } = view;
    for (const button of [before, after]) {
      const busy = item.paging === button.dataset.page;
      if (button.disabled !== busy) button.setLoading(busy);
    }
    const nodes = new Map();
    const children = [];
    if (item.before) children.push(before);
    for (const turn of item.turns ?? []) {
      let row = view.nodes.get(turn);
      if (!row || turn.pending) row = buildTurn(turn);
      if (turn.id && !row.user.dataset.anchor) {
        row.user.dataset.anchor = turn.id + ':user';
        row.reply.dataset.anchor = turn.id + ':reply';
      }
      nodes.set(turn, row);
      children.push(row.user, row.reply);
    }
    if (placeholder) children.push(placeholder);
    if (item.after && !item.sending) children.push(after);
    view.nodes = nodes;
    view.anchors = children.filter(node => !node.hidden && node.dataset.anchor);
    const retained = new Set(children);
    for (const child of [...stream.children]) if (!retained.has(child)) child.remove();
    let cursor = stream.firstChild;
    for (const child of children) {
      if (child !== cursor) stream.insertBefore(child, cursor);
      else cursor = cursor.nextSibling;
    }
    return nodes.values();
  }
  function loading(item, direction, value) {
    if (view?.item === item) view[direction].setLoading(value);
  }
  body.addEventListener('scroll', () => {
    if (!view || view.item !== active() || !view.nodes.size) return;
    const top = body.scrollTop;
    const delta = top - previousTop;
    previousTop = top;
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(save, 120);
    if (delta < 0 && top < 140 && view.item.before) loadPage('before');
    if (delta > 0 && body.scrollHeight - top - body.clientHeight < 140 && view.item.after) loadPage('after');
  }, { passive: true });
  window.addEventListener('pagehide', save);
  function clearInactive() { recent.invalidate(); }
  return { render, loading, capture, restore, saved, save, clearInactive };
}
