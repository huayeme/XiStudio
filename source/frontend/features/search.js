import { i18n } from '../../interface/i18n/index.js';
import {
  createSearchHighlighter,
  openGlobalSearchDialog,
} from '../../interface/components/index.js';
import { searchableSettings } from './settings-index.js';

export function mountSearch({
  mobile, side, sidebar, chatBody, workspaces, sessionMeta, selectSession, settings,
}) {
  function runGlobalSearch(rawQuery) {
    const q = rawQuery.trim().toLowerCase();
    if (!q) return [{ label: i18n.search.recent, items: workspaces.current.sessions
      .map((item, idx) => ({ type: 'session', idx, title: item.title, meta: sessionMeta(item), archived: item.archived }))
      .filter(item => !item.archived) }];
    const words = q.split(/\s+/);
    const matchText = text => words.every(w => text.toLowerCase().includes(w));

    const sessions = workspaces.current.sessions.map((s, idx) => {
      const turns = s.turns ?? [];
      const detail = s.detail ?? turns.at(-1)?.question ?? '';
      return { ...s, idx, turns, detail };
    }).filter(s => !mobile || !s.archived);
    const titleHits = [];
    const msgHits = [];
    for (const s of sessions) {
      const titleMatch = matchText(s.title);
      const before = msgHits.length;
      for (const [turnIndex, turn] of s.turns.entries()) {
        for (const [role, title] of [['user', turn.question], ['assistant', turn.answer || turn.summary]]) {
          if (!title || !matchText(title) || (titleMatch && title === s.title)) continue;
          msgHits.push({ type: 'message', idx: s.idx, turnIndex, title, role, query: q,
            detail: mobile ? (role === 'user' ? i18n.search.question(s.title) : i18n.search.answer(s.title)) : s.title,
            meta: mobile ? undefined : role === 'user' ? i18n.chat.user : i18n.search.assistant });
        }
      }
      if (titleMatch || (before === msgHits.length && matchText(`${s.title} ${s.detail}`))) {
        titleHits.push({ type: 'session', idx: s.idx, title: s.title,
          detail: s.detail === s.title ? '' : s.detail, meta: sessionMeta(s) });
      }
    }

    const settingHits = mobile ? [] : searchableSettings
      .filter(s => matchText(s.title))
      .slice(0, 6)
      .map(s => ({ type: 'setting', ...s }));

    return [
      { label: i18n.chat.conversation, icon: 'chat', items: titleHits },
      { label: i18n.search.messages, icon: 'fileText', items: msgHits },
      { label: i18n.chat.systemSettings, icon: 'settings', items: settingHits },
    ];
  }

  async function handleGlobalSearchSelect(item) {
    if (item.type === 'session' || item.type === 'message') {
      const target = workspaces.current.sessions[item.idx];
      if (!target) return;
      selectSession(target);
      if (item.type === 'message') {
        const selector = (item.role || target.role) === 'assistant' ? '.xs-msg-ai' : '.xs-msg-user';
        const message = chatBody.querySelectorAll(selector)[item.turnIndex];
        const text = message?.querySelector(':scope > span, :scope > p');
        const mark = text && !text.childElementCount && createSearchHighlighter(item.query)(text);
        const targetNode = mark || message;
        if (targetNode) {
          chatBody.scrollTop += targetNode.getBoundingClientRect().top - chatBody.getBoundingClientRect().top
            - (chatBody.clientHeight - targetNode.offsetHeight) / 2;
        }
      }
    } else if (item.type === 'setting') {
      if (!await settings.openSettingsCategory(item.catId, item.page)) return;
      settings.revealSetting(item);
    }
  }

  const triggerGlobalSearch = () => {
    let untrack;
    const dialog = openGlobalSearchDialog({
      title: i18n.search.global,
      placeholder: mobile ? i18n.search.chatPlaceholder : i18n.search.globalPlaceholder,
      search: runGlobalSearch,
      onSelect: handleGlobalSearchSelect,
      onClose: () => untrack?.(),
    });
    if (mobile) untrack = mobile.trackSearch(dialog);
  };

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    if (event.key.toLowerCase() !== 'k') return;
    if (document.querySelector('.ui-backdrop') || (mobile && !side.hidden)) return;
    if (!mobile) sidebar.close();
    event.preventDefault();
    triggerGlobalSearch();
  });
  return triggerGlobalSearch;
}
