import { i18n } from '../../interface/i18n/index.js';
import { unavailable } from '../unavailable.js';
import {
  createButton, createEmptyState, createField, createFormSection,
  createIconButton, createReadOnlyText, createSearchItem, createSegmented, createSettingRow,
  createSwitch, el, iconEl, withInputTarget, openConfirmDialog, showCopyFeedback, showToast,
} from '../../interface/components/index.js';
import { openPromptPage } from './prompts.js';

export const workspaceEntries = [
  { catId: 'workspace', title: i18n.settings.workspace, detail: i18n.workspace.current },
  ...[i18n.workspace.name, i18n.workspace.directory, i18n.workspace.chats, i18n.workspace.trustPolicy].map(title => ({ catId: 'workspace', title, detail: i18n.settings.workspace })),
  { catId: 'workspace', page: 'switch', title: i18n.workspace.switchWorkspace, detail: i18n.settings.workspace },
  { catId: 'workspace', page: 'prompt', title: i18n.prompts.project, detail: i18n.settings.workspace },
  { catId: 'workspace', page: 'resources', title: i18n.workspace.extensions, detail: i18n.settings.workspace },
];

const isTrusted = ws => ws.policy === 'trust';

function renderResources(body, ctx, ws) {
  const trusted = isTrusted(ws);
  const pending = ws.resources.filter(item => (item.override ?? item.enabled) !== item.loaded).length;
  const reload = createButton(pending ? i18n.workspace.reloadCount(pending) : i18n.workspace.reload, {
    icon: 'refresh', disabled: !trusted,
    onClick: unavailable,
  });
  const list = createFormSection(i18n.workspace.resources, {
    actions: reload,
    subtitle: trusted ? '' : i18n.workspace.untrusted,
  });
  for (const item of ws.resources) {
    const enabled = item.override ?? item.enabled;
    const state = enabled !== item.loaded ? i18n.workspace.pending : item.loaded ? i18n.workspace.loaded : i18n.workspace.unloaded;
    const toggle = createSwitch({
      label: item.name, checked: enabled, disabled: !trusted,
      onChange(value) {
        item.override = value;
        ctx.rerender();
      },
    });
    const restore = createIconButton('undo', {
      label: i18n.workspace.restore(item.name), disabled: !trusted || item.override == null,
      onClick() {
        delete item.override;
        ctx.rerender();
      },
    });
    const remove = createIconButton('trash', {
      label: i18n.workspace.backupLabel(item.name), disabled: !trusted,
      onClick: () => openConfirmDialog({
        title: i18n.workspace.confirmAction(i18n.workspace.backup, item.name), confirmLabel: i18n.workspace.backup,
        description: i18n.workspace.backupDescription(item.path),
        onConfirm: unavailable,
      }),
    });
    const description = trusted ? i18n.ui.withMeta(item.kind, state) : item.kind;
    const row = createSettingRow(item.name, [restore, remove, toggle.root], { description });
    row.title = item.path;
    list.append(row);
  }
  if (!ws.resources.length) list.append(createEmptyState({ icon: 'plug', title: i18n.workspace.empty }));
  body.append(list);

  if (ws.packages.length) {
    const packages = createFormSection(i18n.workspace.package);
    for (const pkg of ws.packages) {
      const action = pkg.managed ? i18n.workspace.uninstall : i18n.workspace.removeSource;
      const remove = createButton(action, {
        variant: 'destructive', disabled: !trusted,
        onClick: () => openConfirmDialog({
          title: i18n.workspace.confirmAction(action, pkg.name), confirmLabel: action,
          description: pkg.managed ? i18n.workspace.uninstallWarning : i18n.workspace.removeWarning,
          onConfirm: unavailable,
        }),
      });
      packages.append(createSettingRow(pkg.name, remove));
    }
    body.append(packages);
  }
}

function directoryKey(dir) {
  const path = dir.replaceAll('\\', '/').replace(/\/+$/, '') || '/';
  return /^[a-z]:/i.test(path) ? path.toLowerCase() : path;
}

