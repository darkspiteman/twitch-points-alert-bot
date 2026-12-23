import type { TwitchAuth, FetchFn } from './auth.ts';
import type { ScopedLogger } from '../logger.ts';

export class HelixError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export interface HelixReward {
  id: string;
  title: string;
  cost: number;
  prompt: string;
  is_enabled: boolean;
  is_paused: boolean;
  is_in_stock: boolean;
  background_color: string;
  is_user_input_required: boolean;
  max_per_stream_setting: { is_enabled: boolean; max_per_stream: number };
  max_per_user_per_stream_setting: { is_enabled: boolean; max_per_user_per_stream: number };
  global_cooldown_setting: { is_enabled: boolean; global_cooldown_seconds: number };
  should_redemptions_skip_request_queue: boolean;
  image: { url_1x: string; url_2x: string; url_4x: string } | null;
  default_image: { url_1x: string; url_2x: string; url_4x: string } | null;
}

export interface HelixRedemption {
  id: string;
  user_id: string;
  user_login: string;
  user_name: string;
  user_input: string;
  status: 'CANCELED' | 'FULFILLED' | 'UNFULFILLED';
  redeemed_at: string;
  reward: { id: string; title: string; prompt: string; cost: number };
}

export interface EventSubSubscription {
  id: string;
  status: string;
  type: string;
  version: string;
  condition: Record<string, string>;
  transport: { method: string; session_id?: string };
  created_at: string;
}

export class HelixClient {
  private auth: TwitchAuth;
  private fetchFn: FetchFn;
  private base: string;
  private log: ScopedLogger;

  constructor(auth: TwitchAuth, log: ScopedLogger, opts: { fetchFn?: FetchFn; base?: string } = {}) {
    this.auth = auth;
    this.log = log;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.base = opts.base ?? 'https://api.twitch.tv/helix';
  }

