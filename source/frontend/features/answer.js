import { Lexer } from '../marked.js';
import { i18n } from '../../interface/i18n/index.js';
import { createIconButton, el, iconEl } from '../../interface/components/index.js';
import { copyText } from './clipboard.js';

function inline(node, tokens) {
  for (const token of tokens) {
    if (['strong', 'em', 'del'].includes(token.type)) node.append(inline(el(token.type), token.tokens));
    else if (token.type === 'codespan') node.append(el('code', '', token.text));
    else if (token.type === 'br') node.append(el('br'));
    else if (token.type === 'link' && /^https?:\/\//i.test(token.href)) {
      const link = inline(el('a'), token.tokens);
      Object.assign(link, { href: token.href, target: '_blank', rel: 'noopener noreferrer' });
      node.append(link);
    } else node.append(token.type === 'escape' ? token.text : token.raw);
  }
  return node;
}

function markdown(text) {
  const parts = [];
  try {
    for (const token of Lexer.lex(text)) {
      if (token.type === 'space') continue;
      if (token.type === 'code') {
        const code = el('div', 'xs-code');
        const header = el('div', 'xs-code-head');
        const copy = createIconButton('copy', { label: i18n.chat.copyCode, size: 'sm',
          onClick: event => copyText(token.text, { button: event.currentTarget }) });
        header.append(el('span', 't-caption', token.lang), copy);
        code.append(header, el('pre', '', token.text));
        parts.push(code);
      } else if (token.type === 'table') {
        const table = el('table', 'ui-table');
        const head = table.createTHead().insertRow();
        for (const cell of token.header) head.append(inline(el('th'), cell.tokens));
        const body = table.createTBody();
        for (const cells of token.rows) {
          const row = body.insertRow();
          for (const cell of cells) row.append(inline(el('td'), cell.tokens));
        }
        parts.push(table);
      } else {
        const paragraph = el('p', token.type === 'heading' ? 't-heading' : 't-body');
        parts.push(inline(paragraph, token.tokens ?? Lexer.lexInline(token.raw.trimEnd())));
      }
    }
  } catch {
    return [el('p', 't-body', text)];
  }
  return parts;
}

function detail(part, appearance) {
  const panel = el('details', 'ui-details');
  const summary = el('summary');
  const arrow = el('span', 'ui-details-chev');
  arrow.append(iconEl('chevronRight'));
  const body = el('div', 'ui-details-body');
  panel.append(summary, body);
  summary.append(arrow);
  if (part.role === 'thinking') {
    panel.dataset.thinking = '';
    panel.hidden = !appearance.thinking;
    panel.open = true;
    summary.append(i18n.settings.thinking);
    return { panel, update() { body.textContent = part.text; } };
  }
  panel.open = appearance.tools === 'expanded';
  const meta = el('span', 'ui-details-meta');
  summary.append(el('span', 'ui-details-badge', part.name), meta);
  const output = el('pre');
  body.append(i18n.chat.toolInput, el('pre', '', JSON.stringify(part.args, null, 2)), i18n.chat.toolOutput, output);
  return { panel, update() {
    panel.classList.toggle('running', part.status === 'running');
    panel.classList.toggle('error', part.status === 'failed');
    meta.textContent = i18n.chat.toolStatus[part.status];
    output.textContent = part.text;
  } };
}

const streams = new WeakMap();

export function updateAnswer(turn, part, appearance) {
  const stream = streams.get(turn);
  if (!stream) return;
  let update = stream.updates.get(part);
  if (!update) {
    if (part.role === 'assistant') {
      const paragraph = el('p', 't-body');
      const text = document.createTextNode('');
      paragraph.append(text);
      stream.cursor.before(paragraph);
      update = () => { text.data = part.text; };
    } else {
      const view = detail(part, appearance);
      stream.cursor.before(view.panel);
      update = view.update;
    }
    stream.updates.set(part, update);
  }
  update();
}

export function renderAnswer(turn, appearance) {
  if (turn.pending) {
    const cursor = el('span', 'xs-cursor');
    const fragment = document.createDocumentFragment();
    fragment.append(cursor);
    streams.set(turn, { cursor, updates: new Map() });
    for (const part of turn.parts) updateAnswer(turn, part, appearance);
    return [fragment];
  }
  return turn.parts.flatMap(part => {
    if (part.role === 'assistant') return markdown(part.text);
    const view = detail(part, appearance);
    view.update();
    return [view.panel];
  });
}
