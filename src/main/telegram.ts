/**
 * Phone notifications through a Telegram bot of the person's own (#1934), beside ntfy.
 *
 * The person makes a bot with Telegram's @BotFather and gives the app its token, which stays in
 * secure storage and never appears in the window or the log. The app then shows a one-time code;
 * `/start <code>` sent to the bot from their own Telegram account links the bot to exactly that
 * account. From then on the bot sends the phone notifications there, answers `/status` and
 * `/help`, and offers **Deny** under an approval: never Allow, which waits for its own security
 * review (Haz on #1934). Messages from any other account are ignored and logged.
 *
 * `/status` and `/chats` offer a phone-sized list of chats with explicit selection and controls.
 * `/stop`, `/pause` and `/resume` act on the chat whose notification they
 * reply to, or on the only chat they can mean. They only ever make less happen, or bring back
 * what was paused from here. Any other reply to a notification becomes a message for that chat,
 * through the composer's own send path, only with its own switch on (off by default): a message
 * can make ChatGPT run tools on the computer, so it is a decision of its own.
 *
 * The app talks to Telegram itself, outgoing only: it asks for new messages with Telegram's long
 * polling, so there is no server of ours and no open port. With the app closed or the computer
 * asleep nothing is answered, and the bot does not pretend otherwise. Two apps polling one bot
 * collide (Telegram answers 409); the app says so instead of fighting over it.
 */

import { randomUUID } from 'node:crypto';
import type { StatusChat } from './telegram-status.js';
import { createTelegramTopics, type TopicEvent } from './telegram-topics.js';

/** The Telegram account the bot is linked to. Kept in the durable store, never with the token. */
export interface TelegramLink {
  userId: number;
  chatId: number;
  /** For the window only: the account's @name, or its first name. */
  userName: string;
  botName: string;
  linkedAt: number;
}

type RemoteChat = StatusChat & { sessionId: string; paused?: boolean };
type ChatButton = { page: number } | { sessionId: string; action: 'open' | 'write' | 'answer' | ChatAction; number: number };

export type TelegramState = 'off' | 'pairing' | 'linked' | 'conflict' | 'token-refused';

export interface TelegramView {
  state: TelegramState;
  botName: string | null;
  userName: string | null;
  /** While pairing: the code to send, and until when it works. */
  code?: string;
  codeUntil?: number;
}

export interface TelegramReply { ok: boolean; result?: unknown; error_code?: number; description?: string; parameters?: { retry_after?: number } }

