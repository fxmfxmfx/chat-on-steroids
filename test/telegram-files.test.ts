import { expect, it, vi } from 'vitest';
import { downloadTelegramFile, extractTelegramFile, telegramFileName, uploadTelegramDocument } from '../src/main/telegram-files.js';
import { MOBILE_FILE_LIMIT } from '../src/main/telegram-mobile.js';

const token = 'test-token';
const file = { id: 'opaque_file', name: 'test.pdf', size: 3 };
const info = () => Promise.resolve({ ok: true, result: { file_path: 'documents/file_2.pdf', file_size: 3 } });

it('fetches the Telegram-authorized path only, bounds data, and does not follow redirects', async () => {
  const api = vi.fn(info);
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(new Uint8Array([1, 2, 3])));
  expect(await downloadTelegramFile(file, token, api, fetch, () => true)).toEqual(new Uint8Array([1, 2, 3]));
  expect(api).toHaveBeenCalledExactlyOnceWith(file.id);
  expect(fetch.mock.calls[0]).toEqual(['https://api.telegram.org/file/bottest-token/documents/file_2.pdf', expect.objectContaining({ method: 'GET', redirect: 'error' })]);
});

it.each(['https://evil.example/x', '../secrets', 'files/%2e%2e/token', 'files/../../secret', '/absolute', 'files\\escape'])('refuses unsafe file path %s before the download', async file_path => {
  const fetch = vi.fn();
  await expect(downloadTelegramFile(file, token, async () => ({ ok: true, result: { file_path } }), fetch, () => true)).rejects.toThrow('path');
  expect(fetch).not.toHaveBeenCalled();
});

it('refuses oversized advertised and streamed files, truncated bytes, and changed authorization', async () => {
  const api = vi.fn(info), fetch = vi.fn();
  await expect(downloadTelegramFile({ ...file, size: MOBILE_FILE_LIMIT + 1 }, token, api, fetch, () => true)).rejects.toThrow();
  expect(api).not.toHaveBeenCalled();
  await expect(downloadTelegramFile(file, token, info, async () => new Response(new Uint8Array([1]), { headers: { 'content-length': String(MOBILE_FILE_LIMIT + 1) } }), () => true)).rejects.toThrow();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(MOBILE_FILE_LIMIT + 1)); },
    cancel() { cancelled = true; }
  });
  await expect(downloadTelegramFile(file, token, info, async () => new Response(stream), () => true)).rejects.toThrow('too large');
  expect(cancelled).toBe(true);
  await expect(downloadTelegramFile(file, token, info, async () => new Response(new Uint8Array([1, 2])), () => true)).rejects.toThrow('Incomplete');
  let allowed = true;
  await expect(downloadTelegramFile(file, token, async () => { allowed = false; return info(); }, fetch, () => allowed)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it('uploads a bounded multipart document only to the selected private thread', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ ok: true, result: { message_id: 8 } })));
  const bytes = new Uint8Array([7, 8, 9]);
  expect((await uploadTelegramDocument(token, 42, 123, '../../result.txt', bytes, fetch, () => true)).ok).toBe(true);
  const [url, options] = fetch.mock.calls[0]!;
  expect(url).toBe('https://api.telegram.org/bottest-token/sendDocument');
  expect(options.redirect).toBe('error');
  const body = options.body as FormData;
  expect(body.get('chat_id')).toBe('42');
  expect(body.get('message_thread_id')).toBe('123');
  expect(body.get('disable_notification')).toBe('true');
  const attachment = body.get('document') as File;
  expect(attachment.name).toBe('result.txt');
  expect(new Uint8Array(await attachment.arrayBuffer())).toEqual(bytes);
  expect((await uploadTelegramDocument(token, 42, 123, 'secret', bytes, fetch, () => false)).ok).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('picks the largest permitted photo, rejects invalid media and sanitizes filenames', () => {
  expect(extractTelegramFile({ photo: [{ file_id: 'small', file_size: 1 }, { file_id: 'big', file_size: MOBILE_FILE_LIMIT + 1 }] })).toEqual({ id: 'small', name: 'photo.jpg', size: 1 });
  expect(extractTelegramFile({ document: { file_id: 'https://evil/x' } })).toBeNull();
  expect(telegramFileName('..\\secret\\notes.txt')).toBe('notes.txt');
});
