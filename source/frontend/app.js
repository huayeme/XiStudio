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
import { createSettings } from './features/settings.js';
import { archiveEntry, importEntry } from './features/settings-index.js';

const root = document.documentElement;

export function mountApp(app, layout, compact) {
  const mobile = root.hasAttribute('data-mobile') ? layout : null;
  let activeSession = { mode: 'empty' };
  let sidebar;
  const profileState = { displayName: '用户' };
  const appearance = { greet: true, thinking: true, tools: 'collapsed' };
  const model = {
    get selected() {
      const ref = activeSession.selection ?? activeSession.model;
      return ref && `${ref.provider}/${ref.id}`;
    },
  };

  const frame = el('div', 'xs-app-frame');

  // Sidebar
  const side = el('aside', 'xs-side');
  const sideHead = el('div', 'ui-topbar xs-side-head');
  const collapseSideBtn = createIconButton('sidebar', {
    label: '收起侧栏',
  });
  function confirmDiscardChanges() {
    return new Promise(resolve => {
      openConfirmDialog({
        title: '放弃未保存的更改？',
        description: '离开后当前页面尚未保存的修改将丢失。',
        confirmLabel: '放弃更改',
        cancelLabel: '继续编辑',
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

  const newBtn = createButton('新建对话', { icon: 'newChat', onClick: startBlankChat });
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
        ...row, mode: 'chat', title: row.title || '新对话',
        time: new Date(row.updatedAt).toLocaleDateString(), generation: row.busy ? 'running' : null,
      });
      renderSessions();
      const saved = sessions.find(item => item.id === sessionStorage.getItem(selectionKey));
      if (saved && activeSession.mode === 'empty' && !activeSession.messageDraft) selectSession(saved);
      else if (activeSession.id) remember();
    } catch (error) { showToast(chats.errorText(error), 'error'); }
  }

  async function refresh(item) {
    if (item.loading || item.sending) return;
    clearTimeout(item.poll);
    const wasRunning = item.generation === 'running' && item.turns;
    item.loading = true;
    try {
      const { messages, busy, model } = await chats.historyOf(item.id);
      item.model = model;
      item.turns = chats.toTurns(messages);
      item.generation = busy ? 'running' : 'done';
      if (busy) item.poll = setTimeout(() => refresh(item), 1500);
    } catch (error) {
      item.generation = 'error';
      showToast(chats.errorText(error), 'error');
    } finally {
      item.loading = false;
      sessionViews.get(item)?.();
      if (activeSession === item && !(wasRunning && item.generation === 'running')) renderAppFrame(true);
    }
  }

  async function stopReply(item) {
    if (!item.id || (!item.accepted && item.sending)) {
      item.stopRequested = true;
      return;
    }
    try { await chats.stop(item.id); }
    catch (error) { showToast(chats.errorText(error), 'error'); }
  }

  async function sendText(item, text) {
    if (item.sending || item.loading || !text) return;
    clearTimeout(item.poll);
    const question = item.quoteDraft ? `> ${item.quoteDraft}\n\n${text}` : text;
    const turn = { question, answer: '', pending: true };
    item.turns ??= [];
    item.turns.push(turn);
    item.title ||= text.slice(0, 64);
    Object.assign(item, { mode: 'chat', generation: 'running', time: '刚刚', sending: true,
      accepted: false, stopRequested: false, messageDraft: '', quoteDraft: '' });
    const index = sessions.indexOf(item);
    if (index >= 0) sessions.splice(index, 1);
    sessions.unshift(item);
    renderSessions();
    renderAppFrame();
    if (!mobile) chatFoot.querySelector('textarea')?.focus({ preventScroll: true });
    try {
      const result = await chats.send(item.id ?? null, question, item.selection, id => {
        item.id = id;
        item.accepted = true;
        if (item === activeSession) remember();
        if (item.stopRequested) stopReply(item);
      }, delta => {
        turn.answer += delta;
        if (item !== activeSession) return;
        const atBottom = chatBody.scrollHeight - chatBody.scrollTop - chatBody.clientHeight < 48;
        chatBody.querySelector('.xs-msg-ai:last-child p').textContent = turn.answer;
        if (atBottom) chatBody.scrollTop = chatBody.scrollHeight;
      });
      item.model = result.model;
      item.selection = null;
      item.turns = chats.toTurns(result.messages);
      item.generation = result.status;
      item.unread = item !== activeSession;
      if (result.status === 'truncated') showToast('回复已达到长度限制');
    } catch (error) {
      item.generation = 'error';
      item.turns.pop();
      if (!item.messageDraft) item.messageDraft = question;
      showToast(chats.errorText(error), 'error');
      if (!item.id) {
        sessions.splice(sessions.indexOf(item), 1);
        item.mode = 'empty';
        item.title = '';
        renderSessions();
      }
    } finally {
      item.sending = false;
      sessionViews.get(item)?.();
      if (item === activeSession) renderAppFrame(true);
    }
    if (item.generation === 'error' && item.id) await refresh(item);
  }

  function sessionMeta(item) {
    if (item.compaction) return '压缩中';
    if (item.generation === 'running') return '生成中';
    if (item.generation === 'stopped') return '已停止';
    return item.time;
  }

  function selectSession(item) {
    if (!mobile || !settingsModal?.root.isConnected) sidebar.close();
    const previous = activeSession;
    activeSession = item ?? { mode: 'empty' };
    activeSession.unread = false;
    remember();
    if (item?.id && !item.sending) refresh(item);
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
    if (favorites.length) group('收藏', favorites);
    if (recent.length || !favorites.length) group('最近', recent);
  }

  const branchSuffix = / · 分支\d+$/;

  function setSessionTitle(node, text) {
    node.title = text;
    const base = text.replace(branchSuffix, '');
    if (base === text) {
      node.textContent = text;
      return;
    }
    // 标题过长时只省略原名，保留分支编号。
    const line = el('span', 'xs-branch-title');
    line.append(el('span', '', base), text.slice(base.length));
    node.replaceChildren(line);
  }

  function renameSession(item, title) {
    const input = el('input', 'xs-sess-title t-body');
    input.ariaLabel = '对话名称';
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
    const importRow = createSettingRow(importEntry.title, createButton('选择文件', { onClick: unavailable }));
    const rows = [
      createSettingRow(archiveEntry.title, createButton('管理', { onClick: showHistory })),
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
      onOpen(item) {
        selectSession(item);
        settings.closeToChat();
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
    const subject = single ? '「' + items[0].title + '」' : '选中的 ' + items.length + ' 条对话';
    const dialog = openConfirmDialog({
      title: single ? '删除此对话？' : '删除 ' + items.length + ' 条对话？',
      description: single ? '将删除' + subject + '的全部本地消息记录，此操作不可撤销。' : '删除后，所选对话的消息记录将无法恢复。',
      confirmLabel: '删除',
      onCancel: () => sidebar.setConfirmDialog?.(null),
      onConfirm() {
        sidebar.setConfirmDialog?.(null);
        unavailable();
      },
    });
    sidebar.setConfirmDialog?.(dialog);
  }

  const exportOptions = ['Markdown', 'JSON', 'HTML', 'JSONL', 'PDF'].map(value => ({
    value, label: '导出 ' + value, icon: 'download',
  }));

  function openSessionMenu(item, trigger, title) {
    openPopoverMenu({
      trigger,
      groups: [
        { items: [
          { value: 'rename', label: '重命名', icon: 'edit' },
          { value: 'star', label: item.starred ? '取消收藏' : '收藏', icon: 'star' },
          ...mobile ? [] : [
            { value: 'settings', label: '对话设置', icon: 'settings' },
            { value: 'compact', label: '压缩上下文', icon: 'minimize' },
          ],
        ] },
        ...mobile ? [] : [{ dividerBefore: true, items: exportOptions }],
        { dividerBefore: true, items: [
          ...mobile ? [] : [{ value: 'archive', label: '归档', icon: 'archive' }],
          { value: 'delete', label: '删除对话', icon: 'trash' },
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
    // 侧栏标题旁另有菜单，归档页则让整行成为一个按钮或复选框标签。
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
      time.textContent = item.generation === 'running' ? '刚刚' : sessionMeta(item);
    }
    return { root, title, sync };
  }

  function appendSession(item) {
    const { root: row, title, sync } = createSessionRow(item);
    row.onclick = () => {
      // 点回当前会话只收起抽屉，保留阅读位置和正在编辑的内容。
      if (item === activeSession && (mobile || sidebar.open)) return sidebar.close();
      selectSession(item);
    };

    const acts = el('div', 'xs-sess-acts');
    const more = createIconButton('moreHorizontal', {
      label: '更多操作', size: 'sm',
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
      // 收起菜单后将焦点交还会话标题。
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
        spinner.ariaLabel = compacting ? '压缩中' : '运行中';
        acts.append(spinner);
        return;
      }
      const dot = item.unread ? el('span', 'ui-dot accent') : null;
      if (dot) {
        dot.setAttribute('role', 'img');
        dot.ariaLabel = '未读';
        if (mobile) return acts.append(dot);
      }
      // 桌面未读点沿用菜单按钮的触控区域，悬停时不更换图标。
      more.replaceChildren(dot ?? moreIcon);
      more.title = more.ariaLabel = dot ? '未读，更多操作' : '更多操作';
      acts.append(more);
    }
    sessionViews.set(item, syncRow);
    syncRow();
    row.append(acts);
    sideList.append(row);
  }
  renderSessions();

  const sideFoot = el('div', 'xs-side-foot');
  const sideAvatar = el('span', 'xs-avatar');
  sideAvatar.setAttribute('aria-hidden', 'true');
  const sideUser = el('span', 'xs-side-user');
  function syncProfile(avatar) {
    const { displayName } = profileState;
    sideUser.title = sideUser.textContent = displayName;
    sideAvatar.textContent = Array.from(displayName)[0].toUpperCase();
    if (avatar) {
      avatar.textContent = sideAvatar.textContent;
      avatar.className = sideAvatar.className;
    }
  }
  syncProfile();
  sideFoot.append(sideAvatar, sideUser);
  sideFoot.append(createIconButton('settings', {
    label: '系统设置', onClick: () => openSettingsCategory(),
  }));
  side.append(sideHead, newBtn, sideList, sideFoot);

  // Chat pane
  const pane = el('div', 'xs-chat-pane');
  const chatTop = el('div', 'ui-topbar xs-chat-top');
  const chatTopLeft = el('div', 'xs-chat-top-left');
  const chatTopRight = el('div', 'xs-chat-top-right');
  const expandSideBtn = createIconButton('sidebar', {
    label: '展开侧栏',
  });
  expandSideBtn.hidden = true;
  const chatTitle = el('span', 't-heading', '新对话');
  chatTopLeft.append(expandSideBtn, chatTitle);

  const globalSearchBtn = createIconButton('search', {
    label: mobile ? '搜索对话或消息' : '全局搜索 (Ctrl+K)',
    onClick: () => triggerGlobalSearch(),
  });
  globalSearchBtn.setAttribute('aria-haspopup', 'dialog');
  globalSearchBtn.setAttribute('aria-keyshortcuts', 'Control+K Meta+K');
  chatTopRight.append(globalSearchBtn);

  chatTop.append(chatTopLeft, chatTopRight);

  const chatBody = el('div', 'xs-chat-body');
  const chatFoot = el('div', 'xs-chat-foot');
  // 引用或附件撑高输入区时，只让原本停在底部的对话跟随。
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
  quoteBar.ariaLabel = '引用消息';
  const quoteContent = el('div', 'ui-alert-bar-text');
  const quoteText = el('span', 't-caption');
  quoteText.setAttribute('aria-live', 'polite');
  quoteContent.append(iconEl('quote'), quoteText);
  quoteBar.append(quoteContent, createIconButton('close', { label: '取消引用', onClick: () => setQuote('') }));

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
    input.ariaLabel = '编辑提问';
    input.rows = 3;
    input.value = text.textContent;

    function close(restoreFocus = false) {
      editor.replaceWith(message);
      closePromptEditor = null;
      chatBody.scrollTop = atBottom ? chatBody.scrollHeight : previousScroll;
      if (restoreFocus) trigger.focus({ preventScroll: true });
    }

    const cancel = createButton('取消', { onClick: () => close(true) });
    const send = createButton('发送', {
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

  function messageText(parts) {
    return parts.filter(part => !part.matches('details'))
      .map(part => (part.querySelector('pre') || part).innerText).join('\n\n');
  }

  function appendTurn(stream, turn, ...content) {
    const user = el('div', 'xs-msg-user t-body');
    const promptText = el('span', '', turn.question);
    const promptActions = el('div', 'xs-msg-actions');
    const quotePrompt = createIconButton('quote', {
      label: '引用提问', size: 'sm', onClick: () => setQuote(promptText.textContent),
    });
    const editPrompt = createIconButton('edit', {
      label: '编辑提问', size: 'sm', onClick: () => openPromptEditor(user, promptText, editPrompt),
    });
    const forkPrompt = createIconButton('fork', {
      label: '从此提问创建分支', size: 'sm', onClick: unavailable,
    });
    promptActions.append(createIconButton('copy', { label: '复制提问', size: 'sm', onClick: e => copyText(promptText.textContent, { button: e.currentTarget }) }), quotePrompt, editPrompt, forkPrompt);
    user.append(promptText, promptActions);

    const reply = el('div', 'xs-msg-ai');
    const replyActions = el('div', 'xs-msg-actions');
    const quoteReply = createIconButton('quote', {
      label: '引用回复', size: 'sm',
      onClick: () => setQuote(messageText(content)),
    });
    const regenerateReply = createIconButton('refresh', {
      label: '重新生成回复', size: 'sm', onClick: unavailable,
    });
    const forkReply = createIconButton('fork', { label: '从此回复创建分支', size: 'sm', onClick: unavailable });
    replyActions.append(
      createIconButton('copy', { label: '复制回复', size: 'sm', onClick: e => copyText(messageText(content), { button: e.currentTarget }) }),
      quoteReply, regenerateReply, forkReply,
    );
    reply.append(...content, replyActions);
    if (turn.quote) {
      const quote = el('div', 'ui-alert-bar');
      quote.append(iconEl('quote'), el('span', 'ui-alert-bar-text t-caption', turn.quote));
      user.prepend(quote);
    }
    user.hidden = !turn.question;
    stream.append(user, reply);
    writableActions.push(quotePrompt, editPrompt, forkPrompt, quoteReply, regenerateReply, forkReply);
    idleActions.push(editPrompt, forkPrompt, regenerateReply, forkReply);
    return replyActions;
  }

  function syncReadOnly() {
    if (activeSession.archived) closePromptEditor?.();
    chatFoot.hidden = activeSession.mode === 'empty' || !!activeSession.archived;
    for (const button of writableActions) button.hidden = !!activeSession.archived;
  }
  pane.append(chatTop, chatBody, chatFoot);
  frame.append(side, pane);
  sidebar = layout.mountSidebar({ compact, frame, side, pane, expand: expandSideBtn, collapse: collapseSideBtn });
  app.append(frame);

  function syncAppearance() {
    const greeting = chatBody.querySelector('.xs-greeting');
    if (greeting) greeting.hidden = !appearance.greet;
    const thinking = chatBody.querySelector('[data-thinking]');
    if (thinking) thinking.hidden = !appearance.thinking;
  }

  // 输入框会随切换对话重建，附件和已解码的缩略图只留在本页对应的草稿中。
  const attachmentDrafts = new WeakMap();

  function buildComposer() {
    const item = activeSession;
    const box = el('div', 'xs-composer');
    const ta = document.createElement('textarea');
    ta.rows = 1;
    ta.ariaLabel = '输入消息';
    ta.placeholder = item.mode === 'empty' ? (mobile ? '发消息…' : '输入消息，或将文件拖到这里…') : '继续提问…';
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
      event.dataTransfer.dropEffect = item.archived ? 'none' : 'copy';
      box.classList.toggle('dragover', !item.archived);
    };
    pane.ondragleave = event => {
      if (!pane.contains(event.relatedTarget)) box.classList.remove('dragover');
    };
    pane.ondrop = event => {
      box.classList.remove('dragover');
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      if (item.archived) return;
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
    modelBtn.title = '选择模型';
    modelBtn.setAttribute('aria-haspopup', 'listbox');
    modelBtn.append(modelLabel, iconEl('chevronDown'));
    modelBtn.onclick = () => {
      const groups = modelGroups();
      if (!groups.length) return openSettingsCategory?.('models');
      openPopoverMenu({
        trigger: modelBtn,
        searchable: true,
        searchPlaceholder: '搜索模型…',
        above: true,
        value: model.selected,
        groups,
        onSelect(choice) {
          item.selection = choice.ref;
          modelLabel.textContent = choice.label;
        },
      });
    };

    const thinkBtn = el('button', 'ui-thinking-btn');
    const thinkLabel = el('span', '', '自动');
    thinkBtn.title = '思考等级';
    thinkBtn.setAttribute('aria-haspopup', 'listbox');
    thinkBtn.append(thinkLabel, iconEl('chevronDown'));
    thinkBtn.type = 'button';
    thinkBtn.setAttribute('aria-expanded', 'false');
    thinkBtn.onclick = () => {
      openPopoverMenu({
        trigger: thinkBtn,
        above: true,
        value: 'auto',
        groups: [{
          items: [
            { value: 'auto', label: '自动' },
            { value: 'off', label: '关闭' },
            { value: 'low', label: '低' },
            { value: 'medium', label: '中' },
            { value: 'high', label: '高' },
            { value: 'xhigh', label: '超高' },
          ],
        }],
        onSelect: unavailable,
      });
    };

    pill.append(modelBtn, thinkBtn);
    left.append(attachments.addButton, pill);

    const right = el('div', 'xs-composer-right');
    const sendBtn = createIconButton('send', { label: '发送' });
    sendBtn.classList.add('xs-send');
    function syncSendState() {
      sendBtn.disabled = item.generation !== 'running' && (item.loading || !ta.value.trim() && attachments.root.hidden);
    }
    function syncComposer() {
      const compacting = Boolean(item.compaction);
      const running = item.generation === 'running' || compacting;
      if (running) closePromptEditor?.();
      for (const button of idleActions) button.disabled = running;
      sendBtn.title = sendBtn.ariaLabel = compacting ? '停止压缩' : running ? '停止' : '发送';
      sendBtn.replaceChildren(iconEl(running ? 'stop' : 'send'));
      syncSendState();
    };

    ta.onkeydown = event => {
      if (mobile || event.key !== 'Enter' || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      if (item.generation !== 'running') sendBtn.click();
    };
    sendBtn.onclick = () => {
      if (item.generation === 'running') return stopReply(item);
      if (!attachments.root.hidden) return showToast('目前仅支持文字，请先移除附件。');
      sendText(item, ta.value.trim());
    };
    syncComposer();
    right.append(createIconButton('mic', { label: '语音输入', onClick: unavailable }), sendBtn);

    bar.append(left, right);
    box.append(attachments.root, ta, bar);
    return box;
  }

  function renderAppFrame(preserve = false) {
    const focused = preserve && document.activeElement?.matches('.xs-composer textarea');
    const scroll = chatBody.scrollTop;
    const reading = preserve && chatBody.scrollHeight - scroll - chatBody.clientHeight > 48;
    const { mode } = activeSession;
    closePromptEditor = null;
    writableActions.length = 0;
    idleActions.length = 0;
    chatBody.replaceChildren();
    chatFoot.replaceChildren(quoteBar);
    syncQuote();

    if (mode === 'empty') {
      setSessionTitle(chatTitle, '新对话');
      chatBody.className = 'xs-chat-body empty-mode';
      chatBody.append(el('h2', 'xs-greeting t-title', '今天想聊点什么？'), buildComposer());
    } else {
      setSessionTitle(chatTitle, activeSession.title || '对话');
      chatBody.className = 'xs-chat-body';

      const stream = el('div', 'xs-stream');
      for (const turn of activeSession.turns ?? []) {
        const actions = appendTurn(stream, turn, el('p', 't-body', turn.answer || (turn.pending ? '…' : '')));
        actions.hidden = !!turn.pending || !turn.answer;
      }
      if (!activeSession.turns) stream.append(el('p', 't-caption', activeSession.loading ? '正在加载…' : '无法读取对话'));
      chatBody.append(stream);
      chatFoot.append(buildComposer());
    }
    syncReadOnly();
    syncAppearance();
    syncModel();
    chatHeight = chatBody.clientHeight;
    chatBody.scrollTop = reading ? scroll : mode === 'chat' ? chatBody.scrollHeight : 0;
    if (focused) pane.querySelector('.xs-composer textarea')?.focus({ preventScroll: true });
  }

  const settings = createSettings({
    app, mobile, frame, chatBody, workspaces, model, profileState, appearance,
    syncProfile, syncAppearance, confirmDiscardChanges, renderPrivacy, showHistory,
  });
  const { settingsModal, openSettingsCategory, modelGroups, syncModel } = settings;
  const triggerGlobalSearch = mountSearch({
    mobile, side, sidebar, chatBody, workspaces, sessionMeta, selectSession, settings,
  });
  renderAppFrame();
  loadWorkspace();
}