export interface TelegramDeps {
  token(): Promise<string | null>;
  link(): TelegramLink | null;
  saveLink(link: TelegramLink | null): Promise<void>;
  /** One Bot API call. Throws only when Telegram could not be reached. */
  api(token: string, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<TelegramReply>;
  now(): number;
  log(line: string): void;
  /** The counts for /status, already in the app's language. */
  status(details: boolean): Promise<string>;
  details(): boolean;
  chats(): Promise<RemoteChat[]>;
  lastAnswer(sessionId: string): Promise<string | null>;
  topicStore?: {
    initial: unknown;
    save(value: unknown): Promise<void>;
    events(sessionId: string, from: number, since: number): Promise<TopicEvent[]>;
    history(sessionId: string): Promise<TopicEvent[]>;
    chats?(ids?: readonly string[]): Promise<RemoteChat[]>;
    createChat?(text: string): Promise<{ sessionId: string } | 'off' | 'failed'>;
  };
  /** Presses Deny on that exact approval card, as the app's own Deny does. */
  deny(sessionId: string, cardId: string): Promise<'denied' | 'already' | 'failed'>;
  /** The chats `/stop`, `/pause` or `/resume` could mean right now, when no notification says which. */
  targets(action: ChatAction): Promise<Array<{ sessionId: string }>>;
  /** Stops a chat's turn, turns its Goal or Loop off, or back on after a pause from here. */
  act(action: ChatAction, sessionId: string): Promise<'done' | 'nothing' | 'failed' | 'refused'>;
  /** A reply to a notification, sent to that chat as the person's message (its own switch). */
  steer(sessionId: string, text: string): Promise<'sent' | 'queued' | 'off' | 'refused' | 'failed'>;
  text(source: TelegramText, values?: readonly (string | number)[]): string;
  changed(): void;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  random(count: number): number[];
}

export type ChatAction = 'stop' | 'pause' | 'resume';

/** The texts the bot writes, translated by the app's main-text catalogs. */
export type TelegramText =
  | 'Connected to Chat On Steroids. Its notifications arrive here.'
  | 'This code is not valid any more. Get a new one in Chat On Steroids: Settings → Phone notifications → Telegram.'
  | 'Send /start with the code shown in Chat On Steroids: Settings → Phone notifications → Telegram.'
  | 'Deny'
  | 'Denied from Telegram at {0}.'
  | 'Already answered.'
  | 'Could not deny it. Open the chat in Chat On Steroids.'
  | 'Stopped.'
  | 'Nothing is running there.'
  | 'Nothing is running.'
  | 'Paused. /resume starts it again.'
  | 'Goal and Loop are not on there.'
  | 'No chat has Goal or Loop on.'
  | 'Resumed.'
  | 'It was not paused from here.'
  | 'No chat was paused from here.'
  | 'Could not do that. Open the chat in Chat On Steroids.'
  | 'On its way to the chat.'
  | 'Queued: it goes to the chat after its current answer.'
  | 'Sending messages to chats from Telegram is off. Turn it on in Chat On Steroids: Settings → Phone notifications → Telegram.'
  | 'That chat cannot take messages from here.'
  | 'Use /chats to choose a chat. Tap its buttons or reply to its chat card to send an instruction.'
  | 'Choose a chat below. Use /chats to refresh the list.'
  | 'Reply to this message to send an instruction to this chat.'
  | 'This message has no chat attached or has expired. Use /chats, then choose a chat and reply to its card.'
  | 'No chats available.'
  | 'Chat {0}'
  | 'Chats' | 'Back' | 'Next' | 'Refresh' | 'Send message' | 'Stop' | 'Pause' | 'Resume' | 'Idle' | 'Paused'
  | 'working' | 'waits for your approval'
  | 'Settings' | 'Phone notifications' | 'Include chat names and answers' | 'Turn on {0}'
  | 'Last answer' | 'No recorded answer yet.'
  | 'Enable Threaded mode for your bot in @BotFather, then send /topics.'
  | 'Topics are on. Send messages directly inside a chat topic. Use /chats to open older chats, /new <message> to start one, and /topics off to stop mirroring.'
  | 'Topics are off.'
  | 'Open topic'
  | 'This topic is not linked to a CoS chat. Use /new <message> here or /chats to select an existing chat.'
  | 'Send a message here. Commands: /stop, /pause, /resume, /history.'
  | 'Use /new <message> in General or in a new, unlinked topic.'
  | 'New chat queued. Its topic will appear when it is connected.'
  | 'Could not open this topic. Check the bot and try /chats again.'
  | 'Recent recorded history:';

/** What each action answers: done, nothing to do there, nothing anywhere (no reply given). */
const ACTION_TEXTS: Record<ChatAction, { done: TelegramText; nothing: TelegramText; none: TelegramText }> = {
  stop: { done: 'Stopped.', nothing: 'Nothing is running there.', none: 'Nothing is running.' },
  pause: { done: 'Paused. /resume starts it again.', nothing: 'Goal and Loop are not on there.', none: 'No chat has Goal or Loop on.' },
  resume: { done: 'Resumed.', nothing: 'It was not paused from here.', none: 'No chat was paused from here.' }
};
const STEER_TEXTS: Record<'sent' | 'queued' | 'off' | 'refused' | 'failed', TelegramText> = {
  sent: 'On its way to the chat.',
  queued: 'Queued: it goes to the chat after its current answer.',
  off: 'Sending messages to chats from Telegram is off. Turn it on in Chat On Steroids: Settings → Phone notifications → Telegram.',
  refused: 'That chat cannot take messages from here.',
  failed: 'Could not do that. Open the chat in Chat On Steroids.'
};

const POLL_SECONDS = 50;
/** A command older than this, sent while the app was closed, is not answered late. */
const STALE_MS = 2 * 60_000;
const PAIRING_MS = 10 * 60_000;
const RETRY_MS = [5_000, 15_000, 30_000, 60_000] as const;
const CONFLICT_RETRY_MS = 60_000;
/** Deny buttons remembered for their messages; older buttons say they are from an older message. */
const MAX_BUTTONS = 200;
/** Notifications remembered with their chat, for replies; a reply to an older one says so. */
const MAX_NOTICES = 500;
const TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const isTelegramToken = (token: string): boolean => TOKEN.test(token.trim());

type Update = {
  update_id: number;
  message?: { message_id: number; date: number; text?: string; message_thread_id?: number; chat: { id: number; type: string }; from?: { id: number; is_bot?: boolean; username?: string; first_name?: string };
    reply_to_message?: { message_id: number } };
  callback_query?: { id: string; data?: string; from: { id: number }; message?: { message_id: number; message_thread_id?: number; chat: { id: number }; text?: string } };
};

export function createTelegram(deps: TelegramDeps) {
  let state: TelegramState = deps.link() ? 'linked' : 'off';
  let botName: string | null = deps.link()?.botName ?? null;
  let pairing: { code: string; until: number } | null = null;
  let loop: AbortController | null = null;
  let offset = 0;
  let strangersLoggedAt = -Infinity;
  const buttons = new Map<string, { sessionId: string; cardId: string }>();
  let nextButton = 1;
  /** Telegram's id of each notification about a chat, to that chat. */
  const notices = new Map<number, string>();
  const chatButtons = new Map<string, ChatButton>();
  const PAGE_SIZE = 8;
  let credentialGeneration = 0;
  const topics = deps.topicStore && createTelegramTopics({
    link: deps.link, available: () => state === 'linked', details: deps.details, now: deps.now,
    chats: deps.topicStore.chats ?? deps.chats,
    events: deps.topicStore.events, history: deps.topicStore.history, save: deps.topicStore.save, log: deps.log,
    request: async (linked, method, params, guard) => {
      const epoch = credentialGeneration;
      const token = await deps.token();
      // Capture the credential and recheck the account after the asynchronous secret read.
      if (!token || deps.link() !== linked || epoch !== credentialGeneration || (guard && !guard())) throw new Error('Telegram link changed');
      return deps.api(token, method, params);
    }
  }, deps.topicStore.initial);
  const inThread = (threadId?: number | null): Record<string, unknown> => threadId ? { message_thread_id: threadId } : {};

  const setState = (next: TelegramState) => { if (state !== next) { state = next; deps.changed(); } };
  const newCode = () => deps.random(8).map(byte => CODE_ALPHABET[(byte & 0xff) % CODE_ALPHABET.length]).join('');

  async function call(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<TelegramReply> {
    const epoch = credentialGeneration;
    const token = await deps.token();
    if (epoch !== credentialGeneration) throw new Error('Telegram link changed');
    if (!token) return { ok: false, description: 'no token' };
    return deps.api(token, method, params, signal);
  }

  async function reply(chatId: number, text: string, extra: Record<string, unknown> = {}): Promise<TelegramReply | null> {
    try {
      const answer = await call('sendMessage', { chat_id: chatId, text, ...extra });
      if (!answer.ok) deps.log(`telegram: Telegram refused a message (${answer.error_code ?? 'no code'})`);
      return answer;
    } catch (error) {
      deps.log(`telegram: could not reach Telegram to send a message: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  function remember(answer: TelegramReply | null, sessionId: string): void {
    const messageId = (answer?.result as { message_id?: unknown } | undefined)?.message_id;
    if (answer?.ok && Number.isSafeInteger(messageId)) {
      notices.set(messageId as number, sessionId);
      while (notices.size > MAX_NOTICES) notices.delete(notices.keys().next().value!);
    }
  }

  function chatButton(text: string, target: ChatButton) {
    const id = randomUUID();
    chatButtons.set(id, target);
    while (chatButtons.size > MAX_NOTICES) chatButtons.delete(chatButtons.keys().next().value!);
    return { text, callback_data: `chat:${id}` };
  }

  async function ownChats(): Promise<RemoteChat[]> {
    const chats = (await deps.chats()).filter(chat => chat.own !== false && chat.available !== false);
    const priority = (chat: RemoteChat) => chat.approval ? 0 : chat.working || chat.held ? 1 : chat.paused ? 2 : chat.automation ? 3 : 4;
    return chats.sort((a, b) => priority(a) - priority(b));
  }
  async function ownChat(sessionId: string): Promise<RemoteChat | undefined> {
    return (await (deps.topicStore?.chats?.([sessionId]) ?? deps.chats()))
      .find(chat => chat.sessionId === sessionId && chat.own !== false && chat.available !== false);
  }

  function chatLabel(chat: RemoteChat, number: number): string {
    const title = deps.details() ? chat.title.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    const state = chat.approval ? 'waits for your approval' : chat.working || chat.held ? 'working' : chat.paused ? 'Paused' : 'Idle';
    return `${title ? `${number}. ${title}` : deps.text('Chat {0}', [number])} · ${deps.text(state)}${chat.automation ? ` · ${chat.automation}` : ''}`;
  }

  function detailsHint(): string {
    return `${deps.text('Settings')} → ${deps.text('Phone notifications')}: ${deps.text('Turn on {0}', [deps.text('Include chat names and answers')])}`;
  }

  function chatMenuButton() {
    return { reply_markup: { inline_keyboard: [[chatButton(deps.text('Chats'), { page: 0 })]] } };
  }

  async function showChats(chatId: number, page = 0, threadId?: number): Promise<void> {
    const epoch = credentialGeneration;
    const chats = await ownChats();
    const summary = await deps.status(false);
    if (epoch !== credentialGeneration) return;
    if (!chats.length) {
      await reply(chatId, summary + '\n\n' + deps.text('No chats available.'), inThread(threadId));
      return;
    }
    const last = Math.ceil(chats.length / PAGE_SIZE) - 1;
    const current = Math.max(0, Math.min(page, last));
    const start = current * PAGE_SIZE;
    const keyboard = chats.slice(start, start + PAGE_SIZE).map((chat, index) =>
      [chatButton(chatLabel(chat, start + index + 1), { sessionId: chat.sessionId, action: 'open', number: start + index + 1 })]);
    keyboard.push([
      ...(current ? [chatButton(deps.text('Back'), { page: current - 1 })] : []),
      chatButton(deps.text('Refresh'), { page: current }),
      ...(current < last ? [chatButton(deps.text('Next'), { page: current + 1 })] : [])
    ]);
    await reply(chatId, `${summary}\n\n${deps.text('Chats')} (${current + 1}/${last + 1})\n${deps.text('Choose a chat below. Use /chats to refresh the list.')}${deps.details() ? '' : '\n' + detailsHint()}`,
      { ...inThread(threadId), reply_markup: { inline_keyboard: keyboard } });
  }

  async function showChat(chatId: number, chat: RemoteChat, number: number, write = false, threadId?: number): Promise<void> {
    const button = (label: TelegramText, action: 'write' | 'answer' | ChatAction) => chatButton(deps.text(label), { sessionId: chat.sessionId, action, number });
    const controls = write ? [] : [
      ...(chat.working || chat.held ? [button('Stop', 'stop')] : []),
      ...(chat.automation ? [button('Pause', 'pause')] : []),
      ...(chat.paused && !chat.automation ? [button('Resume', 'resume')] : [])
    ];
    const markup = write ? { force_reply: true } : { inline_keyboard: [
      ...(threadId ? [] : [[button('Send message', 'write'), ...(deps.details() ? [button('Last answer', 'answer')] : [])]]), ...(controls.length ? [controls] : []),
      [chatButton(deps.text('Chats'), { page: 0 })]
    ] };
    remember(await reply(chatId, `${chatLabel(chat, number)}\n\n${deps.text(threadId ? 'Send a message here. Commands: /stop, /pause, /resume, /history.' : 'Reply to this message to send an instruction to this chat.')}`, { ...inThread(threadId), reply_markup: markup }), chat.sessionId);
  }

  async function openTopic(link: TelegramLink, chat: RemoteChat, number: number, sourceThread?: number): Promise<void> {
    const epoch = credentialGeneration;
    const threadId = await topics?.threadFor(chat.sessionId).catch(() => null);
    if (deps.link() !== link || epoch !== credentialGeneration || !topics?.enabled()) return;
    if (!threadId) {
      await reply(link.chatId, deps.text('Could not open this topic. Check the bot and try /chats again.'), inThread(sourceThread));
      return;
    }
    await showChat(link.chatId, chat, number, false, threadId);
    const username = link.botName.replace(/^@/, '');
    if (epoch === credentialGeneration && deps.link() === link && sourceThread !== threadId && /^[A-Za-z0-9_]+$/.test(username)) {
      await reply(link.chatId, chatLabel(chat, number), { ...inThread(sourceThread), reply_markup: { inline_keyboard: [[{
        text: deps.text('Open topic'), url: `https://t.me/${username}/${threadId}`
      }]] } });
    }
    void topics.sync([chat.sessionId]);
  }

  async function handleMessage(message: NonNullable<Update['message']>): Promise<void> {
    const link = deps.link();
    const epoch = credentialGeneration;
    const from = message.from;
    if (message.chat.type !== 'private' || !from || from.is_bot) {
      deps.log('telegram: ignored a message that is not a private message from a person');
      return;
    }
    const text = (message.text ?? '').trim();
    if (!text) return;
    const threadId = Number.isSafeInteger(message.message_thread_id) && message.message_thread_id! > 0 ? message.message_thread_id : undefined;
    const [command = '', argument = ''] = text.split(/\s+/, 2);
    const name = command.replace(/@\w+$/, '').toLowerCase();
    if (!link || link.userId !== from.id || link.chatId !== message.chat.id) {
      // Only `/start <code>` while a code is on screen links an account; anything else from an
      // account that is not the linked one gets no answer at all.
      if (name === '/start' && pairing && !link) {
        // A plain /start (Telegram's Start button, or typed) carries no code: say how to link (live test, 2026-11-07).
        if (!argument) {
          deps.log('telegram: a /start came without a code');
          await reply(message.chat.id, deps.text('Send /start with the code shown in Chat On Steroids: Settings → Phone notifications → Telegram.'), inThread(threadId));
          return;
        }
        if (argument.toUpperCase() !== pairing.code || deps.now() > pairing.until) {
          deps.log('telegram: a /start came with a code that is not the one on screen, or came too late');
          await reply(message.chat.id, deps.text('This code is not valid any more. Get a new one in Chat On Steroids: Settings → Phone notifications → Telegram.'), inThread(threadId));
          return;
        }
        const linked: TelegramLink = { userId: from.id, chatId: message.chat.id, userName: from.username ? `@${from.username}` : (from.first_name ?? '').slice(0, 64),
          botName: botName ?? '', linkedAt: deps.now() };
        await deps.saveLink(linked);
        pairing = null;
        deps.log('telegram: linked to the Telegram account that sent the code');
        setState('linked');
        await reply(message.chat.id, deps.text('Connected to Chat On Steroids. Its notifications arrive here.'), { ...chatMenuButton(), ...inThread(threadId) });
        return;
      }
      if (deps.now() - strangersLoggedAt >= 60_000) {
        strangersLoggedAt = deps.now();
        deps.log('telegram: ignored a message from a Telegram account that is not the linked one');
      }
      return;
    }
    if (deps.now() - message.date * 1000 > STALE_MS) {
      deps.log(`telegram: did not answer ${name.startsWith('/') ? name : 'a message'} sent while the app could not answer`);
      return;
    }
    const topicSession = threadId && topics?.sessionFor(threadId);
    if (name === '/topics' && topics) {
      if (argument === 'off') {
        await topics.disable();
        if (epoch !== credentialGeneration || deps.link() !== link) return;
        await reply(message.chat.id, deps.text('Topics are off.'), inThread(threadId));
        return;
      }
      const result = await topics.enable();
      if (epoch !== credentialGeneration || deps.link() !== link) return;
      await reply(message.chat.id, result === 'enabled' ? deps.text('Topics are on. Send messages directly inside a chat topic. Use /chats to open older chats, /new <message> to start one, and /topics off to stop mirroring.')
        : result === 'details' ? detailsHint()
        : result === 'unavailable' ? deps.text('Enable Threaded mode for your bot in @BotFather, then send /topics.')
        : deps.text('Could not do that. Open the chat in Chat On Steroids.'), inThread(threadId));
      if (result === 'enabled') void topics.sync();
      return;
    }
    if (name === '/new' && topics?.enabled() && deps.topicStore?.createChat) {
      const prompt = text.slice(command.length).trim();
      if (!prompt || topicSession) {
        await reply(message.chat.id, deps.text('Use /new <message> in General or in a new, unlinked topic.'), inThread(threadId));
        return;
      }
      const create = () => deps.topicStore!.createChat!(prompt);
      const created = await (threadId && threadId !== 1 ? topics.createInThread(threadId, create) : create()).catch(() => 'failed' as const);
      if (epoch !== credentialGeneration || deps.link() !== link) return;
      if (typeof created === 'object') {
        const { sessionId } = created;
        if (epoch !== credentialGeneration || deps.link() !== link) return;
        await reply(message.chat.id, deps.text('New chat queued. Its topic will appear when it is connected.'), inThread(threadId));
        void topics.sync([sessionId]);
      } else {
        await reply(message.chat.id, deps.text(STEER_TEXTS[created]), inThread(threadId));
      }
      return;
    }
    // A native topic is an exact target. Never fall through to the legacy "only chat"
    // selection, including stale, unbound, or disabled topics.
    if (threadId) {
      if (!topicSession) {
        if (name === '/chats' || name === '/status') {
          await showChats(message.chat.id, 0, threadId);
          return;
        }
        await reply(message.chat.id, deps.text('This topic is not linked to a CoS chat. Use /new <message> here or /chats to select an existing chat.'), inThread(threadId));
        return;
      }
      const chat = await ownChat(topicSession);
      if (epoch !== credentialGeneration || deps.link() !== link || topics?.sessionFor(threadId) !== topicSession) return;
      if (!chat) {
        await reply(message.chat.id, deps.text('That chat cannot take messages from here.'), inThread(threadId));
        return;
      }
      const action: ChatAction | null = name === '/stop' ? 'stop' : name === '/pause' ? 'pause' : name === '/resume' ? 'resume' : null;
      if (action) await actOn(message.chat.id, action, name, topicSession, threadId);
      else if (name === '/history') {
        if (!await topics?.history(threadId, deps.text('Recent recorded history:'), deps.text('No recorded answer yet.'))) await reply(message.chat.id, deps.details() ? deps.text('Could not do that. Open the chat in Chat On Steroids.') : detailsHint(), inThread(threadId));
      } else if (name === '/status' || name === '/help' || name === '/start') {
        await showChat(message.chat.id, chat, 1, false, threadId);
      } else if (name === '/chats') await showChats(message.chat.id, 0, threadId);
      else if (!name.startsWith('/')) {
        const result = await deps.steer(topicSession, text).catch(() => 'failed' as const);
        if (epoch !== credentialGeneration || deps.link() !== link) return;
        await reply(message.chat.id, deps.text(STEER_TEXTS[result]), inThread(threadId));
      } else await reply(message.chat.id, deps.text('Send a message here. Commands: /stop, /pause, /resume, /history.'), inThread(threadId));
      return;
    }
    const repliedTo = message.reply_to_message?.message_id;
    const about = repliedTo === undefined ? undefined : notices.get(repliedTo);
    const action: ChatAction | null = name === '/stop' ? 'stop' : name === '/pause' ? 'pause' : name === '/resume' ? 'resume' : null;
    if (name === '/status' || name === '/chats') {
      deps.log(`telegram: answered ${name}`);
      await showChats(message.chat.id);
    } else if (name === '/help' || name === '/start') {
      deps.log(`telegram: answered ${name}`);
      await reply(message.chat.id, deps.text('Use /chats to choose a chat. Tap its buttons or reply to its chat card to send an instruction.'), chatMenuButton());
    } else if (repliedTo !== undefined && !about && (action || !name.startsWith('/'))) {
      deps.log(`telegram: ${action ? name : 'a reply'} answered a message it does not know (older than the last ${MAX_NOTICES} notifications, or not a notification); nothing was done`);
      await reply(message.chat.id, deps.text('This message has no chat attached or has expired. Use /chats, then choose a chat and reply to its card.'), chatMenuButton());
    } else if (action) {
      await actOn(message.chat.id, action, name, about);
    } else if (about && text && !name.startsWith('/')) {
      const result = await deps.steer(about, text).catch(() => 'failed' as const);
      // The words stay out of the log: only that a reply went to which chat, and how.
      deps.log(`telegram: a reply to a notification for chat ${about}: ${result}`);
      remember(await reply(message.chat.id, deps.text(STEER_TEXTS[result])), about);
    } else {
      deps.log('telegram: answered a message that is no command it knows');
      await reply(message.chat.id, deps.text('Use /chats to choose a chat. Tap its buttons or reply to its chat card to send an instruction.'), chatMenuButton());
    }
  }

  /** `/stop`, `/pause`, `/resume`: the chat replied to, else the only one it can mean. */
  async function actOn(chatId: number, action: ChatAction, name: string, about: string | undefined, threadId?: number): Promise<void> {
    const epoch = credentialGeneration;
    let sessionId = about;
    if (!sessionId) {
      const candidates = await deps.targets(action).catch(() => [] as Array<{ sessionId: string }>);
      if (epoch !== credentialGeneration) return;
      if (candidates.length !== 1) {
        deps.log(`telegram: ${name} without a reply could mean ${candidates.length} chats; nothing was done`);
        if (candidates.length) await showChats(chatId);
        else await reply(chatId, deps.text(ACTION_TEXTS[action].none));
        return;
      }
      sessionId = candidates[0]!.sessionId;
    }
    const result = await deps.act(action, sessionId).catch(() => 'failed' as const);
    if (epoch !== credentialGeneration) return;
    deps.log(`telegram: ${name} for chat ${sessionId}: ${result}`);
    remember(await reply(chatId, deps.text(result === 'failed' ? 'Could not do that. Open the chat in Chat On Steroids.'
      : result === 'refused' ? 'That chat cannot take messages from here.' : ACTION_TEXTS[action][result]), inThread(threadId)), sessionId);
  }

  async function handleButton(query: NonNullable<Update['callback_query']>): Promise<void> {
    const link = deps.link();
    const epoch = credentialGeneration;
    const answer = (text: string) => call('answerCallbackQuery', { callback_query_id: query.id, ...(text ? { text } : {}) }).catch(() => null);
    if (!link || query.from.id !== link.userId || query.message?.chat.id !== link.chatId) {
      deps.log('telegram: ignored a button pressed by a Telegram account that is not the linked one');
      return;
    }
    if (query.data?.startsWith('chat:')) {
      const id = query.data.slice(5);
      const target = chatButtons.get(id);
      if (!target) {
        await answer(deps.text('This message has no chat attached or has expired. Use /chats, then choose a chat and reply to its card.'));
        return;
      }
      await answer('');
      if (epoch !== credentialGeneration || deps.link() !== link) return;
      if ('page' in target) {
        await showChats(link.chatId, target.page, query.message?.message_thread_id);
        return;
      }
      const chat = await ownChat(target.sessionId);
      if (epoch !== credentialGeneration || deps.link() !== link) return;
      if (!chat) {
        await reply(link.chatId, deps.text('That chat cannot take messages from here.'));
        return;
      }
      if (target.action === 'open' || target.action === 'write') {
        if (topics?.enabled()) await openTopic(link, chat, target.number, query.message?.message_thread_id);
        else await showChat(link.chatId, chat, target.number, target.action === 'write');
      } else if (target.action === 'answer') {
        // The preference may have changed since the button was sent.
        if (!deps.details()) {
          await reply(link.chatId, detailsHint(), chatMenuButton());
          return;
        }
        const text = await deps.lastAnswer(chat.sessionId).catch(() => undefined);
        if (!deps.details() || epoch !== credentialGeneration || deps.link() !== link) return;
        if (text === undefined) {
          await reply(link.chatId, deps.text('Could not do that. Open the chat in Chat On Steroids.'), chatMenuButton());
          return;
        }
        const preview = (text ?? '').slice(0, 3000).replace(/[\uD800-\uDBFF]$/u, '') + ((text?.length ?? 0) > 3000 ? '\n…' : '');
        remember(await reply(link.chatId, `${chatLabel(chat, target.number)}\n\n${preview || deps.text('No recorded answer yet.')}`, chatMenuButton()), chat.sessionId);
      } else {
        chatButtons.delete(id);
        const threadId = query.message?.message_thread_id;
        if (threadId && threadId !== 1 && topics?.sessionFor(threadId) !== chat.sessionId) return;
        await actOn(link.chatId, target.action, '/' + target.action, chat.sessionId, threadId);
        const updated = await ownChat(chat.sessionId);
        if (updated && epoch === credentialGeneration && deps.link() === link) await showChat(link.chatId, updated, target.number, false, threadId);
      }
      return;
    }
    const target = query.data?.startsWith('deny:') ? buttons.get(query.data.slice(5)) : undefined;
    if (!target) {
      deps.log('telegram: a Deny button from an older message was pressed; nothing was answered');
      await answer(deps.text('Already answered.'));
      return;
    }
    const result = await deps.deny(target.sessionId, target.cardId).catch(() => 'failed' as const);
    buttons.delete(query.data!.slice(5));
    deps.log(`telegram: Deny pressed for an approval in chat ${target.sessionId}: ${result}`);
    const said = result === 'denied' ? deps.text('Denied from Telegram at {0}.', [clock(deps.now())])
      : result === 'already' ? deps.text('Already answered.') : deps.text('Could not deny it. Open the chat in Chat On Steroids.');
    await answer(said);
    if (query.message) {
      await call('editMessageText', { chat_id: query.message.chat.id, message_id: query.message.message_id,
        text: `${query.message.text ?? ''}\n\n${said}`.trim(), reply_markup: { inline_keyboard: [] } }).catch(() => null);
    }
  }

  async function poll(signal: AbortSignal): Promise<void> {
    let failures = 0;
    while (!signal.aborted) {
      let answer: TelegramReply;
      try {
        answer = await call('getUpdates', { offset, timeout: POLL_SECONDS, allowed_updates: ['message', 'callback_query'] }, signal);
      } catch (error) {
        if (signal.aborted) return;
        const wait = RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!;
        if (failures === 1) deps.log(`telegram: could not reach Telegram (${error instanceof Error ? error.message : String(error)}); trying again`);
        await deps.sleep(wait, signal).catch(() => undefined);
        continue;
      }
      if (!answer.ok) {
        if (answer.error_code === 401 || answer.error_code === 404) {
          deps.log('telegram: Telegram refused the bot token; the bot stops until a new token is given');
          setState('token-refused');
          return;
        }
        if (answer.error_code === 409) {
          if (state !== 'conflict') deps.log('telegram: another app is reading this bot\'s messages (another computer?); trying again in a minute');
          setState('conflict');
          await deps.sleep(CONFLICT_RETRY_MS, signal).catch(() => undefined);
          continue;
        }
        const wait = RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!;
        deps.log(`telegram: Telegram answered an error (${answer.error_code ?? 'no code'}); trying again`);
        await deps.sleep(wait, signal).catch(() => undefined);
        continue;
      }
      if (failures > 0) deps.log('telegram: reached Telegram again');
      failures = 0;
      if (state === 'conflict') {
        setState(deps.link() ? 'linked' : pairing ? 'pairing' : 'off');
        void topics?.sync();
      }
      topics?.retry();
      const updates = Array.isArray(answer.result) ? answer.result as Update[] : [];
      for (const update of updates) {
        if (signal.aborted) return;
        offset = Math.max(offset, update.update_id + 1);
        try {
          if (update.message) await handleMessage(update.message);
          else if (update.callback_query) await handleButton(update.callback_query);
        } catch (error) {
          deps.log(`telegram: could not handle a message: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // Pairing ends with its code: polling then runs only for a linked bot.
      if (!deps.link() && pairing && deps.now() > pairing.until) {
        pairing = null;
        deps.log('telegram: the linking code ran out; the bot is not linked');
        setState('off');
        return;
      }
    }
  }

  function startLoop(): void {
    if (loop) return;
    const controller = new AbortController();
    loop = controller;
    void poll(controller.signal).finally(() => { if (loop === controller) loop = null; });
  }

  function stopLoop(): void {
    loop?.abort();
    loop = null;
  }

  return {
    view(): TelegramView {
      const link = deps.link();
      return { state, botName: link?.botName ?? botName, userName: link?.userName ?? null,
        ...(state === 'pairing' && pairing ? { code: pairing.code, codeUntil: pairing.until } : {}) };
    },
    /** At app start: a linked bot listens again. */
    start(): void {
      topics?.start();
      if (deps.link()) { state = 'linked'; startLoop(); void topics?.sync(); }
    },
    stop() { credentialGeneration++; topics?.stop(); stopLoop(); },
    syncTopics(ids?: readonly string[]): Promise<void> { return topics?.sync(ids) ?? Promise.resolve(); },
    disableTopics(): Promise<void> { return topics?.disable() ?? Promise.resolve(); },
    /**
     * Checks a new token with Telegram and shows a code to link the account with. The caller has
     * saved the token; a token Telegram refuses throws a sentence for the window.
     */
    async connect(): Promise<TelegramView> {
      let me: TelegramReply;
      try { me = await call('getMe', {}); } catch {
        throw new Error('Telegram could not be reached. Check the connection and try again.');
      }
      const bot = me.result as { username?: string; is_bot?: boolean } | undefined;
      if (!me.ok || !bot?.username) {
        deps.log('telegram: Telegram refused the bot token');
        throw new Error('Telegram does not accept this bot token. Copy it again from @BotFather.');
      }
      stopLoop();
      credentialGeneration++;
      topics?.stop();
      // Notices and buttons of the earlier bot are not this one's: Telegram numbers messages per chat,
      // so an id here could name a session of the old bot (CodeRabbit on #1990).
      buttons.clear();
      notices.clear();
      chatButtons.clear();
      await deps.saveLink(null);
      botName = `@${bot.username}`;
      // Messages the bot got before this code was shown are not for it.
      try {
        const pending = await call('getUpdates', { offset: -1, timeout: 0 });
        const last = Array.isArray(pending.result) ? (pending.result as Update[]).at(-1) : undefined;
        offset = last ? last.update_id + 1 : 0;
      } catch { offset = 0; }
      pairing = { code: newCode(), until: deps.now() + PAIRING_MS };
      deps.log('telegram: the bot token works; waiting for /start with the code shown in Settings');
      state = 'pairing';
      deps.changed();
      topics?.start();
      startLoop();
      return this.view();
    },
    /** Forgets the link (the caller removes the token) and stops listening. */
    async disconnect(): Promise<void> {
      stopLoop();
      credentialGeneration++;
      topics?.stop();
      pairing = null;
      buttons.clear();
      notices.clear();
      chatButtons.clear();
      await deps.saveLink(null);
      botName = null;
      deps.log('telegram: disconnected');
      setState('off');
    },
    /**
     * One notification, with Deny under it for an approval (`cardId`). A notification about a chat
     * is remembered with it, so a reply acts on that chat. False when it did not go out.
     */
    async send(text: string, about?: { sessionId?: string; cardId?: string }): Promise<boolean> {
      const link = deps.link();
      const epoch = credentialGeneration;
      if (!link) return false;
      let markup: Record<string, unknown> = {};
      let id: string | null = null;
      if (about?.sessionId && about.cardId) {
        id = String(nextButton++);
        buttons.set(id, { sessionId: about.sessionId, cardId: about.cardId });
        while (buttons.size > MAX_BUTTONS) buttons.delete(buttons.keys().next().value!);
        markup = { reply_markup: { inline_keyboard: [[{ text: deps.text('Deny'), callback_data: `deny:${id}` }]] } };
      }
      const threadId = about?.sessionId ? await topics?.threadFor(about.sessionId).catch(() => null) : null;
      if (deps.link() !== link || epoch !== credentialGeneration) return false;
      const answer = await reply(link.chatId, text, { ...markup, ...inThread(threadId) });
      if (!answer?.ok && id) buttons.delete(id);
      if (about?.sessionId) remember(answer, about.sessionId);
      return !!answer?.ok;
    }
  };
}

const clock = (at: number): string => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
