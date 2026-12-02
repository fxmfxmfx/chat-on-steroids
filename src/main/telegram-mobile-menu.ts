import type { ReasoningEffort } from '../shared/session.js';
import type { ChatAction, TelegramLink, TelegramReply, TelegramText } from './telegram.js';
import type { createTelegramTopics } from './telegram-topics.js';
import type { StatusChat } from './telegram-status.js';
import { mobileText, selectionAvailable, type MobileBackend, type MobileSelection } from './telegram-mobile.js';

type Chat = StatusChat & { sessionId: string; paused?: boolean };
type Button = { text: string; callback_data: string } | { text: string; url: string };
export const MOBILE_PAGES = ['home', 'projects', 'models', 'plan', 'nav', 'answer', 'files'] as const;
type Page = typeof MOBILE_PAGES[number];
export type MobileAction = { kind: Page; page?: number } |
  { kind: 'open'; sessionId: string } | { kind: 'abandon'; sessionId: string } | { kind: 'new'; projectId: string | null } | { kind: 'efforts'; model: string } |
  { kind: 'select'; selection: MobileSelection | null } | { kind: 'control'; action: ChatAction; turnId?: string } |
  { kind: 'image'; assetId: string } | { kind: 'export' };

const EFFORT_NAMES: Record<ReasoningEffort, TelegramText> = { none: 'Instant', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', pro: 'Pro' };
const PAGE_SIZE = 8;
const safeLabel = (text: string) => mobileText(text).replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[\uD800-\uDBFF]$/u, '');

