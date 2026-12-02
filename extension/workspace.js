(() => {
  const node = id => document.getElementById(id);
  const elements = ['status', 'access', 'key', 'compose', 'prompt', 'stages', 'plan', 'afterTurn', 'queue',
    'queueSection', 'items', 'refresh', 'workersSection', 'workers', 'workersButton'];
  const ui = Object.fromEntries(elements.map(id => [id, node(id)]));
  const russian = {
    keyLabel: 'Выбери локальный файл browser-workspace.key', promptLabel: 'Промпт',
    plan: 'Подготовить план', afterLabel: 'После текущего ответа', queue: 'В очередь',
    queueHeading: 'Очередь промптов', refresh: 'Обновить', workersHeading: 'Субагенты',
    workersButton: 'Открыть окно субагентов', stage: 'Этап', cancel: 'Отменить',
    queued: 'В очереди', browser: 'Передаётся', failed: 'Ошибка', preparing: 'Готовлю план…',
    saved: 'Промпт принят в очередь', requestFailed: 'Запрос не выполнен', working: 'Обращаюсь к CoS…',
    missing: 'Предоставь ключ доступа к локальному CoS', invalidKey: 'Ключ доступа не подходит',
    unrecorded: 'Дождись, пока CoS привяжет текущий чат', inactive: 'Фоновый режим CoS недоступен',
    badStages: 'Заполни каждый этап плана', noWorkers: 'Окно появится при запуске первого субагента'
  };
  const labels = {
    stage: 'Stage', cancel: 'Cancel', queued: 'Queued', browser: 'Delivering', failed: 'Failed',
    preparing: 'Drafting workflow…', saved: 'Prompt admitted to the queue', requestFailed: 'Request failed',
    working: 'Contacting CoS…', missing: 'Grant access to the local CoS workspace', invalidKey: 'The workspace key is invalid',
    unrecorded: 'Wait for CoS to attach to this chat', inactive: 'The CoS background workspace is unavailable',
    badStages: 'Fill in each workflow stage', noWorkers: 'The window opens when the first subagent starts'
  };
  const translate = key => (document.documentElement.lang === 'ru' ? russian[key] : undefined) ?? labels[key] ?? key;

  let busy = false;
  let retry = null;
  let planSource = null;
  let refreshing = false;
  const showStatus = text => { ui.status.textContent = text; };
  const send = async (action, data = {}) => {
    const reply = await chrome.runtime.sendMessage({ type: 'workspace', action, ...data });
    if (reply?.ok) return reply.data;
    const code = reply?.data?.error ?? reply?.error;
    throw new Error(code || 'workspace_request_failed');
  };
  function showError(error) {
    const message = {
      workspace_key_missing: 'missing', workspace_key_invalid: 'invalidKey', chat_not_recorded: 'unrecorded',
      workspace_disabled: 'inactive', app_not_found: 'inactive', no_worker_window: 'noWorkers'
    }[error.message];
    const needsKey = ['workspace_key_missing', 'workspace_key_invalid'].includes(error.message);
    ui.access.hidden = !needsKey;
    showStatus(message ? translate(message) : translate('requestFailed') + ' · ' + error.message);
  }
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const result = await send('state');
      ui.access.hidden = true;
      ui.compose.hidden = false;
      ui.queueSection.hidden = false;
      ui.workersSection.hidden = !result.separateWorkers;
      ui.items.replaceChildren(...result.queue.map(input => {
        const row = document.createElement('li');
        const text = document.createElement('span');
        text.dir = 'auto';
        text.textContent = translate(input.state) + ' · ' + input.text;
        if (input.error) {
          const detail = document.createElement('small');
          detail.textContent = input.error;
          text.append(detail);
        }
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = translate('cancel');
        cancel.addEventListener('click', event => {
          if (!event.isTrusted) return;
          cancel.disabled = true;
          void send('cancel', { id: input.id }).then(refresh, showError).finally(() => { cancel.disabled = false; });
        });
        row.append(text, cancel);
        return row;
      }));
      ui.workers.replaceChildren(...result.workers.map(worker => {
        const row = document.createElement('li');
        row.textContent = (worker.label || worker.id) + ' · ' + worker.state;
        return row;
      }));
    } catch (error) {
      ui.compose.hidden = true;
      ui.queueSection.hidden = true;
      ui.workersSection.hidden = true;
      showError(error);
    } finally { refreshing = false; }
  }
  function draft() {
    return [...ui.stages.querySelectorAll('textarea')].map(field => field.value.trim());
  }
  function lock(value) {
    busy = value;
    for (const control of ui.compose.querySelectorAll('button, input, textarea')) control.disabled = value;
  }
  ui.key.addEventListener('change', async event => {
    if (!event.isTrusted) return;
    try {
      const file = ui.key.files[0];
      if (!file || file.size > 64) throw new Error('workspace_key_invalid');
      const key = (await file.text()).trim();
      if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('workspace_key_invalid');
      await chrome.storage.local.set({ browserWorkspaceKey: key });
      showStatus('');
      await refresh();
    } catch (error) { showError(error); }
    finally { ui.key.value = ''; }
  });
  ui.prompt.addEventListener('input', () => {
    planSource = null;
    ui.stages.replaceChildren();
  });
  ui.plan.addEventListener('click', async event => {
    if (!event.isTrusted || busy || !ui.compose.reportValidity()) return;
    const text = ui.prompt.value.trim();
    if (!text) return;
    lock(true);
    showStatus(translate('preparing'));
    try {
      const { stages } = await send('plan', { id: crypto.randomUUID(), text });
      ui.stages.replaceChildren(...stages.map((value, index) => {
        const label = document.createElement('label');
        label.textContent = `${translate('stage')} ${index + 1}`;
        const field = document.createElement('textarea');
        field.value = value;
        field.rows = 2;
        field.dir = 'auto';
        field.maxLength = 16000;
        label.append(field);
        return label;
      }));
      planSource = text;
      showStatus('');
    } catch (error) { showError(error); }
    finally { lock(false); }
  });
  ui.compose.addEventListener('submit', async event => {
    event.preventDefault();
    if (!event.isTrusted || busy) return;
    const stages = draft();
    if (stages.some(stage => !stage)) return showStatus(translate('badStages'));
    const text = ui.prompt.value.trim();
    if (!text) return;
    const payload = {
      mode: ui.afterTurn.checked ? 'after-turn' : 'auto',
      ...(planSource && stages.length ? { text: stages[0], stages: stages.slice(1), objective: planSource } : { text })
    };
    const fingerprint = JSON.stringify(payload);
    if (retry?.fingerprint !== fingerprint) retry = { fingerprint, id: crypto.randomUUID(), dueAt: Date.now() };
    lock(true);
    showStatus(translate('working'));
    try {
      await send('queue', { ...payload, id: retry.id, dueAt: retry.dueAt });
      retry = null;
      ui.prompt.value = '';
      planSource = null;
      ui.stages.replaceChildren();
      showStatus(translate('saved'));
      await refresh();
    } catch (error) { showError(error); }
    finally { lock(false); }
  });
  ui.refresh.addEventListener('click', () => { showStatus(''); void refresh(); });
  ui.workersButton.addEventListener('click', event => {
    if (!event.isTrusted) return;
    ui.workersButton.disabled = true;
    void send('open-workers').catch(showError).finally(() => { ui.workersButton.disabled = false; });
  });
  void (async () => {
    await globalThis.CLF_I18N?.ready;
    if (globalThis.CLF_I18N?.language() === 'ru' || navigator.language.startsWith('ru')) {
      document.documentElement.lang = 'ru';
      for (const [id, text] of Object.entries(russian)) if (node(id)) node(id).textContent = text;
    }
    await refresh();
  })().catch(showError);
})();
