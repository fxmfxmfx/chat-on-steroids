import type { TelegramLink, TelegramReply } from './telegram.js';
import { createHash, randomInt } from 'node:crypto';
import { mobileText, mobileInlineAnswer, mobileDraftText, validMobileSelection, type MobileSelection, type MobileResult } from './telegram-mobile.js';
import type { StatusChat } from './telegram-status.js';

type TopicChat = StatusChat & { sessionId: string; paused?: boolean };
type Draft = { projectId: string | null; submitted: boolean };
type MirrorReceipt = { end: number; id: string; hash: string; part: number; phase: 'ready' | 'inflight' };
type Binding = { sessionId: string; thread: number | null; number: number; name: string; answerThrough: number; lastAnswerId?: string; draft?: Draft; selection?: MobileSelection | null; lastInbound?: number; lastResult?: MobileResult | 'claimed'; panelId?: number; mirror?: MirrorReceipt; missing?: true; abandoned?: true };
type TopicState = { scope: string; enabled: boolean; rows: Binding[] };
type Store = { initial: unknown; save(state: TopicState): Promise<void> };
const scopeOf = (link: TelegramLink) => JSON.stringify([link.botName, link.userId, link.chatId, link.linkedAt]);
const validThread = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 1;
const limit = 8;
const missingTopic = (answer: TelegramReply | null) => answer?.error_code === 400 &&
  /message thread not found|topic_id_invalid|topic not found/i.test(answer.description ?? '');

/** The recorder bounds message text; split without breaking UTF-16 surrogate pairs. */
export function topicAnswerParts(text: string): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest) {
    let end = Math.min(3900, rest.length);
    if (end < rest.length && /[\uD800-\uDBFF]$/u.test(rest.slice(0, end)) && /[\uDC00-\uDFFF]/u.test(rest[end]!)) end--;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return parts;
}

function readState(raw: unknown): TopicState | null {
  const state = raw as Partial<TopicState> | null;
  if (!state || typeof state.scope !== 'string' || typeof state.enabled !== 'boolean' || !Array.isArray(state.rows)) return null;
  const sessions = new Set<string>(), threads = new Set<number>(), numbers = new Set<number>();
  const rows: Binding[] = [];
  for (const row of state.rows) {
    if (!row || typeof row.sessionId !== 'string' || !row.sessionId || typeof row.name !== 'string' ||
      !Number.isSafeInteger(row.number) || row.number < 1 || (row.thread !== null && !validThread(row.thread)) ||
      sessions.has(row.sessionId) || numbers.has(row.number) || (row.thread !== null && threads.has(row.thread))) return null;
    sessions.add(row.sessionId); numbers.add(row.number);
    if (row.thread !== null) threads.add(row.thread);
    if (row.draft && (typeof row.draft.submitted !== 'boolean' || (row.draft.projectId !== null && !/^[0-9a-f-]{36}$/.test(row.draft.projectId)))) return null;
    if (row.missing !== undefined && (row.missing !== true || row.thread !== null)) return null;
    if (row.abandoned !== undefined && (row.abandoned !== true || !row.draft || row.draft.submitted || row.thread !== null)) return null;
    if (row.selection != null && !validMobileSelection(row.selection)) return null;
    if (row.lastInbound !== undefined && (!Number.isSafeInteger(row.lastInbound) || row.lastInbound <= 0)) return null;
    if (row.panelId !== undefined && (!Number.isSafeInteger(row.panelId) || row.panelId <= 0)) return null;
    if (row.mirror && (!Number.isFinite(row.mirror.end) || typeof row.mirror.id !== 'string' || typeof row.mirror.hash !== 'string' ||
      !Number.isSafeInteger(row.mirror.part) || row.mirror.part < 0 || !['ready', 'inflight'].includes(row.mirror.phase))) return null;
    rows.push({ ...row, answerThrough: Number.isFinite(row.answerThrough) && row.answerThrough >= 0 ? row.answerThrough : 0 });
  }
  return { scope: state.scope, enabled: state.enabled, rows };
}

