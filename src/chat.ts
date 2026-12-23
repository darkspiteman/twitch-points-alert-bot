import { EventEmitter } from 'node:events';

/**
 * Общий чат (2.1.0): сообщения Twitch и YouTube в одной ленте — для дока стримера и (по желанию) экрана стрима.
 *
 * Сообщения хранятся ТОЛЬКО в памяти (последние 200): правила разработчиков YouTube запрещают долго хранить
 * данные пользователей, а истории чата боту не нужно.
 */

export type ChatPlatform = 'twitch' | 'youtube' | 'kick' | 'vk';
export const CHAT_PLATFORMS: readonly ChatPlatform[] = ['twitch', 'youtube', 'kick', 'vk'];

/** Часть текста: обычный текст или смайлик (адрес картинки). */
export interface ChatPart { t: string; e?: string }

export interface ChatMessage {
  id: string;
  platform: ChatPlatform;
  userId: string;
  login?: string;
  user: string;
  /** Цвет ника (#rrggbb) или ''. */
  color: string;
  /** broadcaster, moderator, vip, subscriber, member. */
  badges: string[];
  parts: ChatPart[];
  text: string;
  ts: number;
  /** msg — обычное сообщение; paid — Super Chat / Bits; event — подписка, спонсорство и т. п. */
  kind: 'msg' | 'paid' | 'event';
  /** Сумма Super Chat («RUB 100.00») или «100 bits». */
  amount?: string;
  /** Из истории чата при подключении (на экран стрима не выводится). */
  history?: boolean;
  translation?: string;
}

export const CHAT_MAX = 200;

/** Лента общего чата (в памяти). События: add(msg), remove(ids[]), clear(platform | null). */
export class ChatBuffer extends EventEmitter {
  private items: ChatMessage[] = [];
  private ids = new Set<string>();

  list(): ChatMessage[] { return this.items.slice(); }

  add(m: ChatMessage): boolean {
    const key = m.platform + ':' + m.id;
    if (this.ids.has(key)) return false;
    this.ids.add(key);
    this.items.push(m);
    while (this.items.length > CHAT_MAX) { const old = this.items.shift()!; this.ids.delete(old.platform + ':' + old.id); }
    this.emit('add', m);
    return true;
  }

  /** Удалить сообщения (модератор удалил сообщение). */
  remove(platform: ChatPlatform, ids: string[]): void {
    const set = new Set(ids);
    const gone = this.items.filter((m) => m.platform === platform && set.has(m.id)).map((m) => m.id);
    if (!gone.length) return;
    this.items = this.items.filter((m) => !(m.platform === platform && set.has(m.id)));
    for (const id of gone) this.ids.delete(platform + ':' + id);
    this.emit('remove', platform, gone);
  }

  /** Удалить все сообщения зрителя (бан, тайм-аут). */
  removeUser(platform: ChatPlatform, userId: string): void {
    this.remove(platform, this.items.filter((m) => m.platform === platform && m.userId === userId).map((m) => m.id));
  }

  /** Очистить чат площадки (null — все). */
  clear(platform: ChatPlatform | null): void {
    const keep = this.items.filter((m) => platform !== null && m.platform !== platform);
    if (keep.length === this.items.length) return;
    this.items = keep;
    this.ids = new Set(keep.map((m) => m.platform + ':' + m.id));
    this.emit('clear', platform);
  }
}

// ---------------------------------------------------------------------------------------------
// Twitch: EventSub channel.chat.* (право user:read:chat), отправка — Helix POST /chat/messages (user:write:chat).
// ---------------------------------------------------------------------------------------------

export const SCOPE_CHAT_READ = 'user:read:chat';
export const SCOPE_CHAT_WRITE = 'user:write:chat';
export const CHAT_SCOPES = [SCOPE_CHAT_READ, SCOPE_CHAT_WRITE];

/** Подписки EventSub чата: условие — канал стримера, читает сам стример. */
export const CHAT_EVENTS: Array<{ type: string; version: string; condition: (uid: string) => Record<string, string>; scope: string }> = [
  'channel.chat.message', 'channel.chat.message_delete', 'channel.chat.clear_user_messages', 'channel.chat.clear',
].map((type) => ({ type, version: '1', condition: (uid: string) => ({ broadcaster_user_id: uid, user_id: uid }), scope: SCOPE_CHAT_READ }));
export const CHAT_EVENT_TYPES = new Set(CHAT_EVENTS.map((e) => e.type));

