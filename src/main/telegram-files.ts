import { MOBILE_FILE_LIMIT, mobileText, type MobileFile } from './telegram-mobile.js';
import type { TelegramReply } from './telegram.js';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const validFileId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_=-]{1,1024}$/.test(id);
export function telegramFileName(name: string): string {
  return mobileText(name.split(/[\\/]/).at(-1) ?? '').replace(/[\x00-\x1f\x7f]/g, '_').slice(0, 120) || 'attachment';
}

/** The server-provided path is data, never a URL. Never follow redirects carrying the token. */
export async function downloadTelegramFile(file: MobileFile, token: string, api: (id: string) => Promise<TelegramReply>,
  fetch: Fetch, current: () => boolean): Promise<Uint8Array> {
  const sizeOK = (n: unknown) => n === undefined || typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= MOBILE_FILE_LIMIT;
  if (!current() || !validFileId(file.id) || !sizeOK(file.size)) throw new Error('Invalid Telegram file');
  const info = await api(file.id);
  const remote = info.result as { file_path?: unknown; file_size?: unknown } | undefined;
  if (!info.ok || !current() || !sizeOK(remote?.file_size) || typeof remote?.file_path !== 'string') throw new Error('Telegram file unavailable');
  const segments = remote.file_path.split('/');
  if (!segments.length || segments.length > 10 || !segments.every(s => /^[A-Za-z0-9_.-]{1,180}$/.test(s) && s !== '.' && s !== '..')) throw new Error('Invalid Telegram file path');
  const response = await fetch('https://api.telegram.org/file/bot' + token + '/' + segments.map(encodeURIComponent).join('/'), {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(45_000)
  });
  const length = response.headers.get('content-length');
  if (!response.ok || !response.body || !current() || length !== null && !sizeOK(Number(length))) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Telegram download refused');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0, finished = false;
  try {
    while (current()) {
      const part = await reader.read();
      if (part.done) { finished = true; break; }
      total += part.value.byteLength;
      if (total > MOBILE_FILE_LIMIT) throw new Error('Telegram file too large');
      chunks.push(part.value);
    }
    if (!finished || !current() || !total || (typeof remote.file_size === 'number' && total !== remote.file_size)) throw new Error('Incomplete Telegram file');
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
    return result;
  } finally { if (!finished) await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

/** Explicit exports only. The caller supplies recorded bytes, never a filesystem path. */
export async function uploadTelegramDocument(token: string, chatId: number, thread: number, name: string, bytes: Uint8Array,
  fetch: Fetch, current: () => boolean): Promise<TelegramReply> {
  if (!current() || !bytes.length || bytes.length > 50 * 1024 * 1024) return { ok: false };
  const form = new FormData();
  form.set('chat_id', String(chatId));
  form.set('message_thread_id', String(thread));
  form.set('disable_notification', 'true');
  form.set('document', new Blob([Uint8Array.from(bytes)]), telegramFileName(name));
  if (!current()) return { ok: false };
  try {
    const response = await fetch('https://api.telegram.org/bot' + token + '/sendDocument', {
      method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(60_000)
    });
    const data = await response.json().catch(() => null) as TelegramReply | null;
    return data && typeof data.ok === 'boolean' ? data : { ok: false, error_code: response.status };
  } catch { return { ok: false }; }
}

type TelegramMedia = { file_id?: unknown; file_name?: unknown; file_size?: unknown; width?: number; height?: number };
export function extractTelegramFile(message: { document?: TelegramMedia; photo?: TelegramMedia[]; voice?: TelegramMedia }): MobileFile | null {
  const candidates = message.document ? [message.document] : message.voice ? [message.voice] : [...(message.photo ?? [])].reverse();
  for (const file of candidates) {
    if (!validFileId(file.file_id) || file.file_size !== undefined &&
        (typeof file.file_size !== 'number' || !Number.isSafeInteger(file.file_size) || file.file_size <= 0 || file.file_size > MOBILE_FILE_LIMIT)) continue;
    return { id: file.file_id, name: telegramFileName(typeof file.file_name === 'string' ? file.file_name : message.document ? 'attachment' : message.voice ? 'voice.ogg' : 'photo.jpg'),
      ...(typeof file.file_size === 'number' ? { size: file.file_size } : {}) };
  }
  return null;
}
