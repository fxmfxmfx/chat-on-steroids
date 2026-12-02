import { createHash } from 'node:crypto';
import type { TelegramLink, TelegramReply } from './telegram.js';
import type { StatusChat } from './telegram-status.js';
import type { SessionEvent } from '../shared/session.js';

type Chat = StatusChat & { sessionId: string };
export interface TopicEvent {
  seq: number;
  origin: number;
  time: number;
  kind: 'user' | 'assistant' | 'draft' | 'skip';
  text?: string;
}

/** Project only recorded messages, never raw tool payloads or transport instructions. */
export function projectTopicEvent(event: SessionEvent, history = false): TopicEvent {
  const base = { seq: event.seq, origin: 'origin' in event ? event.origin ?? event.seq : event.seq, time: event.time };
  if (event.kind === 'user_message' && !event.automatic && event.inputDelivery !== 'offered' && (history || event.via !== 'telegram')) {
    return { ...base, kind: 'user', text: event.authoredText ?? event.message.text };
  }
  if (event.kind === 'assistant_message' && !event.retracted) {
    return { ...base, time: event.finalObservedAt ?? event.time,
      kind: event.final ? 'assistant' : 'draft', text: event.message.text };
  }
  return { ...base, kind: 'skip' };
}

interface Binding {
  sessionId: string;
  threadId: number | null;
  title: string;
  since: number;
  cursor: number;
  /** Origins already mirrored. Metadata-only revisions do not resend them. */
  delivered: number[];
  partial?: { origin: number; digest: string; nextChunk: number };
}
interface TopicState {
  owner: string;
  enabled: boolean;
  since: number;
  bindings: Binding[];
}

interface TopicDeps {
  link(): TelegramLink | null;
  available?(): boolean;
  details(): boolean;
  now(): number;
  chats(ids?: readonly string[]): Promise<Chat[]>;
  events(sessionId: string, from: number, since: number): Promise<TopicEvent[]>;
  history(sessionId: string): Promise<TopicEvent[]>;
  request(link: TelegramLink, method: string, params: Record<string, unknown>, guard?: () => boolean): Promise<TelegramReply>;
  save(state: TopicState): Promise<void>;
  log(message: string): void;
}

const ownerOf = (link: TelegramLink) => JSON.stringify([link.userId, link.chatId, link.botName, link.linkedAt]);
const safeNumber = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const own = (chat: Chat) => chat.own !== false && chat.available !== false;
const topicName = (title: string) => Array.from(title.replace(/\s+/g, ' ').trim()).slice(0, 128).join('') || 'Chat';

function restore(raw: unknown): TopicState | null {
  if (raw === null || raw === undefined) return null;
  const state = raw as Partial<TopicState>;
  if (typeof state.owner !== 'string' || typeof state.enabled !== 'boolean' || !safeNumber(state.since) || !Array.isArray(state.bindings))
    throw new Error('Invalid Telegram topic state');
  const sessions = new Set<string>(), threads = new Set<number>();
  for (const binding of state.bindings) {
    if (!binding || typeof binding.sessionId !== 'string' || !binding.sessionId || sessions.has(binding.sessionId) ||
      typeof binding.title !== 'string' || !safeNumber(binding.since) || !safeNumber(binding.cursor) ||
      !Array.isArray(binding.delivered) || !binding.delivered.every(safeNumber) ||
      (binding.partial !== undefined && (!binding.partial || !safeNumber(binding.partial.origin) ||
        typeof binding.partial.digest !== 'string' || !safeNumber(binding.partial.nextChunk))) ||
      (binding.threadId !== null && (!safeNumber(binding.threadId) || !binding.threadId || threads.has(binding.threadId))))
      throw new Error('Invalid Telegram topic binding');
    sessions.add(binding.sessionId);
    if (binding.threadId !== null) threads.add(binding.threadId);
  }
  return state as TopicState;
}

/** Split plain text without cutting a UTF-16 surrogate pair or relying on Telegram parse mode. */
export function topicTextChunks(text: string): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length) {
    let end = Math.min(4000, rest.length);
    if (end < rest.length && /[\uD800-\uDBFF]/.test(rest[end - 1]!)) end--;
    chunks.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return chunks;
}

/**
 * The session id is the stable identity across browser rebinds. Telegram is a projection of
 * the recorded session; all state changes and sends are serialized against one linked account.
 */