export function createWorkspaceStore() {
  const current = {
    name: i18n.app.name, dir: '', sessions: [], policy: 'block',
    prompt: { enabled: true, files: {}, body: '' },
    sources: [], resources: [], packages: [],
  };
  const favorites = new Map();

  function renderSwitcher(body) {
    const form = el('form', 'ui-section');
    const line = el('div', 'ui-section-head');
    const input = el('input', 'ui-input');
    input.ariaLabel = i18n.workspace.path;
    input.placeholder = i18n.workspace.enterPath;
    input.autocomplete = 'off';
    input.spellcheck = false;
    const currentKey = current.dir && directoryKey(current.dir);

    const save = createButton(i18n.chat.favorite, {
      icon: 'star',
      onClick: unavailable,
    });
    const change = createButton(i18n.workspace.switch, { type: 'submit', variant: 'submit' });
    function syncActions() {
      const dir = input.value.trim();
      const key = directoryKey(dir);
      const saved = Boolean(dir) && favorites.has(key);
      save.disabled = !dir || saved;
      save.querySelector('.ui-btn-label').textContent = saved ? i18n.workspace.favorite : i18n.chat.favorite;
      change.disabled = !dir || key === currentKey;
    }
    input.oninput = syncActions;
    form.onsubmit = event => {
      event.preventDefault();
      if (!change.disabled) unavailable();
    };
    const actions = el('div', 'ui-section-actions');
    actions.append(save, change);
    line.append(withInputTarget(input), actions);
    form.append(line);
    body.append(form);

    const list = createFormSection(i18n.workspace.favorites);
    const heading = list.firstElementChild;
    body.append(list);
    function renderFavorites() {
      syncActions();
      list.replaceChildren(heading);
      if (!favorites.size) list.append(createEmptyState({ title: i18n.workspace.noFavorites }));
      for (const [key, ws] of favorites) {
        const row = el('div', 'ui-row');
        const select = createSearchItem({ icon: 'folder', title: ws.name, detail: ws.dir });
        select.title = ws.dir;
        if (ws === current) {
          select.disabled = true;
          select.setAttribute('aria-current', 'true');
          const check = iconEl('check', 'ui-search-item-icon');
          check.style.color = 'var(--success)';
          select.append(check);
        }
        select.onclick = unavailable;
        const remove = createIconButton('close', {
          label: i18n.workspace.unfavorite(ws.name),
          onClick() {
            favorites.delete(key);
            renderFavorites();
          },
        });
        row.append(select, remove);
        list.append(row);
      }
    }
    renderFavorites();
  }

  function open(page, modal) {
    const ws = current;
    if (page === 'switch') {
      modal.pushSubpage({ title: i18n.workspace.switchWorkspace, render: renderSwitcher });
    } else if (page === 'prompt') {
      openPromptPage(modal, ws.prompt, ws.sources);
    } else if (page === 'resources') {
      modal.pushSubpage({
        title: i18n.workspace.extensions,
        render: (body, ctx) => renderResources(body, ctx, ws),
      });
    }
  }

  function render(content, modal) {
    const ws = current;
    const info = createFormSection(i18n.workspace.current, {
      actions: createButton(i18n.workspace.switch, { onClick: () => open('switch', modal) }),
    });
    const name = el('input', 'ui-input');
    name.ariaLabel = i18n.workspace.workspaceName;
    name.maxLength = 80;
    name.value = ws.name;
    const field = createField(name);
    field.root.classList.add('xs-mobile-short');
    name.oninput = () => field.setError('');
    name.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        if (name.value !== ws.name) e.preventDefault();
        name.value = ws.name;
        field.setError('');
      }
      if (e.key === 'Enter') name.blur();
    };
    name.onchange = () => {
      name.value = name.value.trim();
      if (!name.value) return field.setError(i18n.workspace.nameRequired);
      if (name.value === ws.name) return;
      name.value = ws.name;
      unavailable();
    };
    const path = el('div', 'ui-input-wrap');
    const dir = createReadOnlyText({ label: i18n.workspace.workspaceDirectory, text: ws.dir });
    const copy = createIconButton('copy', {
      label: i18n.workspace.copyDirectory, size: 'sm', disabled: !ws.dir,
      async onClick() {
        try {
          await navigator.clipboard.writeText(ws.dir);
          showCopyFeedback(copy);
        } catch {
          document.getSelection()?.selectAllChildren(dir);
          showToast(i18n.workspace.copyManually);
        }
      },
    });
    copy.classList.add('ui-input-action');
    path.append(dir, copy);
    info.append(
      createSettingRow(i18n.workspace.name, field.root),
      createSettingRow(i18n.workspace.directory, path),
      createSettingRow(i18n.workspace.chats, el('span', 't-body xs-workspace-count', ws.sessions.length)),
    );

    const project = createFormSection(i18n.workspace.project);
    const policy = createSegmented({
      label: i18n.workspace.trustPolicy, value: ws.policy,
      options: [
        { value: 'trust', label: i18n.workspace.trusted },
        { value: 'block', label: i18n.workspace.blocked },
      ],
      onChange(value) {
        policy.setValue(ws.policy);
        unavailable();
      },
    });
    policy.root.classList.add('xs-mobile-short');
    project.append(
      createSettingRow(i18n.workspace.trustPolicy, policy.root),
      createSettingRow(i18n.prompts.project, createButton(i18n.custom.edit, { onClick: () => open('prompt', modal) })),
      createSettingRow(i18n.workspace.extensions, createButton(i18n.chat.manage, { onClick: () => open('resources', modal) })),
    );
    info.classList.add('xs-workspace-section');
    project.classList.add('xs-workspace-section');
    content.append(info, project);
  }

  return {
    get current() { return current; },
    render, open,
  };
}
