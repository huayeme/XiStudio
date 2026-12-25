import { cache } from './cache.js';
import { createTimeline } from './features/timeline.js';
import { i18n } from '../interface/i18n/index.js';
import { logoutSite } from './session.js';
import { renderAnswer, updateAnswer } from './features/answer.js';
import * as chats from './chat.js';
import { unavailable } from './unavailable.js';
import {
  closeMenu,
  createActionBar,
  createAttachmentBar,
  createButton,
  createIconButton,
  createSettingRow,
  el,
  iconEl,
  openConfirmDialog,
  openPopoverMenu,
  showToast,
} from '../interface/components/index.js';
import { openHistory } from './features/history.js';
import { openSessionSettings } from './features/prompts.js';
import { createWorkspaceStore } from './features/workspace.js';
import { copyText } from './features/clipboard.js';
import { mountSearch } from './features/search.js';
import { createVoiceInput } from './features/voice.js';
import { createSettings } from './features/settings.js';
import { archiveEntry, importEntry } from './features/settings-index.js';

const root = document.documentElement;

export function mountApp(app, layout, compact, preferences) {
  const mobile = root.hasAttribute('data-mobile') ? layout : null;
  let activeSession = { mode: 'empty' };
  let sidebar;
  const { profile: profileState, appearance } = preferences;
  let syncModel, syncComposer;

  const frame = el('div', 'xs-app-frame');

  const side = el('aside', 'xs-side');
  const sideHead = el('div', 'ui-topbar xs-side-head');
  const collapseSideBtn = createIconButton('sidebar', {
    label: i18n.chat.collapseSidebar,
  });
  function confirmDiscardChanges() {
    return new Promise(resolve => {
      openConfirmDialog({
        title: i18n.chat.discardTitle,
        description: i18n.chat.discardWarning,
        tone: 'danger',
        onConfirm: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
  }

  const workspaceName = el('span', 'xs-side-name t-heading');
  const workspaces = createWorkspaceStore();
  function syncWorkspaceName() {
    workspaceName.title = workspaceName.textContent = workspaces.current.name;
  }
  syncWorkspaceName();
  sideHead.append(workspaceName, collapseSideBtn);

  const newBtn = createButton(i18n.chat.create, { icon: 'newChat', onClick: startBlankChat });
  newBtn.classList.add('xs-side-new');
  function startBlankChat() {
    selectSession(null);
  }

  const sideList = el('div', 'xs-side-list');
  const sessionViews = new Map();
  let historyView;
  const sessions = workspaces.current.sessions;
  let selectionKey;
  function remember() {
    if (!selectionKey) return;
    if (activeSession.id) sessionStorage.setItem(selectionKey, activeSession.id);
    else sessionStorage.removeItem(selectionKey);
  }

  async function loadWorkspace() {
    try {
      const { workspace, name, chats: rows } = await chats.list();
      Object.assign(workspaces.current, { dir: workspace, name });
      syncWorkspaceName();
      selectionKey = 'xs:chat:' + workspace;
      for (const row of rows) sessions.push({
        ...row, mode: 'chat', title: row.title || i18n.chat.newTitle,
        time: new Date(row.updatedAt).toLocaleDateString(), generation: row.busy ? 'running' : null,
      });
      renderSessions();
      const saved = sessions.find(item => item.id === sessionStorage.getItem(selectionKey));
      const blank = activeSession.mode === 'empty' && !activeSession.messageDraft &&
        !activeSession.initialPrompt && !attachmentDrafts.get(activeSession)?.files.length;
      if (saved && blank && !document.querySelector('.ui-backdrop')) selectSession(saved);
      else if (activeSession.id) remember();
      if (sidebar.open) warmRecent();
    } catch (error) { showToast(chats.errorText(error), 'error'); }
  }

  function scope(item) {
    return ['history', workspaces.current.dir, item.id];
  }

  function loadHistory(item) {
    if (!item.id || item.sending || item.loading || item.paging) return;
    if (item.after && item.generation !== 'running') return;
    if (item.turns && item.generation !== 'running' && item.generation !== 'error' &&
      cache.fresh(scope(item))) return;
    refresh(item);
  }

  function warmRecent() {
    if (navigator.connection?.saveData) return;
    for (const item of sessions.filter(item => !item.archived && item !== activeSession).slice(0, 2)) {
      if (!item.turns && item.generation !== 'running' && item.generation !== 'error') loadHistory(item);
    }
  }

  function mergeHistory(item, page, direction) {
    const incoming = chats.toTurns(page.messages, page.paging.ids);
    return chats.mergeTurns(item, incoming, page.paging, direction);
  }

  async function loadPage(direction) {
    const item = activeSession;
    const cursor = item[direction];
    if (!cursor || item.loading || item.sending || item.paging || closePromptEditor) return;
    item.paging = direction;
    timeline.loading(item, direction, true);
    try {
      const page = await chats.historyOf(scope(item), direction, cursor);
      if (item[direction] !== cursor || item.sending || (item === activeSession && closePromptEditor)) return;
      mergeHistory(item, page, direction);
      if (direction === 'after' && !item.after) {
        item.model = page.model;
        item.generation = page.busy ? 'running' : 'done';
        sessionViews.get(item)?.();
      }
      if (item === activeSession) renderAppFrame(true);
    } catch (error) {
      if (item === activeSession && error.name !== 'AbortError') showToast(chats.errorText(error), 'error');
    } finally {
      item.paging = null;
      timeline.loading(item, direction, false);
      if (!item.sending && item.generation === 'running' && !item.poll) {
        item.poll = setTimeout(() => refresh(item), 1500);
      }
    }
  }

  async function refresh(item) {
    clearTimeout(item.poll);
    item.poll = null;
    if (item.loading || item.sending || item.paging) return;
    const previous = item.generation;
    const anchor = !item.turns && timeline.saved(item)?.anchor?.split(':')[0];
    let changed = false;
    item.loading = true;
    try {
      const page = await chats.historyOf(scope(item), anchor ? 'around' : null, anchor, true);
      if (anchor && !page.paging.after) cache.put(scope(item), page);
      item.model = page.model;
      item.thinking ??= page.thinking;
      // Poll status without moving readers from an older page to the latest one.
      if (!item.after || previous === 'error') changed = mergeHistory(item, page);
      item.generation = page.busy ? 'running' : 'done';
      if (page.busy && (activeSession === item || previous === 'running')) {
        item.poll = setTimeout(() => refresh(item), 1500);
      }
    } catch (error) {
      if (error.name === 'AbortError') return;
      item.generation = 'error';
      if (item === activeSession && item.turns) showToast(chats.errorText(error), 'error');
    } finally {
      item.loading = false;
      sessionViews.get(item)?.();
      if (activeSession === item) {
        if (changed || !item.turns || previous !== item.generation) renderAppFrame(true);
        else syncModel();
      }
    }
  }

  async function stopReply(item) {
    if (item.upload) return item.upload.abort();
    if (!item.id || (!item.accepted && item.sending)) {
      item.stopRequested = true;
      return;
    }
    try { await chats.stop(item.id); }
    catch (error) { showToast(chats.errorText(error), 'error'); }
  }

  async function sendMessage(item, text, files, spoken) {
    if (item.sending || item.loading || (!text && !files.length)) return;
    closePromptEditor?.();
    const { choice, hint } = composerModel(item.selection ?? item.model);
    if (!choice) return showToast(hint);
    clearTimeout(item.poll);
    item.poll = null;
    if (item.id) cache.invalidate(...scope(item));
    const quote = spoken ? null : item.quoteDraft;
    const question = quote ? `> ${quote}\n\n${text}` : text;
    const turn = { question, attachments: files, answer: '', parts: [], pending: true };
    if (!spoken) attachmentDrafts.get(item).clear();
    item.turns ??= [];
    item.turns.push(turn);
    item.title ||= (text || files[0].name).slice(0, 64);
    Object.assign(item, { mode: 'chat', generation: 'running', time: i18n.chat.justNow, sending: true,
      accepted: false, stopRequested: false, ...(spoken ? {} : { messageDraft: '', quoteDraft: '' }) });
    const index = sessions.indexOf(item);
    if (index >= 0) sessions.splice(index, 1);
    sessions.unshift(item);
    renderSessions();
    renderAppFrame(false, true);
    if (!spoken && !mobile) chatFoot.querySelector('textarea')?.focus({ preventScroll: true });
    try {
      item.upload = new AbortController();
      const tokens = await chats.upload(files, item.id, item.upload.signal);
      item.upload.signal.throwIfAborted();
      delete item.upload;
      const result = await chats.send(item.id ?? null, question, choice.ref, item.initialPrompt, tokens, item.thinking, id => {
        delete item.initialPrompt;
        item.id = id;
        item.accepted = true;
        if (item === activeSession) remember();
        if (item.stopRequested) stopReply(item);
      }, event => {
        const part = chats.applyEvent(turn, event);
        if (spoken && event.type === 'delta') spoken(event.text);
        if (item !== activeSession || !part) return;
        const atBottom = chatBody.scrollHeight - chatBody.scrollTop - chatBody.clientHeight < 48;
        updateAnswer(turn, part, appearance);
        if (atBottom) chatBody.scrollTop = chatBody.scrollHeight;
      });
      item.model = result.model;
      item.thinking = result.thinking;
      item.selection = null;
      mergeHistory(item, result);
      cache.put(scope(item), result);
      cache.invalidate('chats');
      item.generation = result.status;
      item.unread = item !== activeSession;
      if (result.status === 'truncated') showToast(i18n.chat.lengthLimit);
      if (spoken) return result.status;
    } catch (error) {
      item.generation = 'error';
      item.turns.pop();
      if (!spoken && !item.quoteDraft) item.quoteDraft = quote;
      if (!spoken) item.messageDraft = [item.quoteDraft === quote ? text : question, item.messageDraft].filter(Boolean).join('\n');
      const draft = attachmentDrafts.get(item);
      if (files.length) {
        const pending = draft.files;
        draft.clear();
        draft.addFiles([...files, ...pending]);
      }
      if (!item.upload?.signal.aborted) showToast(chats.errorText(error), 'error');
      if (error.message === 'NO_MODEL' || error.message === 'MODEL_UNAVAILABLE') settings.loadCatalog();
      if (!item.id) {
        sessions.splice(sessions.indexOf(item), 1);
        item.mode = 'empty';
        item.title = '';
        renderSessions();
      }
    } finally {
      delete item.upload;
      item.sending = false;
      sessionViews.get(item)?.();
      if (item === activeSession) renderAppFrame(true);
    }
    if (item.generation === 'error' && item.id) await refresh(item);
  }

  function sessionMeta(item) {
    if (item.compaction) return i18n.chat.compacting;
    if (item.generation === 'running') return i18n.chat.generating;
    if (item.generation === 'stopped') return i18n.chat.stopped;
    return item.time;
  }

  function selectSession(item) {
    sidebar.close();
    const previous = activeSession;
    closePromptEditor?.();
    timeline.save();
    activeSession = item ?? { mode: 'empty' };
    activeSession.unread = false;
    remember();
    if (item) loadHistory(item);
    sessionViews.get(previous)?.();
    sessionViews.get(activeSession)?.();
    historyView?.syncCurrent();
    renderAppFrame();
  }

  function renderSessions() {
    sessionViews.clear();
    sideList.replaceChildren();
    const visible = workspaces.current.sessions.filter(item => !item.archived);
    const favorites = visible.filter(item => item.starred);
    const recent = visible.filter(item => !item.starred);
    function group(label, items) {
      sideList.append(el('div', 'xs-side-group ui-section-head t-group', label));
      items.forEach(appendSession);
    }
    if (favorites.length) group(i18n.chat.favorite, favorites);
    if (recent.length || !favorites.length) group(i18n.chat.recent, recent);
  }


  function setSessionTitle(node, text) {
    node.title = text;
    const base = text.replace(i18n.chat.branchSuffix, '');
    if (base === text) {
      node.textContent = text;
      return;
    }
    const line = el('span', 'xs-branch-title');
    line.append(el('span', '', base), text.slice(base.length));
    node.replaceChildren(line);
  }

  function renameSession(item, title) {
    const input = el('input', 'xs-sess-title t-body');
    input.ariaLabel = i18n.chat.title;
    input.value = item.title;
    input.onclick = event => event.stopPropagation();
    input.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') input.value = item.title;
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        input.blur();
        title.focus({ preventScroll: true });
      }
    };
    input.onblur = () => {
      item.title = input.value.trim() || item.title;
      setSessionTitle(title, item.title);
      input.replaceWith(title);
      if (activeSession === item) setSessionTitle(chatTitle, item.title);
    };
    title.replaceWith(input);
    input.select();
  }

  function renderPrivacy(content) {
    const importRow = createSettingRow(importEntry.title, createButton(i18n.chat.chooseFile, { onClick: unavailable }));
    const rows = [
      createSettingRow(archiveEntry.title, createButton(i18n.chat.manage, { onClick: showHistory })),
      importRow,
    ];
    if (mobile) {
      const section = el('div', 'ui-section');
      section.append(...rows);
      content.append(section);
    } else content.append(...rows);
  }

  function showHistory() {
    historyView = openHistory(settingsModal, {
      title: archiveEntry.title,
      workspace: workspaces.current,
      createRow: createSessionRow,
      onLeave() { historyView = null; },
      async onOpen(item) {
        await settingsModal.requestClose();
        if (!settingsModal.root.isConnected) selectSession(item);
      },
      onRestore: unavailable,
      onDelete: deleteSessions,
      onExport: (trigger, items) => openPopoverMenu({
        trigger, above: true, groups: [{ items: exportOptions }],
        onSelect: unavailable,
      }),
    });
  }

  function deleteSessions(items) {
    const single = items.length === 1;
    openConfirmDialog({
      title: single ? i18n.chat.deleteTitle : i18n.chat.deleteManyTitle(items.length),
      description: single ? i18n.chat.deleteWarning(items[0].title) : i18n.chat.deleteManyWarning,
      onConfirm: unavailable,
    });
  }

  const exportOptions = Object.entries(i18n.chat.formats).map(([value, format]) => ({
    value, label: i18n.chat.exportFormat(format), icon: 'download',
  }));

  function openSessionMenu(item, trigger, title) {
    openPopoverMenu({
      trigger,
      groups: [
        { items: [
          { value: 'rename', label: i18n.chat.rename, icon: 'edit' },
          { value: 'star', label: item.starred ? i18n.chat.unfavorite : i18n.chat.favorite, icon: 'star' },
          { value: 'settings', label: i18n.chat.settings, icon: 'settings' },
          ...mobile ? [] : [
            { value: 'compact', label: i18n.chat.compact, icon: 'minimize' },
          ],
        ] },
        ...mobile ? [] : [{ dividerBefore: true, items: exportOptions }],
        { dividerBefore: true, items: [
          ...mobile ? [] : [{ value: 'archive', label: i18n.chat.archive, icon: 'archive' }],
          { value: 'delete', label: i18n.chat.deleteChat, icon: 'trash' },
        ] },
      ],
      onSelect(option) {
        const { value } = option;
        if (value === 'rename') return queueMicrotask(() => renameSession(item, title));
        if (value === 'settings') return openSessionSettings(item, confirmDiscardChanges);
        if (value === 'compact') return unavailable();
        if (value === 'delete') return deleteSessions([item]);
        if (value === 'archive') return unavailable();
        unavailable();
      },
    });
  }

  function createSessionRow(item, tag = 'div') {
    const root = el(tag, 'xs-sess ui-option');
    const main = el('span', 'xs-sess-main');
    const title = el(tag === 'div' ? 'button' : 'span', 'xs-sess-title t-body');
    const opener = tag === 'div' ? title : root;
    if (tag !== 'label') opener.type = 'button';
    const time = el('span', 'xs-sess-time t-meta');
    main.append(title, time);
    root.append(main);

    function sync() {
      if (tag !== 'label') {
        root.classList.toggle('active', activeSession === item);
        opener.setAttribute('aria-current', String(activeSession === item));
      }
      setSessionTitle(title, item.title);
      time.textContent = item.generation === 'running' ? i18n.chat.justNow : sessionMeta(item);
    }
    return { root, title, sync };
  }

  function appendSession(item) {
    const { root: row, title, sync } = createSessionRow(item);
    let hover;
    row.onpointerenter = event => {
      if (event.pointerType !== 'mouse' || navigator.connection?.saveData || item.turns || item === activeSession) return;
      hover = setTimeout(() => { if (item !== activeSession && row.isConnected && row.matches(':hover')) loadHistory(item); }, 150);
    };
    row.onpointerleave = () => clearTimeout(hover);
    row.onpointerdown = event => {
      clearTimeout(hover);
      if (event.button === 0 && item !== activeSession && !event.target.closest('.xs-sess-acts')) loadHistory(item);
    };
    row.onclick = () => {
      if (item === activeSession && (mobile || sidebar.open)) return sidebar.close();
      selectSession(item);
    };

    const acts = el('div', 'xs-sess-acts');
    const more = createIconButton('moreHorizontal', {
      label: i18n.chat.more, size: 'sm',
      onClick(event) {
        event.stopPropagation();
        openSessionMenu(item, more, title);
      },
    });
    const moreIcon = more.firstElementChild;
    more.setAttribute('aria-haspopup', 'listbox');
    more.setAttribute('aria-expanded', 'false');
    more.onkeydown = event => {
      if (event.key !== 'Escape' || more.ariaExpanded !== 'true') return;
      closeMenu();
      title.focus({ preventScroll: true });
    };
    function syncRow() {
      sync();
      const compacting = Boolean(item.compaction);
      const running = item.generation === 'running' || compacting;
      acts.replaceChildren();
      if (running) {
        const spinner = el('span', 'ui-spinner');
        spinner.setAttribute('role', 'img');
        spinner.ariaLabel = compacting ? i18n.chat.compacting : i18n.chat.running;
        acts.append(spinner);
        return;
      }
      const dot = item.unread ? el('span', 'ui-dot accent') : null;
      if (dot) {
        dot.setAttribute('role', 'img');
        dot.ariaLabel = i18n.chat.unread;
        if (mobile) return acts.append(dot);
      }
      more.replaceChildren(dot ?? moreIcon);
      more.title = more.ariaLabel = dot ? i18n.chat.unreadMore : i18n.chat.more;
      acts.append(more);
    }
    sessionViews.set(item, syncRow);
    syncRow();
    row.append(acts);
    sideList.append(row);
  }
  renderSessions();

  function confirmLogout() {
    openConfirmDialog({
      title: i18n.security.logoutTitle,
      description: i18n.security.logoutText,
      tone: 'danger',
      onConfirm() {
        logoutSite().catch(() => showToast(i18n.security.logoutFailed, 'error'));
      },
    });
  }

  const sideFoot = el('div', 'xs-side-foot');
  const sideAvatar = el('span', 'xs-avatar');
  sideAvatar.setAttribute('aria-hidden', 'true');
  const sideUser = el('span', 'xs-side-user');
  function syncProfile(avatar) {
    const { displayName, avatar: customAvatar } = profileState;
    sideUser.title = sideUser.textContent = displayName;
    sideAvatar.textContent = customAvatar ? '' : Array.from(displayName)[0].toUpperCase();
    sideAvatar.classList.toggle('photo', Boolean(customAvatar));
    sideAvatar.style.backgroundImage = customAvatar ? `url(${customAvatar})` : '';
    if (avatar) {
      avatar.textContent = sideAvatar.textContent;
      avatar.className = sideAvatar.className;
      avatar.style.backgroundImage = sideAvatar.style.backgroundImage;
    }
  }
  syncProfile();
  sideFoot.append(sideAvatar, sideUser);
  sideFoot.append(createIconButton('settings', {
    label: i18n.chat.systemSettings, onClick: () => openSettingsCategory(),
  }));
  sideFoot.append(createIconButton('logout', { label: i18n.security.logout, onClick: confirmLogout }));
  side.append(sideHead, newBtn, sideList, sideFoot);

  const pane = el('div', 'xs-chat-pane');
  const chatTop = el('div', 'ui-topbar xs-chat-top');
  const chatTopLeft = el('div', 'xs-chat-top-left');
  const chatTopRight = el('div', 'xs-chat-top-right');
  const expandSideBtn = createIconButton('sidebar', {
    label: i18n.chat.expandSidebar,
  });
  expandSideBtn.hidden = true;
  const chatTitle = el('span', 't-heading', i18n.chat.newTitle);
  chatTopLeft.append(expandSideBtn, chatTitle);

  const globalSearchBtn = createIconButton('search', {
    label: mobile ? i18n.chat.search : i18n.chat.shortcut,
    onClick: () => triggerGlobalSearch(),
  });
  globalSearchBtn.setAttribute('aria-haspopup', 'dialog');
  globalSearchBtn.setAttribute('aria-keyshortcuts', 'Control+K Meta+K');
  chatTopRight.append(globalSearchBtn);

  chatTop.append(chatTopLeft, chatTopRight);

  const chatBody = el('div', 'xs-chat-body');
  const chatFoot = el('div', 'xs-chat-foot');
  let chatHeight = 0;
  new ResizeObserver(() => {
    const height = chatBody.clientHeight;
    if (height < chatHeight && chatBody.scrollHeight - chatBody.scrollTop <= chatHeight + 1) {
      chatBody.scrollTop = chatBody.scrollHeight;
    }
    chatHeight = height;
  }).observe(chatBody);

  const quoteBar = el('div', 'ui-alert-bar');
  quoteBar.setAttribute('role', 'group');
  quoteBar.ariaLabel = i18n.chat.quote;
  const quoteContent = el('div', 'ui-alert-bar-text');
  const quoteText = el('span', 't-caption');
  quoteText.setAttribute('aria-live', 'polite');
  quoteContent.append(iconEl('quote'), quoteText);
  quoteBar.append(quoteContent, createIconButton('close', { label: i18n.chat.clearQuote, onClick: () => setQuote('') }));

  function syncQuote() {
    const text = activeSession.quoteDraft || '';
    quoteBar.hidden = !text;
    quoteText.title = quoteText.textContent = text;
  }

  function setQuote(text) {
    if (activeSession.archived) return;
    activeSession.quoteDraft = text.replace(/\s+/g, ' ').trim();
    syncQuote();
    chatFoot.querySelector('textarea')?.focus({ preventScroll: true });
  }

  const writableActions = [];
  const idleActions = [];
  let closePromptEditor;

  function openPromptEditor(message, text, trigger) {
    closePromptEditor?.();
    const previousScroll = chatBody.scrollTop;
    const atBottom = chatBody.scrollHeight - chatBody.clientHeight - previousScroll <= 1;
    const editor = el('div', 'ui-section');
    const input = el('textarea', 'ui-textarea');
    input.ariaLabel = i18n.chat.editQuestion;
    input.rows = 3;
    input.value = text.textContent;

    function close(restoreFocus = false) {
      editor.replaceWith(message);
      closePromptEditor = null;
      chatBody.scrollTop = atBottom ? chatBody.scrollHeight : previousScroll;
      if (restoreFocus) trigger.focus({ preventScroll: true });
    }

    const cancel = createButton(i18n.chat.cancel, { onClick: () => close(true) });
    const send = createButton(i18n.chat.send, {
      variant: 'primary', disabled: true,
      onClick() {
        unavailable();
      },
    });
    input.oninput = () => {
      const value = input.value.trim();
      send.disabled = !value || value === text.textContent;
    };
    editor.onkeydown = event => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      close(true);
    };
    editor.append(input, createActionBar({ right: [cancel, send] }));
    closePromptEditor = close;
    message.replaceWith(editor);
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    if (atBottom) chatBody.scrollTop = chatBody.scrollHeight;
    editor.scrollIntoView({ block: 'nearest', container: 'nearest', behavior: 'instant' });
  }

  function buildTurn(turn) {
    const content = renderAnswer(turn, appearance);
    const user = el('div', 'xs-msg-user t-body');
    const promptText = el('span', '', turn.question);
    const promptActions = el('div', 'xs-msg-actions');
    const quotePrompt = createIconButton('quote', {
      label: i18n.chat.quoteQuestion, size: 'sm', onClick: () => setQuote(promptText.textContent),
    });
    const editPrompt = createIconButton('edit', {
      label: i18n.chat.editQuestion, size: 'sm', onClick: () => openPromptEditor(user, promptText, editPrompt),
    });
    const forkPrompt = createIconButton('fork', {
      label: i18n.chat.branchQuestion, size: 'sm', onClick: unavailable,
    });
    promptActions.append(createIconButton('copy', { label: i18n.chat.copyQuestion, size: 'sm', onClick: e => copyText(promptText.textContent, { button: e.currentTarget }) }), quotePrompt, editPrompt, forkPrompt);
    if (turn.attachments?.length) {
      user.append(createAttachmentBar({ files: turn.attachments, readOnly: true }).root);
    }
    if (turn.question) user.append(promptText, promptActions);

    const reply = el('div', 'xs-msg-ai');
    const replyActions = el('div', 'xs-msg-actions');
    const quoteReply = createIconButton('quote', {
      label: i18n.chat.quoteReply, size: 'sm',
      onClick: () => setQuote(turn.answer),
    });
    const regenerateReply = createIconButton('refresh', {
      label: i18n.chat.regenerate, size: 'sm', onClick: unavailable,
    });
    const forkReply = createIconButton('fork', { label: i18n.chat.branchReply, size: 'sm', onClick: unavailable });
    replyActions.append(
      createIconButton('copy', { label: i18n.chat.copyReply, size: 'sm', onClick: e => copyText(turn.answer, { button: e.currentTarget }) }),
      quoteReply, regenerateReply, forkReply,
    );
    reply.append(...content, replyActions);
    if (turn.quote) {
      const quote = el('div', 'ui-alert-bar');
      quote.append(iconEl('quote'), el('span', 'ui-alert-bar-text t-caption', turn.quote));
      user.prepend(quote);
    }
    user.hidden = !turn.question && !turn.attachments?.length;
    replyActions.hidden = !!turn.pending || !turn.answer;
    return { user, reply,
      writable: [quotePrompt, editPrompt, forkPrompt, quoteReply, regenerateReply, forkReply],
      idle: [editPrompt, forkPrompt, regenerateReply, forkReply] };
  }

  function syncReadOnly() {
    if (activeSession.archived) closePromptEditor?.();
    chatFoot.hidden = activeSession.mode === 'empty' || !!activeSession.archived;
    for (const button of writableActions) button.hidden = !!activeSession.archived;
  }
  pane.append(chatTop, chatBody, chatFoot);
  frame.append(side, pane);
  sidebar = layout.mountSidebar({ compact, frame, side, pane, expand: expandSideBtn, collapse: collapseSideBtn, warmRecent });
  app.append(frame);

  function syncAppearance() {
    const greeting = chatBody.querySelector('.xs-greeting');
    if (greeting) greeting.hidden = !appearance.greeting;
    timeline.clearInactive();
    for (const thinking of chatBody.querySelectorAll('[data-thinking]')) thinking.hidden = !appearance.thinking;
    for (const panel of chatBody.querySelectorAll('details:not([data-thinking])')) panel.open = appearance.tools === 'expanded';
  }

  const mountVoice = createVoiceInput(() => openSettingsCategory('voice'), item => ({
    check() {
      if (item !== activeSession || item.loading || item.paging || item.sending || item.archived || item.generation === 'running') return i18n.agentCall.busy;
      const { choice, hint } = composerModel(item.selection ?? item.model);
      if (!choice) return hint || i18n.agentCall.chatFailed;
    },
    send: (text, delta) => sendMessage(item, text, [], delta),
    stop() { if (item.sending) return stopReply(item); },
  }));
  const attachmentDrafts = new WeakMap();

  function composerSkeleton() {
    const skeleton = el('div', 'xs-composer-skeleton');
    skeleton.setAttribute('aria-hidden', 'true');
    const toolbar = el('div', 'xs-composer-bar');
    const left = el('div', 'xs-composer-left');
    const right = el('div', 'xs-composer-right');
    left.append(el('span'), el('span', 'xs-skeleton-model'), el('span', 'xs-skeleton-thinking'));
    right.append(el('span'), el('span'));
    toolbar.append(left, right);
    skeleton.append(el('div', 'xs-skeleton-input'), toolbar);
    return skeleton;
  }

  function buildComposer() {
    const item = activeSession;
    const box = el('div', 'xs-composer');
    let skeleton;
    const ta = document.createElement('textarea');
    ta.rows = 1;
    ta.ariaLabel = i18n.chat.message;
    const placeholder = item.mode === 'empty' ? (mobile ? i18n.chat.mobilePlaceholder : i18n.chat.placeholder) : i18n.chat.followUp;
    ta.value = item.messageDraft ?? '';
    ta.oninput = () => { item.messageDraft = ta.value; syncSendState(); };

    const bar = el('div', 'xs-composer-bar');
    const left = el('div', 'xs-composer-left');

    if (!attachmentDrafts.has(item)) attachmentDrafts.set(item, createAttachmentBar({ above: true }));
    const attachments = attachmentDrafts.get(item);
    attachments.root.oninput = () => {
      syncSendState();
      ta.focus({ preventScroll: true });
    };
    box.onpaste = event => {
      if (item.archived || !event.clipboardData) return;
      const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
      if (!images.length) return;
      event.preventDefault();
      attachments.addFiles(images);
    };
    pane.ondragover = event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      const blocked = item.archived || box.inert;
      event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
      box.classList.toggle('dragover', !blocked);
    };
    pane.ondragleave = event => {
      if (!pane.contains(event.relatedTarget)) box.classList.remove('dragover');
    };
    pane.ondrop = event => {
      box.classList.remove('dragover');
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      if (item.archived || box.inert) return;
      const files = Array.from(event.dataTransfer.items)
        .filter(entry => entry.kind === 'file' && !entry.webkitGetAsEntry?.()?.isDirectory)
        .map(entry => entry.getAsFile()).filter(Boolean);
      if (files.length) attachments.addFiles(files);
    };

    const pill = el('div', 'ui-model-pill');

    const modelBtn = el('button', 'ui-model-btn');
    modelBtn.disabled = item.generation === 'running';
    modelBtn.type = 'button';
    modelBtn.setAttribute('aria-expanded', 'false');
    const modelLabel = el('span');
    let availability;
    modelBtn.append(modelLabel, iconEl('chevronDown'));
    modelBtn.onclick = () => {
      const { groups, choice } = availability;
      if (!groups) return openSettingsCategory('models');
      openPopoverMenu({
        trigger: modelBtn,
        searchable: true,
        searchPlaceholder: i18n.chat.searchModels,
        above: true,
        value: choice?.value,
        groups,
        onSelect(choice) {
          item.selection = choice.ref;
          syncModel();
        },
      });
    };

    const thinkBtn = el('button', 'ui-thinking-btn');
    const thinkLabel = el('span', '', i18n.chat.auto);
    thinkBtn.title = i18n.chat.thinking;
    thinkBtn.setAttribute('aria-haspopup', 'listbox');
    thinkBtn.append(thinkLabel, iconEl('chevronDown'));
    thinkBtn.type = 'button';
    thinkBtn.setAttribute('aria-expanded', 'false');
    thinkBtn.onclick = () => {
      openPopoverMenu({
        trigger: thinkBtn,
        above: true,
        value: item.thinking ?? 'auto',
        groups: [{ items: [{ value: 'auto', label: i18n.chat.auto }, ...availability.choice.levels] }],
        onSelect({ value }) {
          item.thinking = value;
          syncModel();
        },
      });
    };

    pill.append(modelBtn, thinkBtn);
    left.append(attachments.addButton, pill);

    const right = el('div', 'xs-composer-right');
    const sendBtn = createIconButton('send', { label: i18n.chat.send });
    sendBtn.classList.add('xs-send');
    function syncSendState() {
      if (item.generation === 'running') return;
      sendBtn.disabled = ta.readOnly || !availability.choice || item.loading || (!ta.value.trim() && attachments.root.hidden);
      sendBtn.title = availability.hint || i18n.chat.send;
    }
    syncModel = () => {
      availability = composerModel(item.selection ?? item.model);
      const missingHistory = item.mode === 'chat' && !item.turns;
      const waiting = missingHistory ? item.loading : !!availability.loading;
      box.inert = missingHistory || waiting;
      box.setAttribute('aria-busy', String(waiting));
      if (waiting && !skeleton) {
        skeleton = composerSkeleton();
        box.append(skeleton);
      } else if (!waiting && skeleton) {
        skeleton.remove();
        skeleton = null;
      }
      modelBtn.setAttribute('aria-haspopup', availability.groups ? 'listbox' : 'dialog');
      modelLabel.textContent = availability.label;
      const levels = availability.choice?.levels;
      const selected = levels?.find(option => option.value === item.thinking);
      if (item.thinking && levels && !selected) item.thinking = 'auto';
      thinkLabel.textContent = selected?.label ?? i18n.chat.auto;
      thinkBtn.hidden = !levels?.length;
      thinkBtn.disabled = item.loading || item.generation === 'running';
      modelBtn.title = availability.hint || i18n.chat.selectModel;
      ta.placeholder = availability.hint || placeholder;
      syncSendState();
    };
    syncComposer = () => {
      const compacting = Boolean(item.compaction);
      const running = item.generation === 'running' || compacting;
      if (running) closePromptEditor?.();
      modelBtn.disabled = running;
      if (running) sendBtn.disabled = false;
      if (!ta.readOnly && ta.value !== (item.messageDraft ?? '')) ta.value = item.messageDraft ?? '';
      for (const button of idleActions) button.disabled = running;
      sendBtn.title = sendBtn.ariaLabel = compacting ? i18n.chat.stopCompacting : running ? i18n.chat.stop : i18n.chat.send;
      sendBtn.replaceChildren(iconEl(running ? 'stop' : 'send'));
      syncModel();
    };

    ta.onkeydown = event => {
      if (mobile || event.key !== 'Enter' || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      if (item.generation === 'running') return;
      if (!availability.choice && ta.value.trim()) return showToast(availability.hint);
      sendBtn.click();
    };
    sendBtn.onclick = () => {
      if (item.generation === 'running') return stopReply(item);
      sendMessage(item, ta.value.trim(), attachments.files);
    };
    syncComposer();
    bar.append(left, right);
    mountVoice(item, ta, left, right, syncSendState);
    right.append(sendBtn);
    box.append(attachments.root, ta, bar);
    return box;
  }

  function historyPlaceholder() {
    const item = activeSession;
    if (!item.loading) {
      const failure = el('div', 'xs-history-failure');
      failure.append(el('span', 't-body', i18n.chat.loadFailed), createButton(i18n.chat.retry, {
        onClick() { loadHistory(item); renderAppFrame(true); },
      }));
      return failure;
    }
    const skeleton = el('div', 'xs-history-skeleton');
    skeleton.setAttribute('role', 'status');
    skeleton.ariaLabel = i18n.chat.loading;
    for (const lines of [3, 2]) {
      const reply = el('div', 'xs-history-lines');
      for (let i = 0; i < lines; i++) reply.append(el('span'));
      skeleton.append(el('div', 'xs-history-bubble'), reply);
    }
    return skeleton;
  }

  const timeline = createTimeline(chatBody, () => activeSession, scope, loadPage, buildTurn);
  let mounted, mountedMode;
  function renderAppFrame(preserve = false, follow = false) {
    const item = activeSession;
    const { mode } = item;
    const same = mounted === item && mountedMode === mode;
    const position = follow ? null : (same && preserve && timeline.capture()) || timeline.saved(item);
    if (!same) {
      closePromptEditor = null;
      chatFoot.replaceChildren(quoteBar);
      mounted = item;
      mountedMode = mode;
    }
    writableActions.length = 0;
    idleActions.length = 0;
    syncQuote();
    if (mode === 'empty') {
      setSessionTitle(chatTitle, i18n.chat.newTitle);
      chatBody.className = 'xs-chat-body empty-mode';
      timeline.render(null);
      chatBody.replaceChildren(el('h2', 'xs-greeting t-title', i18n.chat.greeting), buildComposer());
      chatBody.querySelector('.xs-greeting').hidden = !appearance.greeting;
    } else {
      setSessionTitle(chatTitle, item.title || i18n.chat.conversation);
      chatBody.className = 'xs-chat-body';
      const rows = timeline.render(item, item.turns ? null : historyPlaceholder());
      for (const row of rows) {
        writableActions.push(...row.writable);
        idleActions.push(...row.idle);
      }
      if (same) syncComposer();
      else chatFoot.append(buildComposer());
    }
    syncReadOnly();
    chatHeight = chatBody.clientHeight;
    if (mode === 'chat') timeline.restore(position);
  }

  const settings = createSettings({
    app, mobile, workspaces, syncModel: () => syncModel?.(), preferences,
    syncProfile, syncAppearance, confirmDiscardChanges, renderPrivacy, showHistory, confirmLogout,
  });
  const { settingsModal, openSettingsCategory, composerModel } = settings;
  const triggerGlobalSearch = mountSearch({
    mobile, side, sidebar, chatBody, workspaces, sessionMeta, selectSession, settings,
  });
  renderAppFrame();
  loadWorkspace();
  return function resume() {
    if (closePromptEditor || document.querySelector('.ui-backdrop,dialog[open]')) return;
    loadHistory(activeSession);
  };
}
