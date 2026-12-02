import type { AssetRef, SessionEvent } from '../shared/session.js';
import { mobileText } from './telegram-mobile.js';

export interface TopicEvent {
  seq: number;
  origin: number;
  time: number;
  kind: 'user' | 'assistant' | 'skip';
  text?: string;
}

/** Never export hidden transport framing or automatic instructions. */
export function projectTopicEvent(event: SessionEvent, history = false): TopicEvent {
  const base = { seq: event.seq, origin: 'origin' in event ? event.origin ?? event.seq : event.seq, time: event.time };
  if (event.kind === 'user_message' && !event.automatic && event.inputDelivery !== 'offered' &&
      (history || event.via !== 'telegram')) {
    const text = event.authoredText ?? (event.source === 'app' ? '' : event.message.text);
    if (text) return { ...base, kind: 'user', text: mobileText(text) };
  }
  if (event.kind === 'assistant_message' && event.final && !event.retracted)
    return { ...base, time: event.finalObservedAt ?? event.time, kind: 'assistant', text: mobileText(event.message.text) };
  return { ...base, kind: 'skip' };
}

/** Only recorded session-owned bytes, not arbitrary paths or provisional tool results. */
export function topicImageAssets(event: SessionEvent): AssetRef[] {
  const assets = event.kind === 'native_image' && event.previewStatus === 'available' &&
    event.providerStatus === 'finished_successfully' && event.asset ? [event.asset] :
    event.kind === 'tool_call' && event.call.attributionMethod === 'request_id' ? event.call.assets ?? [] : [];
  return assets.filter(asset => ['image/png', 'image/jpeg', 'image/webp'].includes(asset.mimeType));
}
export function topicImageExtension(asset: AssetRef): string {
  return asset.mimeType === 'image/png' ? '.png' : asset.mimeType === 'image/webp' ? '.webp' : '.jpg';
}