export function createTelegramTopics(deps: TopicDeps, initial: unknown) {
  let state: TopicState | null = null;
  let damaged = false;
  try { state = restore(initial); } catch { damaged = true; deps.log('telegram: topic state is invalid; mirroring is disabled'); }
  let generation = 0;
  let running = true;
  let suspended = false;
  let tail = Promise.resolve();
  const pending = new Set<string>();
  let pendingAll = false;
  let syncing: Promise<void> | null = null;
  const drafts = new Map<string, { at: number; origin: number; text: string }>();
  const observedCursor = new Map<string, number>();
  const retryAt = new Map<string, number>();

  const active = () => {
    const link = deps.link();
    return running && !suspended && !damaged && deps.available?.() !== false && link && state?.owner === ownerOf(link) && state.enabled ? link : null;
  };
  const valid = (link: TelegramLink, epoch: number) => running && generation === epoch && ownerOf(link) === (deps.link() ? ownerOf(deps.link()!) : '');
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work);
    tail = result.then(() => undefined, () => undefined);
    return result;
  };
  const commit = async (link: TelegramLink, epoch: number, next: TopicState) => {
    if (!valid(link, epoch)) throw new Error('Telegram link changed');
    await deps.save(next);
    state = next;
    if (!valid(link, epoch)) throw new Error('Telegram link changed');
  };
  const request = async (link: TelegramLink, epoch: number, method: string, params: Record<string, unknown>) => {
    if (!valid(link, epoch)) throw new Error('Telegram link changed');
    return deps.request(link, method, { chat_id: link.chatId, ...params }, () => valid(link, epoch) && !!active() && deps.details());
  };
  const update = (link: TelegramLink, epoch: number, binding: Binding) =>
    commit(link, epoch, { ...state!, bindings: [...state!.bindings.filter(row => row.sessionId !== binding.sessionId), binding] });
  const retry = (id: string, result?: TelegramReply) => {
    const seconds = result?.parameters?.retry_after;
    retryAt.set(id, deps.now() + (typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(1, seconds) * 1000 : 5000));
  };

  async function ensure(link: TelegramLink, epoch: number, chat: Chat, since: number): Promise<Binding | null> {
    if (!valid(link, epoch) || !own(chat)) return null;
    const found = state!.bindings.find(row => row.sessionId === chat.sessionId);
    if (found) return found.threadId === null ? null : found;
    if (!deps.details()) return null;
    const binding: Binding = { sessionId: chat.sessionId, threadId: null, title: topicName(chat.title), since, cursor: 0, delivered: [] };
    // A lost response to createForumTopic must not create another topic on every retry.
    // Record intent first. Only an explicit rejection proves that no topic was created.
    await update(link, epoch, binding);
    if (!deps.details()) {
      await commit(link, epoch, { ...state!, bindings: state!.bindings.filter(row => row.sessionId !== binding.sessionId) });
      return null;
    }
    const result = await request(link, epoch, 'createForumTopic', { name: binding.title });
    if (!result.ok) {
      await commit(link, epoch, { ...state!, bindings: state!.bindings.filter(row => row.sessionId !== binding.sessionId) });
      retry(chat.sessionId, result);
      deps.log(`telegram: topic creation refused (${result.error_code ?? 'unknown'})`);
      return null;
    }
    const threadId = (result.result as { message_thread_id?: unknown } | undefined)?.message_thread_id;
    if (!safeNumber(threadId) || !threadId || state!.bindings.some(row => row.threadId === threadId)) {
      deps.log('telegram: topic creation returned an ambiguous identity');
      return null;
    }
    const created = { ...binding, threadId };
    await update(link, epoch, created);
    return created;
  }

  async function sendText(link: TelegramLink, epoch: number, threadId: number, text: string): Promise<boolean> {
    for (const chunk of topicTextChunks(text)) {
      if (!deps.details() || !active()) return false;
      const result = await request(link, epoch, 'sendMessage', { message_thread_id: threadId, text: chunk });
      if (!result.ok) {
        deps.log(`telegram: topic message refused (${result.error_code ?? 'unknown'})`);
        return false;
      }
    }
    return true;
  }

  async function mirror(link: TelegramLink, epoch: number, chat: Chat, binding: Binding): Promise<void> {
    if (!deps.details() || binding.threadId === null) return;
    const title = topicName(chat.title);
    if (title !== binding.title) {
      const result = await request(link, epoch, 'editForumTopic', { message_thread_id: binding.threadId, name: title });
      if (result.ok) {
        binding = { ...binding, title };
        await update(link, epoch, binding);
      }
    }
    const threadId = binding.threadId!;
    const cursor = Math.max(binding.cursor, observedCursor.get(chat.sessionId) ?? 0);
    const events = await deps.events(chat.sessionId, cursor + 1, binding.since);
    let next = cursor === binding.cursor ? binding : { ...binding, cursor };
    let saved = binding;
    const delivered = new Set(binding.delivered);
    for (const event of events.sort((a, b) => a.seq - b.seq)) {
      if (!valid(link, epoch) || !active() || !deps.details()) break;
      if (event.seq <= next.cursor) continue;
      const isNew = event.time >= binding.since && !delivered.has(event.origin);
      if (isNew && event.kind === 'draft' && event.text) {
        const previous = drafts.get(chat.sessionId);
        const text = topicTextChunks(event.text)[0]!;
        if ((!previous || deps.now() - previous.at >= 1500) && (previous?.text !== text || previous?.origin !== event.origin)) {
          drafts.set(chat.sessionId, { at: deps.now(), origin: event.origin, text });
          // A draft is only a preview. The final message below is the durable transcript.
          await request(link, epoch, 'sendMessageDraft', { message_thread_id: threadId, draft_id: event.origin, text }).catch(() => undefined);
        }
      } else if (isNew && (event.kind === 'assistant' || event.kind === 'user') && event.text) {
        const text = event.kind === 'user' ? 'CoS: ' + event.text : event.text;
        const digest = createHash('sha256').update(text).digest('hex');
        const chunks = topicTextChunks(text);
        const partial = next.partial;
        const start = partial?.origin === event.origin && partial.digest === digest ? Math.min(partial.nextChunk, chunks.length) : 0;
        let complete = true;
        for (let i = start; i < chunks.length; i++) {
          if (!active() || !deps.details()) { complete = false; break; }
          const result = await request(link, epoch, 'sendMessage', { message_thread_id: threadId, text: chunks[i]! });
          if (!result.ok) {
            deps.log(`telegram: topic message refused (${result.error_code ?? 'unknown'})`);
            retry(chat.sessionId, result);
            complete = false; break;
          }
          // Persist each accepted chunk, so a failed later chunk does not replay the prefix.
          if (i + 1 < chunks.length) {
            next = { ...next, partial: { origin: event.origin, digest, nextChunk: i + 1 } };
            await update(link, epoch, next);
            saved = next;
          }
        }
        if (!complete) break;
        delivered.add(event.origin);
        drafts.delete(chat.sessionId);
        next = { ...next, cursor: event.seq, delivered: [...delivered], partial: undefined };
        await update(link, epoch, next);
        saved = next;
        observedCursor.set(chat.sessionId, next.cursor);
        continue;
      }
      next = { ...next, cursor: event.seq };
      observedCursor.set(chat.sessionId, next.cursor);
    }
    // Streaming snapshots are ephemeral; persist the initial baseline and accepted messages,
    // not every recorder update. Final revisions have a new sequence and remain visible.
    if (next !== saved && binding.cursor === 0 && valid(link, epoch)) await update(link, epoch, next);
  }

  async function syncNow(ids: Set<string> | null): Promise<void> {
    const link = active();
    if (!link || !deps.details()) return;
    const epoch = generation;
    const listed = await deps.chats(ids ? [...ids] : undefined);
    if (!ids) {
      const missing = state!.bindings.filter(row => !listed.some(chat => chat.sessionId === row.sessionId)).map(row => row.sessionId);
      if (missing.length) listed.push(...await deps.chats(missing));
    }
    for (const chat of listed) {
      if (!valid(link, epoch) || !active() || !deps.details()) return;
      if (!own(chat) || (ids && !ids.has(chat.sessionId))) continue;
      const existing = state!.bindings.find(row => row.sessionId === chat.sessionId);
      if (!existing && !(chat.working || chat.held || chat.approval || (chat.startedAt ?? 0) >= state!.since)) continue;
      if ((retryAt.get(chat.sessionId) ?? 0) > deps.now()) continue;
      retryAt.delete(chat.sessionId);
      try {
        const binding = await ensure(link, epoch, chat, state!.since);
        if (binding) await mirror(link, epoch, chat, binding);
      } catch {
        retry(chat.sessionId);
        deps.log('telegram: could not synchronize a topic');
      }
    }
  }

  return {
    enabled: () => !!active(),
    stop() { running = false; generation++; pending.clear(); pendingAll = false; drafts.clear(); observedCursor.clear(); retryAt.clear(); },
    start() { running = true; },
    async enable(): Promise<'enabled' | 'unavailable' | 'details' | 'failed'> {
      return serialize(async () => {
        const link = deps.link(), epoch = generation;
        if (!link || damaged || !running || deps.available?.() === false) return 'failed';
        if (!deps.details()) return 'details';
        try {
          const result = await deps.request(link, 'getMe', {});
          if (!result.ok || !(result.result as { has_topics_enabled?: boolean } | undefined)?.has_topics_enabled) return 'unavailable';
          if (!deps.details()) return 'details';
          if (state?.owner === ownerOf(link) && state.enabled && !suspended) return 'enabled';
          const since = deps.now();
          await commit(link, epoch, { owner: ownerOf(link), enabled: true, since,
            bindings: state?.owner === ownerOf(link) ? state.bindings.map(row => ({ ...row, since, partial: undefined })) : [] });
          suspended = false;
          return 'enabled';
        } catch { return 'failed'; }
      });
    },
    async disable(): Promise<void> {
      // Stop new network sends immediately, even while a previous batch is waiting for Telegram.
      suspended = true;
      generation++;
      pending.clear(); pendingAll = false; drafts.clear();
      observedCursor.clear(); retryAt.clear();
      await serialize(async () => {
        const link = deps.link();
        if (link && running && state?.owner === ownerOf(link) && state.enabled)
          await commit(link, generation, { ...state, enabled: false });
      });
    },
    sessionFor(threadId: number): string | undefined {
      return active() ? state!.bindings.find(row => row.threadId === threadId)?.sessionId : undefined;
    },
    async threadFor(sessionId: string, create = true): Promise<number | null> {
      return serialize(async () => {
        const link = active();
        if (!link) return null;
        const epoch = generation;
        const chat = (await deps.chats([sessionId])).find(row => row.sessionId === sessionId && own(row));
        if (!chat || !valid(link, epoch)) return null;
        const existing = state!.bindings.find(row => row.sessionId === sessionId);
        if (existing) return existing.threadId;
        return create ? (await ensure(link, epoch, chat, state!.since))?.threadId ?? null : null;
      });
    },
    /** A user-created topic is bound only by the explicit /new command. */
    async bind(sessionId: string, threadId: number, since: number): Promise<boolean> {
      return serialize(async () => {
        const link = active(), epoch = generation;
        if (!link || !safeNumber(threadId) || !threadId || state!.bindings.some(row => row.sessionId === sessionId || row.threadId === threadId)) return false;
        await update(link, epoch, { sessionId, threadId, title: '', since, cursor: 0, delivered: [] });
        return true;
      });
    },
    /** Admit the new chat and bind its manually created topic before any recorder sync can create another. */
    async createInThread(threadId: number, create: () => Promise<{ sessionId: string } | 'off' | 'failed'>): Promise<{ sessionId: string } | 'off' | 'failed'> {
      return serialize(async () => {
        const link = active(), epoch = generation, since = deps.now();
        if (!link || !deps.details() || state!.bindings.some(row => row.threadId === threadId)) return 'failed';
        const result = await create();
        if (typeof result === 'object' && valid(link, epoch) && active()) {
          await update(link, epoch, { sessionId: result.sessionId, threadId, title: '', since, cursor: 0, delivered: [] });
        }
        return result;
      });
    },
    sync(ids?: readonly string[]): Promise<void> {
      if (!active()) return Promise.resolve();
      if (!deps.details()) return this.disable().catch(() => deps.log('telegram: could not persist topic pause'));
      if (!ids) pendingAll = true; else for (const id of ids) pending.add(id);
      if (!syncing) {
        syncing = (async () => {
          while (running && (pendingAll || pending.size)) {
            const batch = pendingAll ? null : new Set(pending);
            pendingAll = false; pending.clear();
            await serialize(() => syncNow(batch));
          }
        })().catch(() => deps.log('telegram: topic synchronization failed')).finally(() => {
          syncing = null;
          if (active() && (pendingAll || pending.size)) void this.sync([]);
        });
      }
      return syncing;
    },
    retry(): void {
      const due = [...retryAt].filter(([, at]) => at <= deps.now()).map(([id]) => id);
      if (due.length) void this.sync(due);
    },
    async history(threadId: number, heading: string, empty: string): Promise<boolean> {
      return serialize(async () => {
        const link = active(), epoch = generation;
        if (!link || !deps.details()) return false;
        const binding = state!.bindings.find(row => row.threadId === threadId);
        if (!binding || !(await deps.chats([binding.sessionId])).some(chat => chat.sessionId === binding.sessionId && own(chat))) return false;
        const events = await deps.history(binding.sessionId);
        const text = events.filter(event => (event.kind === 'user' || event.kind === 'assistant') && event.text)
          .map(event => (event.kind === 'user' ? 'CoS: ' : 'ChatGPT: ') + event.text).join('\n\n');
        return sendText(link, epoch, threadId, text ? heading + '\n\n' + text : empty);
      });
    }
  };
}
