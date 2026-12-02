import { describe, expect, it, vi } from 'vitest';
import { createTelegramTopics, projectTopicEvent, topicTextChunks, type TopicEvent } from '../src/main/telegram-topics.js';
import type { TelegramLink, TelegramReply } from '../src/main/telegram.js';
import type { SessionEvent } from '../src/shared/session.js';

const link = (): TelegramLink => ({ userId: 7, chatId: 7, userName: '@owner', botName: '@bot', linkedAt: 1 });
const chat = (sessionId: string, extra = {}) => ({ sessionId, title: sessionId, working: true, approval: false,
  automation: null, own: true, available: true, startedAt: 1, ...extra });
const event = (seq: number, kind: TopicEvent['kind'], text: string, extra = {}): TopicEvent => ({
  seq, origin: seq, time: 1000, kind, text, ...extra
});

function harness(initial: unknown = null) {
  let linked: TelegramLink | null = link(), state = initial, now = 1000, details = true, nextThread = 20;
  const chats = [chat('active'), chat('idle', { working: false }), chat('worker', { own: false }), chat('unbound', { available: false })];
  const events = new Map<string, TopicEvent[]>();
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let api: ((method: string, params: Record<string, unknown>) => TelegramReply | Promise<TelegramReply | undefined> | undefined) | undefined;
  const deps = {
    link: () => linked, details: () => details, now: () => now,
    chats: async () => chats,
    events: async (id: string, from: number) => (events.get(id) ?? []).filter(e => e.seq >= from),
    history: async (id: string) => events.get(id) ?? [],
    save: async (value: unknown) => { state = structuredClone(value); },
    log: vi.fn(),
    request: async (_linked: TelegramLink, method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      const overridden = await api?.(method, params);
      if (overridden) return overridden;
      if (method === 'getMe') return { ok: true, result: { has_topics_enabled: true } };
      if (method === 'createForumTopic') return { ok: true, result: { message_thread_id: ++nextThread } };
      return { ok: true };
    }
  };
  return {
    topics: () => createTelegramTopics(deps, state), chats, events, calls,
    setNow: (value: number) => { now = value; }, setDetails: (value: boolean) => { details = value; },
    setLink: (value: TelegramLink | null) => { linked = value; }, setApi: (value: typeof api) => { api = value; },
    sent: (method: string) => calls.filter(c => c.method === method).map(c => c.params)
  };
}

