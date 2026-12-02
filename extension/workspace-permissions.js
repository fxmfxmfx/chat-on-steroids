(() => {
  const node = id => document.getElementById(id);
  const workerChecks = ['wakePrimeOnWorkerFinish', 'waitForSubAgents', 'recoverAgentTabs', 'archiveWorkerChats', 'autoWorktrees'];
  const ui = Object.fromEntries(['status', 'access', 'key', 'grant', 'folder', 'approved', 'empty', 'folders', 'refresh',
    'nodeSettings', 'connectionState', 'maxWorkers', 'globalMaxWorkers', ...workerChecks]
    .map(id => [id, node(id)]));
  const russian = {
    heading: 'Права', keyLabel: 'Выбери локальный файл browser-workspace.key', pathLabel: 'Путь к папке',
    approve: 'Разрешить доступ', foldersHeading: 'Разрешённые папки', refresh: 'Обновить', empty: 'Нет разрешённых папок',
    revoke: 'Отозвать', granted: 'Доступ к папке разрешён', revoked: 'Доступ к папке отозван',
    workspace_request_failed: 'Запрос не выполнен',
    workspace_key_missing: 'Предоставь ключ доступа к локальному CoS', workspace_key_invalid: 'Ключ доступа не подходит',
    workspace_disabled: 'Фоновый CoS недоступен', app_not_found: 'Фоновый CoS недоступен',
    nodeHeading: 'Настройки Node-сервера', maxWorkersLabel: 'Воркеров на семью (1–8)',
    globalMaxWorkersLabel: 'Общий предел воркеров (0 — без дополнительного предела)',
    wakePrimeLabel: 'Пробуждать главного агента по завершении воркера', waitLabel: 'Ждать субагентов',
    recoverLabel: 'Восстанавливать вкладки воркеров', archiveLabel: 'Архивировать чаты воркеров',
    worktreesLabel: 'Автоматически создавать рабочие деревья для воркеров', saveSettings: 'Сохранить настройки',
    settings_saved: 'Настройки сохранены'
  };
  const english = {
    revoke: 'Revoke', granted: 'Folder access granted', revoked: 'Folder access revoked',
    workspace_request_failed: 'Request failed',
    workspace_key_missing: 'Grant access to the local CoS workspace', workspace_key_invalid: 'The workspace key is invalid',
    workspace_disabled: 'The CoS background app is unavailable', app_not_found: 'The CoS background app is unavailable',
    settings_saved: 'Settings saved'
  };
  const t = key => (document.documentElement.lang === 'ru' ? russian[key] : undefined) ?? english[key] ?? key;
  const showStatus = text => { ui.status.textContent = text; };
  let busy = false;

  function showError(code) {
    const needsKey = code === 'workspace_key_missing' || code === 'workspace_key_invalid';
    ui.access.hidden = !needsKey;
    if (needsKey) ui.grant.hidden = true;
    // Keep Refresh available if the app is restarting when the window opens.
    ui.approved.hidden = needsKey;
    if (needsKey) ui.nodeSettings.hidden = true;
    showStatus(t(code));
  }

  function render(roots, settings) {
    ui.access.hidden = true;
    ui.grant.hidden = false;
    ui.approved.hidden = false;
    ui.empty.hidden = roots.length !== 0;
    ui.nodeSettings.hidden = !settings;
    if (settings) {
      ui.connectionState.textContent = settings.connectionState;
      ui.maxWorkers.value = String(settings.maxWorkers);
      ui.globalMaxWorkers.value = String(settings.globalMaxWorkers);
      for (const id of workerChecks) ui[id].checked = settings[id] === true;
    }
    ui.folders.replaceChildren(...roots.map(({ name, path }) => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.dir = 'auto';
      label.textContent = path;
      const alias = document.createElement('small');
      alias.textContent = `/${name}`;
      label.append(alias);
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.textContent = t('revoke');
      revoke.setAttribute('aria-label', `${t('revoke')} /${name}`);
      revoke.addEventListener('click', event => {
        if (event.isTrusted) void run('revoke', { name, path });
      });
      row.append(label, revoke);
      return row;
    }));
  }

  async function run(action, fields = {}) {
    if (busy) return;
    busy = true;
    const controls = [...document.querySelectorAll('button, input')];
    for (const control of controls) control.disabled = true;
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'workspace_permissions', action, ...fields });
      if (!reply?.ok || !Array.isArray(reply.data?.roots)) {
        showError(reply?.data?.error ?? reply?.error ?? 'workspace_request_failed');
        return;
      }
      render(reply.data.roots, reply.data.nodeSettings);
      if (action === 'approve') ui.folder.value = '';
      showStatus(action === 'list' ? '' : t(action === 'approve' ? 'granted' : action === 'settings' ? 'settings_saved' : 'revoked'));
    } catch { showError('workspace_request_failed'); }
    finally {
      for (const control of controls) control.disabled = false;
      busy = false;
    }
    if ((action === 'approve' || action === 'revoke') && !ui.grant.hidden) ui.folder.focus();
  }

  ui.key.addEventListener('change', async event => {
    if (!event.isTrusted) return;
    try {
      const file = ui.key.files[0];
      if (!file || file.size > 64) return showError('workspace_key_invalid');
      const key = (await file.text()).trim();
      if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return showError('workspace_key_invalid');
      await chrome.storage.local.set({ browserWorkspaceKey: key });
      await run('list');
    } catch { showError('workspace_request_failed'); }
    finally { ui.key.value = ''; }
  });
  ui.grant.addEventListener('submit', event => {
    event.preventDefault();
    if (event.isTrusted) void run('approve', { path: ui.folder.value });
  });
  ui.nodeSettings.addEventListener('submit', event => {
    event.preventDefault();
    if (!event.isTrusted || ui.nodeSettings.hidden) return;
    const settings = { maxWorkers: ui.maxWorkers.valueAsNumber, globalMaxWorkers: ui.globalMaxWorkers.valueAsNumber };
    for (const id of workerChecks) settings[id] = ui[id].checked;
    void run('settings', { settings });
  });
  ui.refresh.addEventListener('click', () => void run('list'));
  void (async () => {
    await globalThis.CLF_I18N?.ready;
    if (globalThis.CLF_I18N?.language() === 'ru' || navigator.language.startsWith('ru')) {
      document.documentElement.lang = 'ru';
      document.title = `Chat On Steroids · ${t('heading')}`;
      for (const [id, label] of Object.entries(russian)) if (node(id)) node(id).textContent = label;
    }
    await run('list');
  })();
})();
