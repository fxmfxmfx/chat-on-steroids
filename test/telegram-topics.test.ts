import { describe, expect, it, vi } from 'vitest';
import { createTelegramTopics, topicAnswerParts } from '../src/main/telegram-topics.js';
import { projectTopicEvent, topicImageAssets, topicImageExtension, type TopicEvent } from '../src/main/telegram-transcript.js';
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
    anonymous: (n: number) => 'Chat ' + n, sleep: async () => {},
    log: vi.fn(),
    api: async (method: string, params: Record<string, unknown>, _link: TelegramLink, guard?: () => boolean) => {
      if (guard && !guard()) return { ok: false, error_code: 403 };
      calls.push({ method, params });
      const overridden = await api?.(method, params);
      if (overridden) return overridden;
      if (method === 'getMe') return { ok: true, result: { has_topics_enabled: true } };
      if (method === 'createForumTopic') return { ok: true, result: { message_thread_id: ++nextThread } };
      return { ok: true };
    }
  };
  return {
    topics: () => createTelegramTopics({ ...deps, store: { initial: state, save: async value => { state = structuredClone(value); } } }),
    chats, events, calls,
    read: async (id: string, from: number) => (events.get(id) ?? []).filter(e => e.seq >= from),
    setNow: (value: number) => { now = value; }, setDetails: (value: boolean) => { details = value; },
    setLink: (value: TelegramLink | null) => { linked = value; }, setApi: (value: typeof api) => { api = value; },
    sent: (method: string) => calls.filter(c => c.method === method).map(c => c.params)
  };
}
describe('incremental native topic transcript', () => {
  it('does not mirror before opt-in; creates new idle topics and excludes unavailable and worker chats', async () => {
    const h = harness(), topics = h.topics();
    await topics.sync(h.chats);
    expect(h.calls).toEqual([]);
    await topics.activate();
    await topics.sync(h.chats);
    expect(h.sent('createForumTopic')).toHaveLength(1);
    expect(topics.session(21)).toBe('active');
    expect(await topics.ensure(h.chats[2]!)).toBeUndefined();
    expect(await topics.ensure(h.chats[3]!)).toBeUndefined();
    h.chats.push(chat('new', { working: false, startedAt: 1001 }));
    await topics.sync(h.chats);
    expect(topics.session(22)).toBe('new');
  });
  it('preserves the bc59cdda binding and delivered origins, mirrors desktop questions and multiple finals after restart', async () => {
    const h = harness({ owner: JSON.stringify([7, 7, '@bot', 1]), enabled: true, since: 1000,
      bindings: [{ sessionId: 'active', threadId: 44, title: 'active', since: 1000, cursor: 1, delivered: [1] }] });
    const topics = h.topics();
    h.events.set('active', [event(1, 'user', 'already sent'), event(2, 'user', 'old private', { time: 999 }),
      event(3, 'user', 'PC question'), event(4, 'assistant', 'first answer'), event(5, 'assistant', 'second answer')]);
    await topics.mirrorTranscript(h.chats[0]!, h.read);
    expect(topics.session(44)).toBe('active');
    expect(h.sent('createForumTopic')).toHaveLength(0);
    expect(h.sent('sendMessage').map(x => x.text)).toEqual(['CoS: PC question', 'first answer', 'second answer']);
    const restarted = h.topics();
    h.events.get('active')!.push(event(6, 'assistant', 'second answer', { origin: 5 }));
    await restarted.mirrorTranscript(h.chats[0]!, h.read);
    expect(h.sent('sendMessage')).toHaveLength(3);
    h.chats[0]!.title = 'Renamed';
    await restarted.ensure(h.chats[0]!);
    expect(h.sent('editForumTopic').at(-1)).toMatchObject({ message_thread_id: 44, name: '🟢 Renamed' });
  });
  it('resumes a definite flood refusal at the failed chunk, but never repeats an ambiguous send', async () => {
    const h = harness(), topics = h.topics();
    await topics.activate(); await topics.sync(h.chats);
    const text = 'a'.repeat(3899) + '😀' + 'b'.repeat(5000);
    h.events.set('active', [event(1, 'assistant', text)]);
    let attempts = 0;
    h.setApi(method => method === 'sendMessage' && ++attempts === 2 ? { ok: false, error_code: 429, parameters: { retry_after: 1 } } : undefined);
    await topics.mirrorTranscript(h.chats[0]!, h.read);
    h.setNow(3000); h.setApi(undefined);
    const restarted = h.topics();
    await restarted.mirrorTranscript(h.chats[0]!, h.read);
    const chunks = topicAnswerParts(text);
    expect(h.sent('sendMessage').map(x => x.text)).toEqual([chunks[0], chunks[1], ...chunks.slice(1)]);
    expect(chunks.join('')).toBe(text);
    h.events.get('active')!.push(event(2, 'assistant', 'uncertain', { time: 3000 }));
    h.setApi(method => { if (method === 'sendMessage') throw new Error('lost response'); });
    await restarted.mirrorTranscript(h.chats[0]!, h.read);
    h.setApi(undefined);
    await h.topics().mirrorTranscript(h.chats[0]!, h.read);
    expect(h.sent('sendMessage').filter(x => x.text === 'uncertain')).toHaveLength(1);
  });
  it('does not backfill the disabled interval and retains identity on re-enable', async () => {
    const h = harness(), topics = h.topics();
    await topics.activate(); await topics.sync(h.chats);
    await topics.disable();
    expect(topics.session(21)).toBeUndefined();
    h.events.set('active', [event(1, 'assistant', 'private while off', { time: 1100 })]);
    h.setNow(1200); await topics.activate();
    h.events.get('active')!.push(event(2, 'assistant', 'visible', { time: 1300 }));
    await topics.mirrorTranscript(h.chats[0]!, h.read);
    expect(h.sent('sendMessage').map(x => x.text)).toEqual(['visible']);
    expect(topics.session(21)).toBe('active');
  });
  it('fences further sends when disabling during a network request', async () => {
    const h = harness(), topics = h.topics();
    await topics.activate(); await topics.sync(h.chats);
    h.events.set('active', [event(1, 'assistant', 'x'.repeat(8000))]);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    h.setApi(async method => { if (method === 'sendMessage') await gate; return undefined; });
    const sending = topics.mirrorTranscript(h.chats[0]!, h.read);
    await vi.waitFor(() => expect(h.sent('sendMessage')).toHaveLength(1));
    const disabling = topics.disable();
    release();
    await Promise.all([sending, disabling]);
    expect(h.sent('sendMessage')).toHaveLength(1);
  });
  it('retires a confirmed unused draft without releasing its thread to another chat, including after restart', async () => {
    const h = harness(), topics = h.topics();
    await topics.activate();
    const thread = await topics.createDraft('unused', null, 'Draft');
    expect(thread).toBe(21);
    expect(await topics.abandonDraft('unused')).toBe(true);
    const restarted = h.topics();
    expect(restarted.binding(thread!)).toBeUndefined();
    expect(restarted.session(thread!)).toBeUndefined();
    expect(restarted.thread('unused')).toBeUndefined();
    expect(await restarted.claim(thread!, 123, true)).toBe('invalid');
    expect(await restarted.createDraft('unused', null, 'Replay')).toBeUndefined();
    expect(await restarted.createDraft('new', null, 'New')).toBe(22);
  });
  it('keeps disable authoritative when a pending activation completes late', async () => {
    const h = harness(), topics = h.topics();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    h.setApi(async method => { if (method === 'setMySettings') await gate; return undefined; });
    const activating = topics.activate();
    await vi.waitFor(() => expect(h.sent('setMySettings')).toHaveLength(1));
    const disabling = topics.disable();
    release();
    expect(await activating).toBe(false);
    await disabling;
    expect(topics.enabled()).toBe(false);
    expect(h.topics().enabled()).toBe(false);
  });
  it('exports only retained image assets from exactly attributed recorded tools or completed native images', () => {
    const asset = { id: 'a.bin', mimeType: 'image/webp', bytes: 10 };
    const tool = { kind: 'tool_call', call: { attributionMethod: 'request_id', assets: [asset, { id: 'text.txt', mimeType: 'text/plain', bytes: 3 }] } } as SessionEvent;
    expect(topicImageAssets(tool)).toEqual([asset]);
    expect(topicImageExtension(asset)).toBe('.webp');
    expect(topicImageAssets({ ...tool, call: { ...('call' in tool ? tool.call : {}), attributionMethod: 'unattributed' } } as SessionEvent)).toEqual([]);
    const native = { kind: 'native_image', previewStatus: 'available', providerStatus: 'finished_successfully', asset } as SessionEvent;
    expect(topicImageAssets(native)).toEqual([asset]);
    expect(topicImageAssets({ ...native, previewStatus: 'unavailable' } as SessionEvent)).toEqual([]);
  });
  it('projects only authored text and skips Telegram echoes, automatic and provisional inputs', () => {
    const message = { text: 'hidden wire', chars: 11, truncated: false };
    const user = { kind: 'user_message', source: 'app', seq: 4, time: 1000, message, authoredText: 'authored text' } as SessionEvent;
    expect(projectTopicEvent(user)).toMatchObject({ kind: 'user', text: 'authored text' });
    expect(projectTopicEvent({ ...user, via: 'telegram' } as SessionEvent)).toMatchObject({ kind: 'skip' });
    expect(projectTopicEvent({ ...user, via: 'telegram' } as SessionEvent, true)).toMatchObject({ kind: 'user', text: 'authored text' });
    expect(projectTopicEvent({ ...user, authoredText: undefined } as SessionEvent)).toMatchObject({ kind: 'skip' });
    expect(projectTopicEvent({ ...user, inputDelivery: 'offered' } as SessionEvent)).toMatchObject({ kind: 'skip' });
    expect(projectTopicEvent({ ...user, automatic: true } as SessionEvent)).toMatchObject({ kind: 'skip' });
  });
});