const TWITCH_BADGES = new Set(['broadcaster', 'moderator', 'vip', 'subscriber', 'founder', 'lead_moderator']);

export function twitchEmoteUrl(id: string): string {
  return `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/default/dark/2.0`;
}

interface TwitchChatEvent {
  message_id?: string;
  chatter_user_id?: string;
  chatter_user_login?: string;
  chatter_user_name?: string;
  color?: string;
  badges?: Array<{ set_id?: string }>;
  message?: { text?: string; fragments?: Array<{ type?: string; text?: string; emote?: { id?: string } | null }> };
  cheer?: { bits?: number } | null;
  message_type?: string;
}

/** Сообщение Twitch из события channel.chat.message. */
export function parseTwitchChat(ev: TwitchChatEvent, now = Date.now()): ChatMessage | null {
  if (!ev || !ev.message_id || !ev.message) return null;
  const parts: ChatPart[] = [];
  for (const f of ev.message.fragments ?? []) {
    const t = String(f.text ?? '');
    if (f.type === 'emote' && f.emote?.id) parts.push({ t, e: twitchEmoteUrl(String(f.emote.id)) });
    else if (t) {
      const last = parts[parts.length - 1];
      if (last && !last.e) last.t += t; else parts.push({ t });
    }
  }
  const text = String(ev.message.text ?? parts.map((p) => p.t).join(''));
  if (!parts.length && text) parts.push({ t: text });
  const badges = [...new Set((ev.badges ?? []).map((b) => String(b.set_id ?? '')).filter((b) => TWITCH_BADGES.has(b))
    .map((b) => (b === 'founder' ? 'subscriber' : b === 'lead_moderator' ? 'moderator' : b)))];
  const bits = Number(ev.cheer?.bits) || 0;
  return {
    id: String(ev.message_id), platform: 'twitch', userId: String(ev.chatter_user_id ?? ''),
    ...(ev.chatter_user_login ? { login: String(ev.chatter_user_login).toLowerCase() } : {}),
    user: String(ev.chatter_user_name || ev.chatter_user_login || ''), color: /^#[0-9a-f]{6}$/i.test(String(ev.color ?? '')) ? String(ev.color) : '',
    badges, parts, text, ts: now, kind: bits ? 'paid' : 'msg', ...(bits ? { amount: `${bits} bits` } : {}),
  };
}

/** Обработка уведомления EventSub чата. */
export function applyTwitchChatEvent(buf: ChatBuffer, type: string, ev: Record<string, unknown>): void {
  if (type === 'channel.chat.message') { const m = parseTwitchChat(ev as TwitchChatEvent); if (m) buf.add(m); }
  else if (type === 'channel.chat.message_delete') { if (ev.message_id) buf.remove('twitch', [String(ev.message_id)]); }
  else if (type === 'channel.chat.clear_user_messages') { if (ev.target_user_id) buf.removeUser('twitch', String(ev.target_user_id)); }
  else if (type === 'channel.chat.clear') buf.clear('twitch');
}

/**
 * Ссылка на другую площадку. Правила Twitch для одновременной трансляции запрещают в чате Twitch
 * направлять зрителей смотреть стрим в другом месте — такие сообщения бот в Twitch не отправляет.
 */
const OTHER_PLATFORMS = /(?:^|[^a-z0-9-])(?:(?:www\.|m\.)?youtube\.com|youtu\.be|kick\.com|vkvideo\.ru|live\.vkvideo\.ru|vkplay\.live|live\.vkplay\.ru|vk\.com\/video|trovo\.live|rumble\.com|tiktok\.com|goodgame\.ru|wasd\.tv)\b/i;
export function hasOtherPlatformLink(text: string): boolean {
  return OTHER_PLATFORMS.test(text);
}

/** Сообщение для экрана стрима: без команд («!…») и известных ботов. */
export function onScreen(m: ChatMessage, mode: 'off' | 'twitch' | 'all', bots: Set<string>): boolean {
  if (mode === 'off' || m.history) return false;
  if (mode === 'twitch' && m.platform !== 'twitch') return false;
  if (m.text.trim().startsWith('!')) return false;
  if (bots.has(m.user.toLowerCase())) return false;
  return true;
}