describe('Telegram native topics', () => {
  it('requires explicit opt-in and Telegram capability, creates active/new topics lazily, and excludes workers', async () => {
    const h = harness(), topics = h.topics();
    await topics.sync();
    expect(h.calls).toEqual([]);
    h.setDetails(false);
    expect(await topics.enable()).toBe('details');
    h.setDetails(true);
    h.setApi(method => method === 'getMe' ? { ok: true, result: {} } : undefined);
    expect(await topics.enable()).toBe('unavailable');
    h.setApi(undefined);
    expect(await topics.enable()).toBe('enabled');
    await topics.sync();
    expect(h.sent('createForumTopic')).toEqual([{ chat_id: 7, name: 'active' }]);
    expect(topics.sessionFor(21)).toBe('active');
    expect(await topics.threadFor('worker')).toBeNull();
    expect(await topics.threadFor('unbound')).toBeNull();
    h.chats.push(chat('new', { working: false, startedAt: 1001 }));
    await topics.sync(['new']);
    expect(topics.sessionFor(22)).toBe('new');
    expect(await topics.threadFor('idle')).toBe(23);
  });

  it('mirrors live authored text and drafts/finals, skips old messages and metadata revisions, restores exact topic after restart', async () => {
    const h = harness(), topics = h.topics();
    h.events.set('active', [event(1, 'user', 'old private history', { time: 999 }), event(2, 'user', 'PC question'),
      event(3, 'draft', 'partial answer')]);
    await topics.enable();
    await topics.sync();
    expect(h.sent('sendMessage')).toEqual([{ chat_id: 7, message_thread_id: 21, text: 'CoS: PC question' }]);
    expect(h.sent('sendMessageDraft')).toEqual([{ chat_id: 7, message_thread_id: 21, draft_id: 3, text: 'partial answer' }]);
    h.events.get('active')!.push(event(4, 'assistant', 'Complete answer', { origin: 3 }));
    await topics.sync(['active']);
    topics.stop();
    const restarted = h.topics();
    h.chats[0]!.title = 'Renamed by CoS';
    h.events.get('active')!.push(event(5, 'assistant', 'Complete answer', { origin: 3 }), event(6, 'user', 'Another PC question'));
    await restarted.sync();
    expect(h.sent('createForumTopic')).toHaveLength(1);
    expect(h.sent('editForumTopic')).toEqual([{ chat_id: 7, message_thread_id: 21, name: 'Renamed by CoS' }]);
    expect(h.sent('sendMessage').map(x => x.text)).toEqual(['CoS: PC question', 'Complete answer', 'CoS: Another PC question']);
    expect(restarted.sessionFor(21)).toBe('active');
  });

  it('resumes a long answer at the first unacknowledged chunk, including after restart', async () => {
    const h = harness(), topics = h.topics();
    await topics.enable();
    const text = 'a'.repeat(3999) + '😀' + 'b'.repeat(5000);
    h.events.set('active', [event(1, 'assistant', text)]);
    let attempts = 0;
    h.setApi(method => method === 'sendMessage' && ++attempts === 2 ? { ok: false, error_code: 429 } : undefined);
    await topics.sync();
    expect(h.sent('sendMessage').map(x => x.text)).toEqual(topicTextChunks(text).slice(0, 2));
    topics.stop();
    const restarted = h.topics();
    h.setApi(undefined);
    await restarted.sync();
    expect(h.sent('sendMessage').map(x => x.text)).toEqual([...topicTextChunks(text).slice(0, 2), ...topicTextChunks(text).slice(1)]);
    expect(topicTextChunks(text).join('')).toBe(text);
    expect(topicTextChunks(text).every(chunk => chunk.length <= 4000 && !/[\uD800-\uDBFF]$/.test(chunk))).toBe(true);
  });

  it('does not repeat an ambiguous topic creation, or inherit another account’s map', async () => {
    const h = harness(), topics = h.topics();
    await topics.enable();
    h.setApi(method => { if (method === 'createForumTopic') throw new Error('lost response'); });
    await topics.sync();
    topics.stop();
    const restarted = h.topics();
    h.setApi(undefined);
    await restarted.sync();
    expect(h.sent('createForumTopic')).toHaveLength(1);
    expect(await restarted.threadFor('active')).toBeNull();
    h.setLink({ ...link(), linkedAt: 2 });
    expect(restarted.enabled()).toBe(false);
    expect(await restarted.enable()).toBe('enabled');
    await restarted.sync();
    expect(h.sent('createForumTopic')).toHaveLength(2);
  });

  it('stops sharing immediately, does not backfill the disabled interval, and keeps topic identity on re-enable', async () => {
    const h = harness(), topics = h.topics();
    await topics.enable();
    await topics.sync();
    h.setDetails(false);
    h.events.set('active', [event(1, 'assistant', 'private while off', { time: 1100 })]);
    await topics.sync(['active']);
    expect(topics.enabled()).toBe(false);
    expect(topics.sessionFor(21)).toBeUndefined();
    h.setNow(1200);
    h.setDetails(true);
    await topics.enable();
    h.events.get('active')!.push(event(2, 'assistant', 'visible after opt-in', { time: 1300 }));
    await topics.sync();
    expect(h.sent('createForumTopic')).toHaveLength(1);
    expect(h.sent('sendMessage').map(x => x.text)).toEqual(['visible after opt-in']);
  });

  it('fences a delayed send when sharing is disabled and never replaces an existing binding', async () => {
    const h = harness(), topics = h.topics();
    await topics.enable();
    expect(await topics.bind('new-session', 44, 1000)).toBe(true);
    expect(await topics.bind('other-session', 44, 1000)).toBe(false);
    expect(await topics.bind('new-session', 45, 1000)).toBe(false);
    await topics.sync();
    h.events.set('active', [event(1, 'assistant', 'x'.repeat(8000))]);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    h.setApi(async method => { if (method === 'sendMessage') await gate; return undefined; });
    const syncing = topics.sync(['active']);
    await vi.waitFor(() => expect(h.sent('sendMessage')).toHaveLength(1));
    const disabling = topics.disable();
    release();
    await Promise.all([syncing, disabling]);
    expect(h.sent('sendMessage')).toHaveLength(1);
    expect(topics.enabled()).toBe(false);
  });

  it('binds a manually created topic before a racing recorder notification can create a second topic', async () => {
    const h = harness(), topics = h.topics();
    await topics.enable();
    const creating = topics.createInThread(44, async () => {
      h.chats.push(chat('new-session', { startedAt: 1001 }));
      void topics.sync(['new-session']);
      return { sessionId: 'new-session' };
    });
    expect(await creating).toEqual({ sessionId: 'new-session' });
    await topics.sync(['new-session']);
    expect(topics.sessionFor(44)).toBe('new-session');
    expect(h.sent('createForumTopic')).toEqual([]);
  });
});

it('projects only public conversation text and never mirrors a Telegram input back to the same topic', () => {
  const message = { text: 'wire-only context', chars: 17, truncated: false };
  const user = { kind: 'user_message', source: 'app', seq: 4, time: 1000, message, authoredText: 'authored text' } as SessionEvent;
  expect(projectTopicEvent(user)).toMatchObject({ kind: 'user', text: 'authored text' });
  expect(projectTopicEvent({ ...user, via: 'telegram' } as SessionEvent)).toMatchObject({ kind: 'skip' });
  expect(projectTopicEvent({ ...user, via: 'telegram' } as SessionEvent, true)).toMatchObject({ kind: 'user', text: 'authored text' });
  expect(projectTopicEvent({ ...user, inputDelivery: 'offered' } as SessionEvent)).toMatchObject({ kind: 'skip' });
  expect(projectTopicEvent({ ...user, automatic: true } as SessionEvent)).toMatchObject({ kind: 'skip' });
  expect(projectTopicEvent({ kind: 'assistant_message', source: 'extension', seq: 5, time: 1000, message, final: false, retracted: true })).toMatchObject({ kind: 'skip' });
});
