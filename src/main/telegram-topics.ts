import type { TelegramLink, TelegramReply } from './telegram.js';
import type { StatusChat } from './telegram-status.js';

type TopicChat = StatusChat & { sessionId: string; paused?: boolean };
type Binding = { sessionId: string; thread: number | null; number: number; name: string; answerThrough: number; lastAnswerId?: string };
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
  api(method: string, params: Record<string, unknown>, link: TelegramLink): Promise<TelegramReply>;
  details(): boolean;
  anonymous(number: number): string;
  log(line: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}) {
  let state = readState(deps.store?.initial);
  let tail = Promise.resolve();
  let retryAt = 0;
  let lastMirrorSendAt = -Infinity;
  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const result = tail.then(fn);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }
  function current(link = deps.link()) {
    return link && state?.scope === scopeOf(link) ? state : null;
  }
  async function save(next: TopicState, link: TelegramLink) {
    if (!deps.store || deps.link() !== link) throw new Error('Telegram link changed');
    await deps.store.save(next);
    if (deps.link() !== link) throw new Error('Telegram link changed');
    state = next;
  }
  function title(chat: TopicChat, number: number) {
    const status = chat.approval ? '🟡' : chat.working || chat.held ? '🟢' : chat.paused ? '⏸' : '⚪';
    const name = deps.details() ? chat.title.replace(/\s+/g, ' ').trim() : '';
    return `${status} ${name || deps.anonymous(number)}`.slice(0, 120).replace(/[\uD800-\uDBFF]$/u, '');
  }
  async function request(method: string, params: Record<string, unknown>, link: TelegramLink) {
    if (deps.link() !== link || deps.now() < retryAt) return null;
    try {
      const answer = await deps.api(method, params, link);
      if (answer.error_code === 429) {
        const seconds = answer.parameters?.retry_after;
        retryAt = deps.now() + Math.max(1000, (typeof seconds === 'number' && Number.isFinite(seconds) ? seconds : 30) * 1000);
      }
      return answer;
    } catch { return null; }
  }
  async function ensure(chat: TopicChat, link: TelegramLink): Promise<number | undefined> {
    const active = current(link);
    if (!active?.enabled || deps.link() !== link || chat.own === false || chat.available === false) return;
    const old = active.rows.find(row => row.sessionId === chat.sessionId);
    if (old) {
      if (old.thread === null) return;
      const name = title(chat, old.number);
      if (old.name !== name) {
        const answer = await request('editForumTopic', { chat_id: link.chatId, message_thread_id: old.thread, name }, link);
        if (answer?.ok || (answer?.error_code === 400 && /TOPIC_NOT_MODIFIED|not modified/i.test(answer.description ?? ''))) {
          await save({ ...active, rows: active.rows.map(row => row === old ? { ...row, name } : row) }, link);
        } else if (missingTopic(answer)) {
          await save({ ...active, rows: active.rows.filter(row => row !== old) }, link);
          return;
        }
      }
      return old.thread;
    }
    if (deps.now() < retryAt) return;
    const number = active.rows.reduce((max, row) => Math.max(max, row.number), 0) + 1;
    const pending: Binding = { sessionId: chat.sessionId, thread: null, number, name: title(chat, number), answerThrough: Math.max(chat.completedEnd ?? 0, deps.now()) };
    const next = { ...active, rows: [...active.rows, pending] };
    await save(next, link);
    const answer = await request('createForumTopic', { chat_id: link.chatId, name: pending.name }, link);
    const thread = (answer?.result as { message_thread_id?: unknown } | undefined)?.message_thread_id;
    if (answer?.ok && validThread(thread) && !active.rows.some(row => row.thread === thread)) {
      await save({ ...next, rows: [...active.rows, { ...pending, thread }] }, link);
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
    session(thread: number): string | undefined {
      return current()?.enabled ? current()?.rows.find(row => row.thread === thread)?.sessionId : undefined;
    },
    thread(sessionId: string): number | undefined {
      const row = current()?.enabled ? current()?.rows.find(row => row.sessionId === sessionId) : undefined;
      return row?.thread ?? undefined;
    },
    /** A definite missing-thread response is safe to forget. Never discard an ambiguous create. */
    forgetMissing: (sessionId: string, thread: number, answer: TelegramReply | null) => serialize(async () => {
      if (!missingTopic(answer)) return false;
      const link = deps.link(), active = current(link);
      if (!link || !active?.enabled || !active.rows.some(row => row.sessionId === sessionId && row.thread === thread)) return false;
      await save({ ...active, rows: active.rows.filter(row => row.thread !== thread) }, link);
      return true;
    }),
    mirror: (chat: TopicChat, read: (id: string, end: number) => Promise<{ id: string; text: string } | null>) => serialize(async () => {
      const link = deps.link(), active = current(link);
      const row = active?.rows.find(item => item.sessionId === chat.sessionId);
      const end = chat.completedEnd ?? 0;
      if (!link || !active?.enabled || !row || row.thread === null || chat.own === false || chat.available === false ||
          end <= row.answerThrough || deps.now() < retryAt) return;
      const answer = deps.details() ? await read(chat.sessionId, end) : null;
      if (deps.link() !== link) return;
      if (deps.details() && !answer) return; // The final may still be arriving; the next session change or poll retries.
      const id = answer?.id;
      // Claim before sending. Telegram sendMessage has no idempotency key. A crash or uncertain
      // response must not replay a possibly delivered answer; /answer provides explicit recovery.
      const next = { ...active, rows: active.rows.map(item => item === row
        ? { ...item, answerThrough: end, ...(id ? { lastAnswerId: id } : {}) } : item) };
      await save(next, link);
      if (!answer || id === row.lastAnswerId || !deps.details()) return;
      for (const part of topicAnswerParts(answer.text)) {
        const delay = 1100 - (deps.now() - lastMirrorSendAt);
        if (delay > 0) await deps.sleep(delay);
        if (deps.link() !== link || !deps.details()) return;
        lastMirrorSendAt = deps.now();
        const sent = await request('sendMessage', { chat_id: link.chatId, message_thread_id: row.thread, text: part, disable_notification: true }, link);
        if (!sent?.ok) {
          if (missingTopic(sent) && deps.link() === link) await save({ ...next, rows: next.rows.filter(item => item.thread !== row.thread) }, link);
          deps.log('telegram: answer mirror incomplete; use /answer to retrieve it again');
          return;
        }
      }
    }),
    activate: () => serialize(async () => {
      const link = deps.link();
      if (!link || !deps.store) return false;
      const answer = await request('setMySettings', { has_topics_enabled: true, has_topic_sidebar: true }, link);
      // Older API deployments can still use topics enabled via BotFather.
      if (!answer?.ok) {
        const me = await request('getMe', {}, link);
        if (!me?.ok || !(me.result as { has_topics_enabled?: boolean } | undefined)?.has_topics_enabled) return false;
      }
      const previous = current(link);
      await save({ scope: scopeOf(link), enabled: true, rows: (previous?.rows ?? []).map(row =>
        previous?.enabled ? row : { ...row, answerThrough: Math.max(row.answerThrough, deps.now()) }) }, link);
      return true;
    }),
    disable: () => serialize(async () => {
      const link = deps.link(), active = current(link);
      if (link && active) await save({ ...active, enabled: false }, link);
    }),
    ensure: (chat: TopicChat) => serialize(async () => {
      const link = deps.link();
      return link ? ensure(chat, link) : undefined;
    }),
    sync: (chats: TopicChat[], all = false) => serialize(async () => {
      const link = deps.link();
      if (!link || !current(link)?.enabled) return;
      let changes = 0;
      // Existing titles (especially anonymization when details is switched off) precede new topics.
      const existing = new Set(current(link)?.rows.map(row => row.sessionId));
      const ordered = [...chats].sort((a, b) => Number(existing.has(b.sessionId)) - Number(existing.has(a.sessionId)));
      for (const chat of ordered) {
        if (deps.link() !== link || deps.now() < retryAt || changes >= limit) break;
        const old = current(link)?.rows.find(row => row.sessionId === chat.sessionId);
        if (old ? old.thread === null || old.name === title(chat, old.number) : !all && !chat.working && !chat.held && !chat.approval && !chat.automation && !chat.paused) continue;
        changes++;
        await ensure(chat, link);
      }
    })
  };
}