  async request<T>(method: string, path: string, query: Record<string, string | string[] | undefined> = {}, body?: unknown, attempt = 0): Promise<T> {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined) continue;
      for (const item of Array.isArray(v) ? v : [v]) url.searchParams.append(k, item);
    }
    const token = await this.auth.getAccessToken();
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Client-Id': this.auth.getClientId(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new HelixError(0, `Нет связи с Twitch API: ${(e as Error).message}`);
    }
    if (res.status === 401 && attempt === 0) {
      this.log.info(`Helix ${method} ${path}: 401, обновляю токен и повторяю`);
      await this.auth.refresh(token);
      return this.request<T>(method, path, query, body, 1);
    }
    if (res.status === 429 && attempt < 3) {
      const reset = Number(res.headers.get('ratelimit-reset')) * 1000;
      const wait = Math.min(10_000, Math.max(500, reset ? reset - Date.now() : 1000));
      this.log.warn(`Helix: превышен лимит запросов, жду ${wait} мс`);
      await new Promise((r) => setTimeout(r, wait));
      return this.request<T>(method, path, query, body, attempt + 1);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try { msg = (JSON.parse(text) as { message?: string }).message ?? text; } catch { /* not json */ }
      throw new HelixError(res.status, `Twitch API ${method} ${path}: HTTP ${res.status} ${msg}`.slice(0, 500));
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async getCustomRewards(broadcasterId: string, onlyManageable = false): Promise<HelixReward[]> {
    const r = await this.request<{ data: HelixReward[] }>('GET', '/channel_points/custom_rewards', { broadcaster_id: broadcasterId, only_manageable_rewards: String(onlyManageable) });
    return r.data;
  }

  async createCustomReward(broadcasterId: string, body: Record<string, unknown>): Promise<HelixReward> {
    const r = await this.request<{ data: HelixReward[] }>('POST', '/channel_points/custom_rewards', { broadcaster_id: broadcasterId }, body);
    return r.data[0];
  }

  async updateCustomReward(broadcasterId: string, id: string, body: Record<string, unknown>): Promise<HelixReward> {
    const r = await this.request<{ data: HelixReward[] }>('PATCH', '/channel_points/custom_rewards', { broadcaster_id: broadcasterId, id }, body);
    return r.data[0];
  }

  async getRedemptions(broadcasterId: string, rewardId: string, status: 'UNFULFILLED' | 'FULFILLED' | 'CANCELED', first = 50): Promise<HelixRedemption[]> {
    const r = await this.request<{ data: HelixRedemption[] }>('GET', '/channel_points/custom_rewards/redemptions', {
      broadcaster_id: broadcasterId, reward_id: rewardId, status, sort: 'NEWEST', first: String(first),
    });
    return r.data;
  }

  async createEventSubSubscription(type: string, version: string, condition: Record<string, string>, sessionId: string): Promise<EventSubSubscription> {
    const r = await this.request<{ data: EventSubSubscription[] }>('POST', '/eventsub/subscriptions', {}, {
      type, version, condition, transport: { method: 'websocket', session_id: sessionId },
    });
    return r.data[0];
  }

  async getEventSubSubscriptions(): Promise<EventSubSubscription[]> {
    const out: EventSubSubscription[] = [];
    let after: string | undefined;
    for (let i = 0; i < 10; i++) {
      const r = await this.request<{ data: EventSubSubscription[]; pagination?: { cursor?: string } }>('GET', '/eventsub/subscriptions', { after });
      out.push(...r.data);
      after = r.pagination?.cursor;
      if (!after) break;
    }
    return out;
  }

  async deleteEventSubSubscription(id: string): Promise<void> {
    await this.request<void>('DELETE', '/eventsub/subscriptions', { id });
  }

  // ---------------- Статистика канала ----------------

  /** Текущая трансляция канала; null — канал не в эфире. Право не нужно. */
  async getStream(userId: string): Promise<HelixStream | null> {
    const r = await this.request<{ data: HelixStream[] }>('GET', '/streams', { user_id: userId, first: '1' });
    return r.data[0] ?? null;
  }

  /** Число фолловеров: total отдаётся и без права moderator:read:followers. */
  async getFollowersTotal(broadcasterId: string): Promise<number> {
    const r = await this.request<{ total: number }>('GET', '/channels/followers', { broadcaster_id: broadcasterId, first: '1' });
    return Number(r.total) || 0;
  }

  /** Подписчики и баллы подписок (право channel:read:subscriptions). */
  async getSubscriptionsSummary(broadcasterId: string): Promise<{ total: number; points: number }> {
    const r = await this.request<{ total: number; points: number }>('GET', '/subscriptions', { broadcaster_id: broadcasterId, first: '1' });
    return { total: Number(r.total) || 0, points: Number(r.points) || 0 };
  }

  /** Информация о канале (название, игра, язык, теги). Право не нужно. */
  async getChannelInfo(broadcasterId: string): Promise<HelixChannelInfo | null> {
    const r = await this.request<{ data: Array<{ broadcaster_login?: string; broadcaster_name?: string; game_name?: string; title?: string; broadcaster_language?: string; tags?: string[] }> }>(
      'GET', '/channels', { broadcaster_id: broadcasterId },
    );
    const ch = r.data?.[0];
    if (!ch) return null;
    return {
      login: String(ch.broadcaster_login ?? ''),
      name: String(ch.broadcaster_name ?? ''),
      gameName: String(ch.game_name ?? ''),
      title: String(ch.title ?? ''),
      language: String(ch.broadcaster_language ?? ''),
      tags: Array.isArray(ch.tags) ? ch.tags.map((t) => String(t)) : [],
    };
  }

  /** Список активных подписчиков канала (право channel:read:subscriptions). */
  async getSubscriptionsList(broadcasterId: string, maxPages = 10): Promise<{ total: number; points: number; items: HelixSubscription[] }> {
    const items: HelixSubscription[] = [];
    let total = 0;
    let points = 0;
    let after: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const r = await this.request<{
        data: Array<{ user_id?: string; user_login?: string; user_name?: string; tier?: string; is_gift?: boolean; gifter_name?: string; gifter_login?: string; plan_name?: string }>;
        total?: number; points?: number; pagination?: { cursor?: string };
      }>('GET', '/subscriptions', { broadcaster_id: broadcasterId, first: '100', after });
      total = Number(r.total) || total;
      points = Number(r.points) || points;
      for (const u of r.data ?? []) {
        items.push({
          userId: String(u.user_id ?? ''),
          userLogin: String(u.user_login ?? ''),
          userName: String(u.user_name || u.user_login || ''),
          tier: String(u.tier ?? '1000'),
          isGift: Boolean(u.is_gift),
          gifterName: String(u.gifter_name || u.gifter_login || ''),
          planName: String(u.plan_name ?? ''),
        });
      }
      after = r.pagination?.cursor;
      if (!after || !(r.data?.length)) break;
    }
    return { total, points, items };
  }

  /** Список последних фолловеров канала с датами (право moderator:read:followers). */
  async getFollowersList(broadcasterId: string, maxPages = 2): Promise<{ total: number; items: HelixFollower[] }> {
    const items: HelixFollower[] = [];
    let total = 0;
    let after: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const r = await this.request<{
        data: Array<{ user_id?: string; user_login?: string; user_name?: string; followed_at?: string }>;
        total?: number; pagination?: { cursor?: string };
      }>('GET', '/channels/followers', { broadcaster_id: broadcasterId, first: '100', after });
      total = Number(r.total) || total;
      for (const u of r.data ?? []) {
        items.push({
          userId: String(u.user_id ?? ''),
          userLogin: String(u.user_login ?? ''),
          userName: String(u.user_name || u.user_login || ''),
          followedAt: String(u.followed_at ?? ''),
        });
      }
      after = r.pagination?.cursor;
      if (!after || !(r.data?.length)) break;
    }
    return { total, items };
  }

  /** Кто сейчас в чате (право moderator:read:chatters). Не больше maxPages × 1000 имён. */
  /** Метка в записи трансляции (нужен channel:manage:broadcast; только в эфире). */
  async createStreamMarker(userId: string, description: string): Promise<{ id: string; position_seconds: number }> {
    const r = await this.request<{ data: Array<{ id: string; position_seconds: number }> }>('POST', '/streams/markers', undefined, { user_id: userId, description: description.slice(0, 140) });
    return r.data[0];
  }

  /** Шаутаут (нужен moderator:manage:shoutouts). Без повторов при 429: это не перегрузка, а пауза Twitch между шаутаутами. */
  async sendShoutout(fromId: string, toId: string): Promise<void> {
    await this.request<void>('POST', '/chat/shoutouts', { from_broadcaster_id: fromId, to_broadcaster_id: toId, moderator_id: fromId }, undefined, 3);
  }

  /** Сообщение в чат канала (право user:write:chat; senderId — стример или подключённый аккаунт бота). */
  async sendChatMessage(broadcasterId: string, message: string, senderId = broadcasterId): Promise<{ message_id: string; is_sent: boolean; drop_reason: { code: string; message: string } | null }> {
    const r = await this.request<{ data: Array<{ message_id: string; is_sent: boolean; drop_reason: { code: string; message: string } | null }> }>('POST', '/chat/messages', undefined,
      { broadcaster_id: broadcasterId, sender_id: senderId, message: message.slice(0, 500) });
    return r.data[0];
  }

  /** Цветное объявление в чате Twitch (/announce; право moderator:manage:announcements). */
  async sendAnnouncement(broadcasterId: string, moderatorId: string, message: string, color: 'primary' | 'blue' | 'green' | 'orange' | 'purple' = 'primary'): Promise<void> {
    await this.request<void>('POST', '/chat/announcements', { broadcaster_id: broadcasterId, moderator_id: moderatorId },
      { message: message.slice(0, 500), color });
  }

  /** Удалить одно сообщение из чата Twitch (право moderator:manage:chat_messages). */
  async deleteChatMessage(broadcasterId: string, moderatorId: string, messageId: string): Promise<void> {
    await this.request<void>('DELETE', '/moderation/chat', { broadcaster_id: broadcasterId, moderator_id: moderatorId, message_id: messageId });
  }

  /** Выдать тайм-аут (durationSec > 0) или бан в чате Twitch (право moderator:manage:banned_users). */
  async banOrTimeoutUser(broadcasterId: string, moderatorId: string, userId: string, durationSec: number, reason: string): Promise<void> {
    const data: Record<string, unknown> = { user_id: userId, reason: reason.slice(0, 500) };
    if (durationSec > 0) data.duration = Math.min(1_209_600, Math.max(1, Math.round(durationSec)));
    await this.request<void>('POST', '/moderation/bans', { broadcaster_id: broadcasterId, moderator_id: moderatorId }, { data });
  }

  /** Разбанить или снять тайм-аут со зрителя в чате Twitch (право moderator:manage:banned_users). */
  async unbanUser(broadcasterId: string, moderatorId: string, userId: string): Promise<void> {
    await this.request<void>('DELETE', '/moderation/bans', { broadcaster_id: broadcasterId, moderator_id: moderatorId, user_id: userId });
  }

  async getChatters(broadcasterId: string, moderatorId: string, maxPages = 3): Promise<{ total: number; users: Array<{ login: string; name: string }> }> {
    const users: Array<{ login: string; name: string }> = [];
    let total = 0;
    let after: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const r = await this.request<{ data: Array<{ user_login: string; user_name: string }>; total: number; pagination?: { cursor?: string } }>(
        'GET', '/chat/chatters', { broadcaster_id: broadcasterId, moderator_id: moderatorId, first: '1000', after });
      total = Number(r.total) || 0;
      for (const u of r.data) users.push({ login: u.user_login, name: u.user_name || u.user_login });
      after = r.pagination?.cursor;
      if (!after) break;
    }
    return { total, users };
  }

  private parseEmotes(data: Array<{ id?: string; name?: string }> | undefined): HelixEmote[] {
    const out: HelixEmote[] = [];
    for (const e of data ?? []) {
      const id = String(e?.id ?? '').trim();
      const name = String(e?.name ?? '').trim();
      if (!name || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) continue;
      out.push({ id, name, url: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/default/dark/2.0` });
    }
    return out;
  }

  /** Смайлы канала Twitch. Право не требуется. */
  async getChannelEmotes(broadcasterId: string): Promise<HelixEmote[]> {
    const r = await this.request<{ data?: Array<{ id?: string; name?: string }> }>(
      'GET', '/chat/emotes', { broadcaster_id: broadcasterId },
    );
    return this.parseEmotes(r.data);
  }

  /** Глобальные смайлы Twitch. Право не требуется. */
  async getGlobalEmotes(): Promise<HelixEmote[]> {
    const r = await this.request<{ data?: Array<{ id?: string; name?: string }> }>('GET', '/chat/emotes/global');
    return this.parseEmotes(r.data);
  }
}

export interface HelixStream {
  id: string;
  user_id: string;
  type: string;
  title: string;
  game_name: string;
  viewer_count: number;
  started_at: string;
}

export interface HelixChannelInfo {
  login: string;
  name: string;
  gameName: string;
  title: string;
  language: string;
  tags: string[];
}

export interface HelixSubscription {
  userId: string;
  userLogin: string;
  userName: string;
  tier: string;
  isGift: boolean;
  gifterName: string;
  planName: string;
}

export interface HelixFollower {
  userId: string;
  userLogin: string;
  userName: string;
  followedAt: string;
}

export interface HelixEmote {
  id: string;
  name: string;
  url: string;
}