export function createMobileMenu(deps: {
  backend: MobileBackend;
  topics: ReturnType<typeof createTelegramTopics>;
  link(): TelegramLink | null;
  details(): boolean;
  text(source: TelegramText, values?: readonly (string | number)[]): string;
  chats(): Promise<Chat[]>;
  button(label: string, action: MobileAction, thread?: number): Button;
  reply(chatId: number, text: string, extra?: Record<string, unknown>, guard?: () => boolean): Promise<TelegramReply | null>;
  api(method: string, params: Record<string, unknown>, guard?: () => boolean): Promise<TelegramReply>;
  act(action: ChatAction, id: string, thread: number, turnId?: string): Promise<void>;
  answer(chat: Chat, thread: number): Promise<void>;
  lastAnswer(id: string): Promise<string | null>;
  upload?(thread: number, name: string, bytes: Uint8Array, current: () => boolean): Promise<boolean>;
}) {
  const t = deps.text;
  const stable = (label: TelegramText, page: Page): Button => ({ text: t(label), callback_data: 'mobile:' + page });
  const button = (label: string, action: MobileAction, thread?: number) => deps.button(label, action, thread);
  const title = (chat: Chat | undefined, row: ReturnType<typeof deps.topics.binding>) =>
    chat && deps.details() ? safeLabel(chat.title) || t('Chat {0}', [row?.number ?? 0]) : t('Chat {0}', [row?.number ?? 0]);
  const url = (link: TelegramLink, thread: number) => 'https://t.me/' + link.botName.replace(/^@/, '') + '/' + thread;

  async function render(link: TelegramLink, thread: number | undefined, text: string, keyboard: Button[][], edit?: number, requireDetails = deps.details()): Promise<(TelegramReply & { edited?: boolean }) | null> {
    const guard = () => deps.link() === link && deps.topics.enabled() &&
      (thread === undefined || !!deps.topics.binding(thread)) && (!requireDetails || deps.details());
    if (!guard()) return null;
    const markup = { inline_keyboard: keyboard.filter(row => row.length) };
    if (edit !== undefined) {
      const result = await deps.api('editMessageText', { chat_id: link.chatId, message_id: edit, text: mobileText(text), reply_markup: markup }, guard).catch(() => null);
      if (result?.ok || result?.error_code === 400 && /not modified/i.test(result.description ?? '')) return { ...result, edited: true };
      const session = thread === undefined ? undefined : deps.topics.session(thread);
      if (session && thread !== undefined && result && !result.ok) void deps.topics.forgetMissing(session, thread, result, link).catch(() => false);
      // A refused edit is not always a missing panel (e.g. invalid markup). Never send
      // a replacement after an ambiguous error, or merely because of flood control.
      if (!result || result.error_code !== 400 || !/message to edit not found|message can.t be edited|message_id_invalid/i.test(result.description ?? '')) return result;
    }
    return deps.reply(link.chatId, text, { ...(thread === undefined ? {} : { message_thread_id: thread }), reply_markup: markup, disable_notification: true }, guard);
  }
  async function context(thread?: number) {
    const link = deps.link(), row = thread === undefined ? undefined : deps.topics.binding(thread);
    if (!link || !deps.topics.enabled() || thread !== undefined && !row) return null;
    const chats = await deps.chats();
    if (deps.link() !== link || thread !== undefined && deps.topics.binding(thread)?.sessionId !== row?.sessionId) return null;
    const chat = chats.find(c => c.sessionId === row?.sessionId && c.own !== false && c.available !== false);
    if (thread !== undefined && !chat && !row?.draft) return null;
    return { link, row, chat, chats };
  }
  function pagination(page: number, count: number, kind: 'projects' | 'models' | 'nav', thread?: number) {
    const current = Math.max(0, Math.min(Math.floor(page), Math.max(0, Math.ceil(count / PAGE_SIZE) - 1)));
    return { current, slice: <T>(items: T[]) => items.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE),
      controls: [...(current > 0 ? [button(t('Back'), { kind, page: current - 1 }, thread)] : []),
        ...((current + 1) * PAGE_SIZE < count ? [button(t('Next'), { kind, page: current + 1 }, thread)] : [])] };
  }
  async function home(thread: number, edit?: number, pin = false): Promise<number | undefined> {
    const ctx = await context(thread);
    if (!ctx?.row) return;
    const { link, row, chat } = ctx;
    if (pin && edit === undefined) edit = row.panelId;
    const detailed = deps.details();
    const progress = await deps.backend.progress(row.sessionId).catch(() => ({ queued: 0 } as Awaited<ReturnType<MobileBackend['progress']>>));
    const name = title(chat, row);
    const state = !chat ? row.draft?.submitted ? t('Opening chat') : t('New chat — send your first task') :
      chat.approval ? t('waits for your approval') : chat.working || chat.held ? t('working') : chat.paused ? t('Paused') : t('Idle');
    const lines = [chat ? name : t('New chat'), state + (chat?.automation ? ' · ' + chat.automation : ''),
      ...(progress.queued ? [t('Queued messages: {0}', [progress.queued])] : []),
      ...(progress.issue ? [t('Delivery needs attention. Check the chat in CoS.')] : []),
      ...(!chat && row.draft?.submitted && (progress.opening === 'unknown' || progress.opening === 'failed' || progress.opening === undefined && (row.lastResult === 'claimed' || row.lastResult === 'failed') && !progress.queued)
        ? [t('Message admission is uncertain. Check CoS before resending.')] : []),
      ...(deps.details() && progress.activity ? [safeLabel(progress.activity)] : []),
      ...(progress.model ? [t('Current model: {0}', [safeLabel(progress.model)])] : []),
      t('Next message: {0}', [row.selection ? safeLabel(deps.backend.models().find(m => m.id === row.selection!.model)?.label ?? row.selection.model) + ' · ' + t(EFFORT_NAMES[row.selection.reasoningEffort]) : t('Automatic')]),
      '', !chat && row.draft?.submitted ? t('Chat is opening. Refresh its status before sending more.') : t('Write a task or attach a file in this topic.')];
    const controls: Button[] = [];
    if (chat && (chat.working || chat.held) && progress.turnId) controls.push(button(t('Stop'), { kind: 'control', action: 'stop', turnId: progress.turnId }, thread));
    if (chat?.automation) controls.push(button(t('Pause'), { kind: 'control', action: 'pause' }, thread));
    if (chat?.paused) controls.push(button(t('Resume'), { kind: 'control', action: 'resume' }, thread));
    const keyboard: Button[][] = [
      [stable('Refresh', 'home'), stable('Model', 'models')],
      ...(chat && deps.details() ? [[stable('Plan', 'plan'), stable('Last answer', 'answer')], [stable('Files', 'files')]] : []),
      controls, [stable('Chats', 'nav'), stable('New chat', 'projects')]
    ];
    const sent = await render(link, thread, lines.join('\n'), keyboard, edit, detailed);
    if (!sent?.ok && !(sent?.error_code === 400 && /not modified/i.test(sent.description ?? ''))) return;
    const message = (sent?.result as { message_id?: number } | undefined)?.message_id ?? (sent.edited ? edit : undefined);
    if (message === undefined || !Number.isSafeInteger(message) || message <= 0 || deps.link() !== link) return;
    if (pin) {
      // Retain a successfully sent panel even if pinning fails. A later explicit
      // refresh edits and re-pins that same message, instead of sending duplicates.
      const current = () => deps.link() === link && deps.topics.binding(thread)?.sessionId === row.sessionId;
      if (current()) {
        const pinned = await deps.api('pinChatMessage', { chat_id: link.chatId, message_id: message, disable_notification: true }, current).catch(() => null);
        if (pinned && !pinned.ok) void deps.topics.forgetMissing(row.sessionId, thread, pinned, link).catch(() => false);
      }
    }
    return message;
  }

  async function handle(action: MobileAction, thread?: number, edit?: number, creationId?: string) {
    const ctx = await context(thread);
    if (!ctx) return false;
    const { link, chat, row, chats } = ctx;
    const back = thread === undefined ? stable('Chats', 'nav') : stable('Back', 'home');
    const detailed = deps.details();
    const show = (text: string, buttons: Button[][]) => render(link, thread, text, buttons, edit, detailed);
    const current = () => deps.link() === link && deps.topics.enabled() && (thread === undefined || deps.topics.binding(thread)?.sessionId === row?.sessionId);
    if (action.kind === 'home') {
      if (thread !== undefined) {
        const pin = edit === undefined || edit === row?.panelId || row?.panelId === undefined;
        const message = await home(thread, edit, pin);
        if (message !== undefined && pin && current()) await deps.topics.recordPanel(thread, message);
      }
      else await handle({ kind: 'nav' }, thread, edit);
    } else if (action.kind === 'nav') {
      const items = chats.filter(c => c.own !== false && c.available !== false);
      const pending = deps.topics.pending().filter(r => !items.some(c => c.sessionId === r.sessionId));
      const rows = [...items.map((c, i) => ({ sessionId: c.sessionId, label: (c.approval ? '🟡 ' : c.working ? '🟢 ' : c.paused ? '⏸ ' : '⚪ ') + (deps.topics.thread(c.sessionId) !== undefined ? title(c, deps.topics.binding(deps.topics.thread(c.sessionId)!)) : deps.details() ? safeLabel(c.title) : t('Chat {0}', [i + 1])) })),
        ...pending.map(r => ({ sessionId: r.sessionId, label: (r.thread === null ? '⚠ ' : '') + t('New chat') + ' · ' + r.number }))];
      const p = pagination(action.page ?? 0, rows.length, 'nav', thread);
      // The sidebar is the direct navigation path. Selecting a chat here checks the
      // topic and repairs its panel before issuing a link, including after deletion.
      await show(t('Chats'), [...p.slice(rows).map(r => [button(r.label, { kind: 'open', sessionId: r.sessionId }, thread)]), p.controls,
        [stable('New chat', 'projects'), ...(thread !== undefined ? [back] : [])]]);
    } else if (action.kind === 'open') {
      const target = chats.find(c => c.sessionId === action.sessionId && c.own !== false && c.available !== false);
      const draft = deps.topics.pending().find(r => r.sessionId === action.sessionId);
      if ((!target && !draft) || !current()) return false;
      const project = !target && draft?.draft?.projectId && deps.details()
        ? (await deps.backend.projects()).find(p => p.id === draft.draft!.projectId) : undefined;
      if (!current()) return true;
      const native = target ? await deps.topics.ensure(target, true) :
        await deps.topics.recoverDraft(action.sessionId, t('New chat') + (project && deps.details() ? ' · ' + project.name : ''));
      if (!current()) return true;
      if (native === undefined) {
        const latest = deps.topics.pending().find(r => r.sessionId === action.sessionId);
        const discardable = !target && latest && !latest.draft?.submitted && latest.thread === null;
        await show(discardable ? t('Topic creation is uncertain. Discarding the draft will not delete a Telegram topic.') : t('Could not create a topic. Check CoS before trying again.'),
          [...(discardable ? [[button(t('Discard unused draft'), { kind: 'abandon', sessionId: action.sessionId }, thread)]] : []), [back]]);
        return true;
      }
      const panel = await home(native, undefined, true);
      if (panel !== undefined && current()) await deps.topics.recordPanel(native, panel);
      if (current()) await show(target ? title(target, deps.topics.binding(native)) : t('New chat'), [[{ text: t('Open topic'), url: url(link, native) }], [back]]);
    } else if (action.kind === 'abandon') {
      if (!current() || chats.some(c => c.sessionId === action.sessionId) || !await deps.topics.abandonDraft(action.sessionId)) return false;
      if (current()) await handle({ kind: 'nav' }, thread, edit);
    } else if (action.kind === 'projects') {
      if (!deps.backend.allowed()) { await show(t('Sending messages to chats from Telegram is off. Turn it on in Chat On Steroids: Settings → Phone notifications → Telegram.'), [[back]]); return true; }
      const projects = deps.details() ? await deps.backend.projects() : [];
      if (!current()) return true;
      if (!deps.details()) projects.length = 0;
      const p = pagination(action.page ?? 0, projects.length, 'projects', thread);
      await show(t('Choose a project') + (deps.details() ? '' : '\n' + t('Turn on {0}', [t('Include chat names and answers')])), [
        [button(t('Without project'), { kind: 'new', projectId: null }, thread)],
        ...p.slice(projects).map(p => [button(safeLabel(p.name), { kind: 'new', projectId: p.id }, thread)]), p.controls, [back]
      ]);
    } else if (action.kind === 'new') {
      if (!creationId || !deps.backend.allowed()) return false;
      const projects = action.projectId ? await deps.backend.projects() : [];
      const project = projects.find(p => p.id === action.projectId);
      if (!current() || !deps.backend.allowed()) return false;
      if (action.projectId && (!deps.details() || !project)) { await show(t('Project is no longer available.'), [[stable('New chat', 'projects'), back]]); return true; }
      const newThread = await deps.topics.createDraft(creationId, action.projectId, t('New chat') + (project ? ' · ' + project.name : ''));
      if (!current()) return true;
      if (newThread === undefined) { await show(t('Could not create a topic. Check CoS before trying again.'), [[back]]); return true; }
      await show(t('New chat — send your first task'), [[{ text: t('Open topic'), url: url(link, newThread) }], [back]]);
      const panel = await home(newThread, undefined, true);
      if (panel !== undefined && current()) await deps.topics.recordPanel(newThread, panel);
    } else if (action.kind === 'models') {
      if (!row) return false;
      const models = deps.backend.models();
      const p = pagination(action.page ?? 0, models.length, 'models', thread);
      await show(t('Choose model for the next message') + (!models.length ? '\n' + t('No model catalog. Refresh models in CoS.') : ''), [
        [button(t('Automatic'), { kind: 'select', selection: null }, thread)],
        ...p.slice(models).map(m => [button(safeLabel(m.label), { kind: 'efforts', model: m.id }, thread)]), p.controls, [back]
      ]);
    } else if (action.kind === 'efforts') {
      const model = deps.backend.models().find(m => m.id === action.model);
      if (!row || !model) { await show(t('No model catalog. Refresh models in CoS.'), [[stable('Model', 'models'), back]]); return true; }
      await show(safeLabel(model.label) + '\n' + t('Choose reasoning effort'), [
        ...model.efforts.map(reasoningEffort => [button(t(EFFORT_NAMES[reasoningEffort]), { kind: 'select', selection: { model: model.id, reasoningEffort } }, thread)]),
        [stable('Model', 'models'), back]
      ]);
    } else if (action.kind === 'select') {
      if (!row || thread === undefined) return false;
      if (!deps.backend.allowed()) { await show(t('Sending messages to chats from Telegram is off. Turn it on in Chat On Steroids: Settings → Phone notifications → Telegram.'), [[back]]); return true; }
      if (!selectionAvailable(deps.backend.models(), action.selection)) { await show(t('Selected model is no longer available.'), [[stable('Model', 'models'), back]]); return true; }
      if (current() && await deps.topics.select(thread, action.selection)) await home(thread, edit);
    } else if (action.kind === 'control') {
      if (!chat || thread === undefined) return false;
      if (action.action === 'stop' && !action.turnId) return false;
      if (current()) await deps.act(action.action, chat.sessionId, thread, action.turnId);
      await home(thread, edit);
    } else if (action.kind === 'plan') {
      if (!chat || !deps.details()) return false;
      const plan = await deps.backend.plan(chat.sessionId);
      if (!current() || !deps.details()) return true;
      await show(plan.length ? t('Plan') + ' · ' + plan.filter(p => p.status === 'completed').length + '/' + plan.length + '\n\n' +
        plan.map(p => (p.status === 'completed' ? '✅ ' : p.status === 'in_progress' ? '▶ ' : '○ ') + mobileText(p.step).slice(0, 160)).join('\n') : t('No recorded plan yet.'), [[stable('Refresh', 'plan'), back]]);
    } else if (action.kind === 'answer') {
      if (!chat || thread === undefined || !deps.details()) return false;
      await deps.answer(chat, thread);
    } else if (action.kind === 'files') {
      if (!chat || !deps.details() || !deps.upload) return false;
      const images = await deps.backend.images(chat.sessionId);
      if (!current() || !deps.details()) return true;
      await show(t('Recorded images and answer export'), [[button(t('Export answer (.txt)'), { kind: 'export' }, thread)],
        ...images.slice(0, 8).map(image => [button(safeLabel(image.name), { kind: 'image', assetId: image.id }, thread)]), [back]]);
    } else if (action.kind === 'image' || action.kind === 'export') {
      if (!chat || thread === undefined || !deps.details() || !deps.upload) return false;
      const still = () => current() && deps.details();
      const payload = action.kind === 'image' ? await deps.backend.image(chat.sessionId, action.assetId) :
        await deps.lastAnswer(chat.sessionId).then(text => text ? { name: 'answer.txt', bytes: Buffer.from(mobileText(text), 'utf8') } : null);
      if (!still()) return true;
      if (!payload || !await deps.upload(thread, payload.name, payload.bytes, still)) await show(t('File is unavailable or Telegram refused it.'), [[stable('Files', 'files'), back]]);
    }
    return true;
  }
  return { home, handle, newButton: () => stable('New chat', 'projects'), navButton: () => stable('Chats', 'nav') };
}