/** A single serialized writer. A pending creation is durable before the HTTP request:
 * Telegram has no idempotency key or list-topics endpoint, so an ambiguous response
 * must not cause another topic to be created automatically. */
export function createTelegramTopics(deps: {
  store?: Store;
  link(): TelegramLink | null;
  api(method: string, params: Record<string, unknown>, link: TelegramLink, guard?: () => boolean): Promise<TelegramReply>;
  details(): boolean;
  anonymous(number: number): string;
  log(line: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  overflowHint?(): string;
  onCreated?(chat: TopicChat, thread: number): Promise<number | undefined>;
}) {
  let state = readState(deps.store?.initial);
  const unreadable = deps.store?.initial != null && !state;
  if (unreadable) deps.log('telegram: saved topic bindings are unreadable; refusing to replace them');
  let tail = Promise.resolve();
  let retryAt = 0;
  let lastMirrorSendAt = -Infinity;
  const drafts = new Map<number, { turnId: string; id: number; text: string; at: number }>();
  let draftSupported = true;
  const previewAt = new Map<number, number>();
  let cacheLink = deps.link();
  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const linked = deps.link();
    const result = tail.then(() => {
      if (deps.link() !== linked) throw new Error('Telegram link changed');
      return fn();
    });
    tail = result.then(() => undefined, () => undefined);
    return result;
  }
  function current(link = deps.link()) {
    const actual = deps.link();
    if (cacheLink !== actual) {
      cacheLink = actual;
      drafts.clear(); previewAt.clear(); draftSupported = true;
      retryAt = 0; lastMirrorSendAt = -Infinity;
    }
    return link && link === actual && state?.scope === scopeOf(link) ? state : null;
  }
  async function save(next: TopicState, link: TelegramLink) {
    if (!deps.store || deps.link() !== link) throw new Error('Telegram link changed');
    await deps.store.save(next);
    if (deps.link() !== link) throw new Error('Telegram link changed');
    state = next;
  }
  function title(chat: TopicChat, number: number) {
    const status = chat.approval ? '🟡' : chat.working || chat.held ? '🟢' : chat.paused ? '⏸' : '⚪';
    const name = deps.details() ? mobileText(chat.title).replace(/\s+/g, ' ').trim() : '';
    return `${status} ${name || deps.anonymous(number)}`.slice(0, 120).replace(/[\uD800-\uDBFF]$/u, '');
  }
  async function request(method: string, params: Record<string, unknown>, link: TelegramLink, guard?: () => boolean) {
    if (deps.link() !== link || deps.now() < retryAt) return null;
    try {
      const answer = await deps.api(method, params, link, guard);
      if (answer.error_code === 429) {
        const seconds = answer.parameters?.retry_after;
        retryAt = deps.now() + 1000 * (typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(1, Math.min(3600, seconds)) : 30);
      }
      return answer;
    } catch { return null; }
  }
  // A definite deletion is not an ambiguous create. Keep all admission/model identity, retire
  // the old thread and panel, and leave interrupted finals available through Last answer.
  async function markMissing(active: TopicState, row: Binding, link: TelegramLink) {
    const next: Binding = { ...row, thread: null, missing: true };
    delete next.panelId;
    if (row.mirror) {
      next.answerThrough = Math.max(row.answerThrough, row.mirror.end);
      next.lastAnswerId = row.mirror.id;
      delete next.mirror;
    }
    await save({ ...active, rows: active.rows.map(item => item === row ? next : item) }, link);
    if (row.thread !== null) { drafts.delete(row.thread); previewAt.delete(row.thread); }
  }
  async function ensure(chat: TopicChat, link: TelegramLink, draft?: Draft, recover = false): Promise<number | undefined> {
    const active = current(link);
    if (!active?.enabled || deps.link() !== link || chat.own === false || chat.available === false) return;
    const old = active.rows.find(row => row.sessionId === chat.sessionId);
    if (old?.abandoned || old?.thread === null && (!old.missing || !recover)) return;
    if (old && old.thread !== null) {
      if (old.draft && !draft) {
        const updated = { ...old }; delete updated.draft;
        await save({ ...active, rows: active.rows.map(row => row === old ? updated : row) }, link);
        return ensure(chat, link, undefined, recover);
      }
      const detailed = deps.details();
      const name = title(chat, old.number);
      if (recover || old.name !== name) {
        const answer = await request('editForumTopic', { chat_id: link.chatId, message_thread_id: old.thread, name }, link, () => !detailed || deps.details());
        if (answer?.ok || (answer?.error_code === 400 && /TOPIC_NOT_MODIFIED|not modified/i.test(answer.description ?? ''))) {
          await save({ ...active, rows: active.rows.map(row => row === old ? { ...row, name } : row) }, link);
        } else if (missingTopic(answer)) {
          await markMissing(active, old, link);
          return recover ? ensure(chat, link, draft, true) : undefined;
        } else if (recover) return;
      }
      return old.thread;
    }
    if (deps.now() < retryAt) return;
    const number = old?.number ?? active.rows.reduce((max, row) => Math.max(max, row.number), 0) + 1;
    const detailed = deps.details();
    const pending: Binding = { ...(old ?? {}), sessionId: chat.sessionId, thread: null, number,
      name: title(chat, number), answerThrough: old?.answerThrough ?? Math.max(chat.completedEnd ?? 0, deps.now()) };
    delete pending.missing; // durable create intent, including on recreation
    if (draft) pending.draft = draft; else delete pending.draft;
    const next = { ...active, rows: old ? active.rows.map(row => row === old ? pending : row) : [...active.rows, pending] };
    await save(next, link);
    const answer = await request('createForumTopic', { chat_id: link.chatId, name: pending.name }, link, () => !detailed || deps.details());
    const thread = (answer?.result as { message_thread_id?: unknown } | undefined)?.message_thread_id;
    if (answer?.ok && validThread(thread) && !active.rows.some(row => row.thread === thread)) {
      await save({ ...next, rows: next.rows.map(row => row === pending ? { ...pending, thread } : row) }, link);
      if (!draft && deps.onCreated) {
        const panelId = await deps.onCreated(chat, thread).catch(() => undefined);
        if (panelId !== undefined && deps.link() === link) {
          const saved = current(link)!;
          await save({ ...saved, rows: saved.rows.map(row => row.thread === thread ? { ...row, panelId } : row) }, link);
        }
      }
      return thread;
    }
    // Explicit client errors mean nothing was created. Network/5xx/malformed success is ambiguous.
    if (answer && !answer.ok && [400, 401, 403, 404, 429].includes(answer.error_code ?? 0)) {
      await save(active, link);
      deps.log(`telegram: topic creation refused (${answer.error_code}); use /topics to retry`);
    } else deps.log('telegram: topic creation outcome unknown; automatic duplicate creation blocked');
  }
  return {
    enabled: () => !!current()?.enabled,
    binding(thread: number): Binding | undefined {
      const row = current()?.enabled ? current()?.rows.find(row => row.thread === thread) : undefined;
      return row ? structuredClone(row) : undefined;
    },
    recordPanel: (thread: number, panelId: number) => serialize(async () => {
      const link = deps.link(), active = current(link);
      if (!link || !active?.enabled || !Number.isSafeInteger(panelId) || panelId <= 0) return;
      const row = active.rows.find(item => item.thread === thread);
      if (row && row.panelId !== panelId) await save({ ...active, rows: active.rows.map(item => item === row ? { ...row, panelId } : item) }, link);
    }),
    pending: () => current()?.enabled ? current()!.rows.filter(row => row.draft && !row.abandoned).map(row => structuredClone(row)) : [],
    recoverDraft: (id: string, label: string) => serialize(async () => {
      const link = deps.link(), row = current(link)?.rows.find(item => item.sessionId === id);
      if (!link || !row?.draft || row.abandoned) return;
      return ensure({ sessionId: id, title: label, working: false, approval: false, automation: null }, link, row.draft, true);
    }),
    abandonDraft: (id: string) => serialize(async () => {
      const link = deps.link(), active = current(link), row = active?.rows.find(item => item.sessionId === id);
      // Only a draft which never claimed a first input may be abandoned. Keep its reservation
      // as a tombstone; a delayed create response or stale button cannot resurrect it.
      if (!link || !active?.enabled || !row?.draft || row.draft.submitted || row.thread !== null) return false;
      await save({ ...active, rows: active.rows.map(item => item === row ? { ...row, abandoned: true } : item) }, link);
      return true;
    }),
    createDraft: (id: string, projectId: string | null, title: string) => serialize(async () => {
      const link = deps.link(), active = current(link);
      if (!link || !active?.enabled) return;
      const prior = active.rows.find(row => row.sessionId === id);
      if (prior) return prior.thread ?? undefined;
      if (active.rows.filter(row => row.draft && !row.abandoned && !row.draft.submitted).length >= 20) return;
      return ensure({ sessionId: id, title, working: false, approval: false, automation: null }, link, { projectId, submitted: false });
    }),
    select: (thread: number, selection: MobileSelection | null) => serialize(async () => {
      const link = deps.link(), active = current(link);
      const row = active?.rows.find(item => item.thread === thread);
      if (!link || !active?.enabled || !row) return false;
      await save({ ...active, rows: active.rows.map(item => item === row ? { ...item, selection } : item) }, link);
      return true;
    }),
    claim: (thread: number, messageId: number, opening: boolean) => serialize(async () => {
      const link = deps.link(), active = current(link), row = active?.rows.find(item => item.thread === thread);
      if (!link || !active?.enabled || !row || !Number.isSafeInteger(messageId) || messageId <= 0) return 'invalid' as const;
      if (messageId <= (row.lastInbound ?? 0)) return 'duplicate' as const;
      if (opening && (!row.draft || row.draft.submitted)) return 'opening' as const;
      const next: Binding = { ...row, lastInbound: messageId, lastResult: 'claimed',
        ...(opening && row.draft ? { draft: { ...row.draft, submitted: true } } : {}) };
      await save({ ...active, rows: active.rows.map(item => item === row ? next : item) }, link);
      return 'ok' as const;
    }),
    finishClaim: (thread: number, messageId: number, result: MobileResult, release: boolean) => serialize(async () => {
      const link = deps.link(), active = current(link), row = active?.rows.find(item => item.thread === thread);
      if (!link || !active?.enabled || !row || row.lastInbound !== messageId) return;
      await save({ ...active, rows: active.rows.map(item => item === row ? { ...row, lastResult: result,
        ...(release && row.draft ? { draft: { ...row.draft, submitted: false } } : {}) } : item) }, link);
    }),
    preview: (chat: TopicChat, read: (id: string) => Promise<{ turnId: string; text: string } | null>) => serialize(async () => {
      const link = deps.link(), active = current(link), row = active?.rows.find(item => item.sessionId === chat.sessionId);
      if (!link || !active?.enabled || !row || row.thread === null || !deps.details() || !draftSupported ||
          chat.own === false || chat.available === false || deps.now() < retryAt) return;
      if (!chat.working || chat.approval) { drafts.delete(row.thread); previewAt.delete(row.thread); return; }
      const previous = drafts.get(row.thread);
      if (deps.now() - (previewAt.get(row.thread) ?? -Infinity) < 2500) return;
      previewAt.set(row.thread, deps.now());
      const partial = await read(chat.sessionId);
      if (!partial || deps.link() !== link || !deps.details()) return;
      const text = mobileDraftText(partial.text).slice(0, 3900).replace(/[\uD800-\uDBFF]$/u, '');
      if (previous?.turnId === partial.turnId && previous.text === text && deps.now() - previous.at < 20_000) return;
      const id = previous?.turnId === partial.turnId ? previous.id : randomInt(1, 2147483647);
      const response = await request('sendMessageDraft', { chat_id: link.chatId, message_thread_id: row.thread, draft_id: id, text }, link, deps.details);
      if (response?.ok) drafts.set(row.thread, { turnId: partial.turnId, id, text, at: deps.now() });
      else if (missingTopic(response)) await markMissing(active, row, link);
      else if (response?.error_code === 404 || response?.error_code === 400 && /method not found|method is not available/i.test(response.description ?? '')) {
        draftSupported = false;
        deps.log('telegram: streaming drafts are not supported by this Bot API');
      }
    }),
    session(thread: number): string | undefined {
      return current()?.enabled ? current()?.rows.find(row => row.thread === thread)?.sessionId : undefined;
    },
    thread(sessionId: string): number | undefined {
      const row = current()?.enabled ? current()?.rows.find(row => row.sessionId === sessionId) : undefined;
      return row?.thread ?? undefined;
    },
    /** Retire only a definitely missing thread; keep its session and durable receipts. */
    forgetMissing: (sessionId: string, thread: number, answer: TelegramReply | null, expectedLink?: TelegramLink) => serialize(async () => {
      if (!missingTopic(answer)) return false;
      const link = deps.link(), active = current(link);
      const row = active?.rows.find(row => row.sessionId === sessionId && row.thread === thread);
      if (!link || expectedLink && link !== expectedLink || !active?.enabled || !row) return false;
      await markMissing(active, row, link);
      return true;
    }),
    mirror: (chat: TopicChat, read: (id: string, end: number) => Promise<{ id: string; text: string } | null>) => serialize(async () => {
      const link = deps.link(), active = current(link);
      let row = active?.rows.find(item => item.sessionId === chat.sessionId);
      const end = chat.completedEnd ?? 0;
      if (!link || !active?.enabled || !row || row.thread === null || chat.own === false || chat.available === false ||
          end <= row.answerThrough || deps.now() < retryAt) return;
      const thread = row.thread;
      // All mutations share this writer. Persist each exact part before the HTTP call and
      // advance only on a Telegram success receipt. A definitive 429 is safe to retry.
      async function change(patch: Partial<Binding>, clear = false) {
        const previous = current(link)!;
        const updated: Binding = { ...row!, ...patch };
        if (clear) delete updated.mirror;
        await save({ ...previous, rows: previous.rows.map(item => item.sessionId === updated.sessionId ? updated : item) }, link!);
        row = updated;
      }
      if (row.mirror?.phase === 'inflight') {
        // A crash between Send and its receipt is ambiguous; do not replay this answer.
        await change({ answerThrough: row.mirror.end, lastAnswerId: row.mirror.id }, true);
        deps.log('telegram: answer mirror incomplete; use /answer to retrieve it again');
        if (end <= row.answerThrough) return;
      }
      if (!deps.details()) { await change({ answerThrough: end }, true); return; }
      const answer = await read(chat.sessionId, end);
      if (!answer || deps.link() !== link || !deps.details()) return;
      const id = answer.id;
      if (id === row.lastAnswerId) { await change({ answerThrough: end }, true); return; }
      const content = mobileInlineAnswer(answer.text, deps.overflowHint?.() ?? '');
      const hash = createHash('sha256').update(content).digest('hex');
      const parts = topicAnswerParts(content);
      const existing = row.mirror;
      if (existing && existing.end === end && (existing.id !== id || existing.hash !== hash || existing.part > parts.length)) {
        await change({ answerThrough: end, lastAnswerId: id }, true);
        deps.log('telegram: answer changed during delivery; use /answer to retrieve it again');
        return;
      }
      const start = existing?.end === end ? existing.part : 0;
      for (let i = start; i < parts.length; i++) {
        const delay = 1100 - (deps.now() - lastMirrorSendAt);
        if (delay > 0) await deps.sleep(delay);
        if (deps.link() !== link || !deps.details()) return;
        const receipt: MirrorReceipt = { end, id, hash, part: i, phase: 'inflight' };
        await change({ mirror: receipt });
        lastMirrorSendAt = deps.now();
        const sent = await request('sendMessage', { chat_id: link.chatId, message_thread_id: thread, text: parts[i]!, disable_notification: true }, link, deps.details);
        if (deps.link() !== link) return;
        if (sent?.ok) {
          await change({ mirror: { ...receipt, part: i + 1, phase: 'ready' } });
        } else if (sent?.error_code === 429) {
          await change({ mirror: { ...receipt, phase: 'ready' } });
          return;
        } else {
          if (missingTopic(sent)) {
            const previous = current(link)!;
            await markMissing(previous, row!, link);
          } else await change({ answerThrough: end, lastAnswerId: id }, true);
          deps.log('telegram: answer mirror incomplete; use /answer to retrieve it again');
          return;
        }
      }
      await change({ answerThrough: end, lastAnswerId: id }, true);
    }),
    activate: () => serialize(async () => {
      const link = deps.link();
      if (!link || !deps.store || unreadable) return false;
      current(link);
      const answer = await request('setMySettings', { has_topics_enabled: true, has_topic_sidebar: true, callback_query_mode: 'default' }, link);
      // Older API deployments can still use topics enabled via BotFather.
      if (!answer?.ok) {
        const me = await request('getMe', {}, link);
        if (!me?.ok || !(me.result as { has_topics_enabled?: boolean } | undefined)?.has_topics_enabled) return false;
      }
      const previous = current(link);
      await save({ scope: scopeOf(link), enabled: true, rows: (previous?.rows ?? []).map(row =>
        previous?.enabled ? row : { ...row, mirror: undefined, answerThrough: Math.max(row.answerThrough, deps.now()) }) }, link);
      return true;
    }),
    disable: () => serialize(async () => {
      const link = deps.link(), active = current(link);
      if (link && active) await save({ ...active, enabled: false }, link);
    }),
    ensure: (chat: TopicChat, recover = false) => serialize(async () => {
      const link = deps.link();
      return link ? ensure(chat, link, undefined, recover) : undefined;
    }),
    sync: (chats: TopicChat[], all = false) => serialize(async () => {
      const link = deps.link();
      if (!link || !current(link)?.enabled) return;
      let changes = 0;
      if (!deps.details()) {
        for (const row of current(link)!.rows) {
          if (changes >= limit || deps.now() < retryAt || deps.link() !== link || deps.details()) break;
          if (row.thread === null || chats.some(chat => chat.sessionId === row.sessionId)) continue;
          const anonymous = title({ sessionId: row.sessionId, title: '', working: false, approval: false, automation: null }, row.number);
          if (row.name === anonymous) continue;
          const result = await request('editForumTopic', { chat_id: link.chatId, message_thread_id: row.thread, name: anonymous }, link);
          if (result?.ok || result?.error_code === 400 && /not modified/i.test(result.description ?? '')) {
            const previous = current(link)!;
            await save({ ...previous, rows: previous.rows.map(item => item.thread === row.thread ? { ...item, name: anonymous } : item) }, link);
          } else if (missingTopic(result)) {
            const previous = current(link)!;
            const missing = previous.rows.find(item => item.thread === row.thread);
            if (missing) await markMissing(previous, missing, link);
          }
          changes++;
        }
      }
      // Existing titles (especially anonymization when details is switched off) precede new topics.
      const existing = new Set(current(link)?.rows.map(row => row.sessionId));
      const ordered = [...chats].sort((a, b) => Number(existing.has(b.sessionId)) - Number(existing.has(a.sessionId)));
      for (const chat of ordered) {
        if (deps.link() !== link || deps.now() < retryAt || changes >= limit) break;
        const old = current(link)?.rows.find(row => row.sessionId === chat.sessionId);
        if (old ? old.thread === null || (!old.draft && old.name === title(chat, old.number)) : !all && !chat.working && !chat.held && !chat.approval && !chat.automation && !chat.paused) continue;
        changes++;
        await ensure(chat, link);
      }
    })
  };
}
