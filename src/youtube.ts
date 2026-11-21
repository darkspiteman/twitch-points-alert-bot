import { EventEmitter } from 'node:events';
import type { FetchFn } from './twitch/auth.ts';
import { registerSecret, type ScopedLogger } from './logger.ts';
import type { ChatMessage } from './chat.ts';

/**
 * Чат YouTube (2.1.0) — только через официальный YouTube Data API v3 (правила YouTube запрещают
 * читать сайт автоматическими средствами). Стример создаёт свой проект в Google Cloud: клиент OAuth
 * «TVs and Limited Input devices» — вход по коду на google.com/device, как вход в Twitch.
 *
 * Квота по умолчанию — 10 000 единиц в сутки (сброс в полночь по тихоокеанскому времени):
 * поиск эфира — 1, чтение чата — 5, отправка сообщения — 20 единиц.
 */

export const YT_SCOPE = 'https://www.googleapis.com/auth/youtube';
export const YT_DAILY_QUOTA = 10_000;
const COST = { search: 1, poll: 5, send: 20, channel: 1 };

export interface YtTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  clientId: string;
  channelId: string;
  channelTitle: string;
}

export type YtAuthState =
  | { status: 'not_configured'; message: string }
  | { status: 'logged_out'; message: string }
  | { status: 'pending'; message: string; userCode: string; verificationUrl: string; expiresAt: number }
  | { status: 'ok'; message: string; channel: string }
  | { status: 'error'; message: string };

export class YtError extends Error {
  readonly status: number;
  readonly reason: string;
  constructor(status: number, reason: string, message: string) { super(message); this.status = status; this.reason = reason; }
}

export interface YtAuthOptions {
  log: ScopedLogger;
  getClient: () => { id: string; secret: string };
  loadTokens: () => Promise<string | null>;
  saveTokens: (json: string | null) => Promise<void>;
  /** Расход квоты (вход тоже тратит 1 единицу — запрос названия канала). */
  spend: (units: number) => void;
  fetchFn?: FetchFn;
  oauthBase?: string;
  apiBase?: string;
  now?: () => number;
}

async function googleError(res: Response): Promise<YtError> {
  const text = await res.text().catch(() => '');
  let reason = '';
  let msg = text.slice(0, 300);
  try {
    const j = JSON.parse(text) as { error?: string | { message?: string; errors?: Array<{ reason?: string }> }; error_description?: string };
    if (typeof j.error === 'string') { reason = j.error; msg = j.error_description || j.error; }
    else if (j.error) { reason = j.error.errors?.[0]?.reason ?? ''; msg = j.error.message ?? msg; }
  } catch { /* не JSON */ }
  return new YtError(res.status, reason, msg.replace(/<[^>]+>/g, ''));
}

/** Вход в Google (Device Flow), обновление токена, выход. */
export class YouTubeAuth extends EventEmitter {
  private o: YtAuthOptions;
  private fetchFn: FetchFn;
  private oauth: string;
  private api: string;
  private now: () => number;
  private tokens: YtTokens | null = null;
  private refreshing: Promise<string> | null = null;
  private pollAbort: AbortController | null = null;
  private _state: YtAuthState = { status: 'not_configured', message: 'Чат YouTube не настроен' };

  constructor(o: YtAuthOptions) {
    super();
    this.o = o;
    this.fetchFn = o.fetchFn ?? fetch;
    this.oauth = o.oauthBase ?? 'https://oauth2.googleapis.com';
    this.api = o.apiBase ?? 'https://www.googleapis.com/youtube/v3';
    this.now = o.now ?? Date.now;
  }

  get state(): YtAuthState { return this._state; }
  get channelId(): string { return this.tokens?.channelId ?? ''; }

  private setState(s: YtAuthState): void { this._state = s; this.emit('state', s); }
  private configured(): boolean { const c = this.o.getClient(); return !!(c.id && c.secret); }

  async init(): Promise<void> {
    if (!this.configured()) { this.setState({ status: 'not_configured', message: 'Чат YouTube не настроен' }); return; }
    let raw: string | null = null;
    try { raw = await this.o.loadTokens(); } catch (e) {
      this.o.log.warn('Не удалось расшифровать вход в YouTube', e);
      this.setState({ status: 'logged_out', message: 'Сохранённый вход в YouTube не читается — войдите снова' });
      return;
    }
    if (!raw) { this.setState({ status: 'logged_out', message: 'Не выполнен вход в YouTube' }); return; }
    try {
      const t = JSON.parse(raw) as YtTokens;
      if (t.clientId !== this.o.getClient().id) { this.setState({ status: 'logged_out', message: 'Client ID Google изменён — войдите в YouTube снова' }); return; }
      this.tokens = t;
      registerSecret(t.accessToken); registerSecret(t.refreshToken);
      this.setState({ status: 'ok', message: `Подключено: ${t.channelTitle}`, channel: t.channelTitle });
    } catch {
      this.setState({ status: 'logged_out', message: 'Не выполнен вход в YouTube' });
    }
  }

  /** Настройки клиента изменились: прежний вход недействителен. */
  async clientChanged(): Promise<void> {
    this.cancelLogin();
    if (this.tokens && this.tokens.clientId === this.o.getClient().id) return;
    this.tokens = null;
    await this.o.saveTokens(null).catch(() => {});
    await this.init();
  }

  async startLogin(): Promise<{ userCode: string; verificationUrl: string; expiresAt: number }> {
    const c = this.o.getClient();
    if (!c.id || !c.secret) throw new Error('Сначала укажите Client ID и Client secret Google');
    this.cancelLogin();
    let res: Response;
    try {
      res = await this.fetchFn(`${this.oauth}/device/code`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: c.id, scope: YT_SCOPE }), signal: AbortSignal.timeout(15_000),
      });
    } catch (e) { throw new Error(`Нет связи с Google: ${(e as Error).message}`); }
    if (!res.ok) {
      const e = await googleError(res);
      if (e.reason === 'invalid_client' || e.reason === 'unauthorized_client') throw new Error('Google не принял Client ID. Проверьте, что тип клиента — «TVs and Limited Input devices» (Телевизоры и устройства с ограниченным вводом).');
      throw new Error(`Google отклонил запрос входа (HTTP ${res.status}): ${e.message}`);
    }
    const d = (await res.json()) as { device_code: string; user_code: string; verification_url?: string; verification_uri?: string; expires_in: number; interval?: number };
    const expiresAt = this.now() + d.expires_in * 1000;
    const verificationUrl = d.verification_url || d.verification_uri || 'https://www.google.com/device';
    this.setState({ status: 'pending', message: 'Ожидаю подтверждения входа в Google', userCode: d.user_code, verificationUrl, expiresAt });
    this.pollAbort = new AbortController();
    void this.pollDevice(c, d.device_code, Math.max(1, d.interval || 5), expiresAt, this.pollAbort.signal);
    return { userCode: d.user_code, verificationUrl, expiresAt };
  }

  cancelLogin(): void {
    if (!this.pollAbort) return;
    this.pollAbort.abort();
    this.pollAbort = null;
    if (this._state.status === 'pending') this.setState(this.tokens ? { status: 'ok', message: `Подключено: ${this.tokens.channelTitle}`, channel: this.tokens.channelTitle } : { status: 'logged_out', message: 'Не выполнен вход в YouTube' });
  }

  private async pollDevice(c: { id: string; secret: string }, deviceCode: string, intervalSec: number, expiresAt: number, signal: AbortSignal): Promise<void> {
    let interval = intervalSec;
    while (!signal.aborted) {
      await new Promise((r) => setTimeout(r, interval * 1000));
      if (signal.aborted) return;
      if (this.now() > expiresAt) { this.setState({ status: 'logged_out', message: 'Код входа в YouTube истёк — нажмите «Войти» ещё раз' }); return; }
      try {
        const res = await this.fetchFn(`${this.oauth}/token`, {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
          signal: AbortSignal.timeout(15_000),
        });
        if (signal.aborted) return;
        if (res.ok) {
          const j = (await res.json()) as { access_token: string; refresh_token?: string; expires_in: number };
          registerSecret(j.access_token); if (j.refresh_token) registerSecret(j.refresh_token);
          const ch = await this.fetchChannel(j.access_token);
          this.tokens = { accessToken: j.access_token, refreshToken: j.refresh_token ?? '', expiresAt: this.now() + j.expires_in * 1000, clientId: c.id, channelId: ch.id, channelTitle: ch.title };
          await this.o.saveTokens(JSON.stringify(this.tokens));
          this.pollAbort = null;
          this.setState({ status: 'ok', message: `Подключено: ${ch.title}`, channel: ch.title });
          this.emit('logged_in');
          return;
        }
        const e = await googleError(res);
        if (e.reason === 'authorization_pending') continue;
        if (e.reason === 'slow_down') { interval += 5; continue; }
        this.pollAbort = null;
        if (e.reason === 'access_denied') { this.setState({ status: 'logged_out', message: 'Вход в YouTube отклонён' }); return; }
        if (e.reason === 'expired_token') { this.setState({ status: 'logged_out', message: 'Код входа в YouTube истёк — нажмите «Войти» ещё раз' }); return; }
        if (e.reason === 'invalid_client') { this.setState({ status: 'error', message: 'Google не принял Client secret — скопируйте его ещё раз' }); return; }
        this.setState({ status: 'error', message: `Ошибка входа в YouTube: ${e.message}` });
        return;
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof YtError) {
          this.pollAbort = null;
          this.setState({ status: 'error', message: e.reason === 'youtubeSignupRequired' || e.status === 404 ? 'У этого аккаунта Google нет канала YouTube' : `Ошибка входа в YouTube: ${e.message}` });
          return;
        }
        this.o.log.warn('YouTube: опрос входа не удался, повторю', e);
      }
    }
  }

  private async fetchChannel(token: string): Promise<{ id: string; title: string }> {
    const res = await this.fetchFn(`${this.api}/channels?part=snippet&mine=true`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    this.o.spend(COST.channel);
    if (!res.ok) throw await googleError(res);
    const j = (await res.json()) as { items?: Array<{ id: string; snippet?: { title?: string } }> };
    const it = j.items?.[0];
    if (!it) throw new YtError(404, 'youtubeSignupRequired', 'no channel');
    return { id: it.id, title: String(it.snippet?.title ?? '') };
  }

  /** Действующий токен доступа (обновляется за минуту до истечения). */
  async getAccessToken(force = false): Promise<string> {
    if (!this.tokens) throw new YtError(401, 'not_logged_in', 'Не выполнен вход в YouTube');
    if (!force && this.tokens.expiresAt - this.now() > 60_000) return this.tokens.accessToken;
    if (!this.refreshing) this.refreshing = this.refresh().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    const t = this.tokens!;
    const c = this.o.getClient();
    let res: Response;
    try {
      res = await this.fetchFn(`${this.oauth}/token`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, refresh_token: t.refreshToken, grant_type: 'refresh_token' }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) { throw new YtError(0, 'network', `Нет связи с Google: ${(e as Error).message}`); }
    if (!res.ok) {
      const e = await googleError(res);
      if (e.reason === 'invalid_grant' || e.reason === 'invalid_client' || e.reason === 'unauthorized_client') {
        this.tokens = null;
        await this.o.saveTokens(null).catch(() => {});
        // В режиме «Testing» Google отзывает вход через 7 дней.
        this.setState({ status: 'logged_out', message: 'Вход в YouTube истёк — войдите снова. Чтобы он не истекал каждые 7 дней, в Google Cloud на странице «OAuth consent screen» нажмите «Publish app».' });
        this.emit('logged_out');
      }
      throw e;
    }
    const j = (await res.json()) as { access_token: string; expires_in: number; refresh_token?: string };
    registerSecret(j.access_token);
    this.tokens = { ...t, accessToken: j.access_token, expiresAt: this.now() + j.expires_in * 1000, refreshToken: j.refresh_token || t.refreshToken };
    await this.o.saveTokens(JSON.stringify(this.tokens)).catch((e) => this.o.log.warn('Не удалось сохранить вход в YouTube', e));
    return j.access_token;
  }

  async logout(): Promise<void> {
    this.cancelLogin();
    const t = this.tokens;
    this.tokens = null;
    await this.o.saveTokens(null).catch(() => {});
    if (t) {
      // Отзыв доступа у Google (best effort).
      await this.fetchFn(`${this.oauth}/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t.refreshToken || t.accessToken }), signal: AbortSignal.timeout(10_000) }).catch(() => {});
    }
    this.setState(this.configured() ? { status: 'logged_out', message: 'Выполнен выход из YouTube' } : { status: 'not_configured', message: 'Чат YouTube не настроен' });
    this.emit('logged_out');
  }

  /** Запрос к YouTube Data API с токеном (один повтор после обновления токена при 401). */
  async request<T>(method: string, path: string, query: Record<string, string>, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.getAccessToken(attempt > 0);
      const url = new URL(this.api + path);
      for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000),
        });
      } catch (e) { throw new YtError(0, 'network', `Нет связи с YouTube: ${(e as Error).message}`); }
      if (res.status === 401 && attempt === 0) continue;
      if (!res.ok) throw await googleError(res);
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    }
  }
}

// ---------------------------------------------------------------------------------------------

export type YtChatPhase = 'off' | 'idle' | 'searching' | 'live' | 'quota' | 'error';
export interface YtChatState { phase: YtChatPhase; message: string; title: string; unitsToday: number; quota: number }

interface YtMessageItem {
  id: string;
  snippet?: {
    type?: string;
    authorChannelId?: string;
    publishedAt?: string;
    displayMessage?: string;
    textMessageDetails?: { messageText?: string };
    superChatDetails?: { amountDisplayString?: string; userComment?: string };
    superStickerDetails?: { amountDisplayString?: string; superStickerMetadata?: { altText?: string } };
    messageDeletedDetails?: { deletedMessageId?: string };
    userBannedDetails?: { bannedUserDetails?: { channelId?: string } };
  };
  authorDetails?: { channelId?: string; displayName?: string; isChatOwner?: boolean; isChatModerator?: boolean; isChatSponsor?: boolean };
}

/** Сообщение YouTube → общее сообщение чата (null — служебное событие, удаление или бан). */
export function parseYtMessage(it: YtMessageItem, history: boolean): ChatMessage | null {
  const sn = it.snippet ?? {};
  const a = it.authorDetails ?? {};
  const type = sn.type ?? '';
  let text = '';
  let kind: ChatMessage['kind'] = 'msg';
  let amount: string | undefined;
  if (type === 'textMessageEvent') text = sn.textMessageDetails?.messageText ?? sn.displayMessage ?? '';
  else if (type === 'superChatEvent') { kind = 'paid'; amount = sn.superChatDetails?.amountDisplayString; text = sn.superChatDetails?.userComment ?? ''; }
  else if (type === 'superStickerEvent') { kind = 'paid'; amount = sn.superStickerDetails?.amountDisplayString; text = sn.superStickerDetails?.superStickerMetadata?.altText ?? ''; }
  else if (['newSponsorEvent', 'memberMilestoneChatEvent', 'membershipGiftingEvent', 'giftMembershipReceivedEvent'].includes(type)) { kind = 'event'; text = sn.displayMessage ?? ''; }
  else return null;
  const badges: string[] = [];
  if (a.isChatOwner) badges.push('broadcaster');
  if (a.isChatModerator) badges.push('moderator');
  if (a.isChatSponsor) badges.push('member');
  const ts = Date.parse(sn.publishedAt ?? '') || Date.now();
  return {
    id: it.id, platform: 'youtube', userId: String(a.channelId ?? sn.authorChannelId ?? ''), user: String(a.displayName ?? ''), color: '',
    badges, parts: text ? [{ t: text }] : [], text, ts, kind, ...(amount ? { amount } : {}), ...(history ? { history: true } : {}),
  };
}

export interface YtChatOptions {
  auth: YouTubeAuth;
  log: ScopedLogger;
  /** Чат YouTube включён в настройках. */
  enabled: () => boolean;
  /** Кому-то нужен чат (открыт док, экран или страница чата в панели) — иначе квоту не тратим. */
  wanted: () => boolean;
  onMessage: (m: ChatMessage) => void;
  onDelete: (id: string) => void;
  onBan: (channelId: string) => void;
  /** Расход квоты за сегодня (хранится в базе, чтобы перезапуск бота его не обнулял). */
  units: { load: () => number; add: (n: number) => number };
  searchMs?: number;
  minPollMs?: number;
  now?: () => number;
}

/** Опрос чата YouTube: ищет текущий эфир стримера, читает и отправляет сообщения. */
export class YouTubeChat extends EventEmitter {
  private o: YtChatOptions;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private liveChatId = '';
  private pageToken = '';
  private first = true;
  private _state: YtChatState;

  constructor(o: YtChatOptions) {
    super();
    this.o = o;
    this._state = { phase: 'off', message: '', title: '', unitsToday: o.units.load(), quota: YT_DAILY_QUOTA };
  }

  get state(): YtChatState { return { ...this._state, unitsToday: this.o.units.load() }; }
  get connected(): boolean { return !!this.liveChatId; }

  private set(phase: YtChatPhase, message: string, title = this._state.title): void {
    if (phase === this._state.phase && message === this._state.message && title === this._state.title) return;
    this._state = { ...this._state, phase, message, title };
    this.emit('state', this.state);
  }

  /** Проверить условия и (пере)запустить опрос сразу. */
  kick(): void {
    if (this.stopped) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.running) void this.tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Эфир закончился или вход сменился: забыть текущий чат. */
  reset(): void {
    this.liveChatId = '';
    this.pageToken = '';
    this.first = true;
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.tick(); }, ms);
    this.timer.unref?.();
  }

  private spend(n: number): void { this.o.units.add(n); }

  private async tick(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    try { await this.step(); } finally { this.running = false; }
  }

  private async step(): Promise<void> {
    const searchMs = this.o.searchMs ?? 60_000;
    if (!this.o.enabled()) { this.reset(); this.set('off', ''); return; }
    if (this.o.auth.state.status !== 'ok') { this.reset(); this.set('off', 'Не выполнен вход в YouTube'); return; }
    if (!this.o.wanted()) { this.set('idle', 'Чат YouTube на паузе: не открыт ни док, ни экран чата, ни страница «Чат» в панели'); return; }
    try {
      if (!this.liveChatId) {
        const r = await this.o.auth.request<{ items?: Array<{ snippet?: { title?: string; liveChatId?: string } }> }>('GET', '/liveBroadcasts',
          { part: 'snippet', broadcastStatus: 'active', broadcastType: 'all', maxResults: '5' });
        this.spend(COST.search);
        const b = (r.items ?? []).find((x) => x.snippet?.liveChatId);
        if (!b) { this.set('searching', 'Эфир на YouTube не найден — проверяю раз в минуту', ''); this.schedule(searchMs); return; }
        this.liveChatId = String(b.snippet!.liveChatId);
        this.pageToken = '';
        this.first = true;
        this.set('live', 'Чат YouTube подключён', String(b.snippet?.title ?? ''));
      }
      const q: Record<string, string> = { liveChatId: this.liveChatId, part: 'snippet,authorDetails', maxResults: '200' };
      if (this.pageToken) q.pageToken = this.pageToken;
      const r = await this.o.auth.request<{ items?: YtMessageItem[]; nextPageToken?: string; pollingIntervalMillis?: number; offlineAt?: string }>('GET', '/liveChat/messages', q);
      this.spend(COST.poll);
      const history = this.first;
      this.first = false;
      for (const it of r.items ?? []) {
        const t = it.snippet?.type;
        if (t === 'messageDeletedEvent') { const id = it.snippet?.messageDeletedDetails?.deletedMessageId; if (id) this.o.onDelete(id); continue; }
        if (t === 'userBannedEvent') { const id = it.snippet?.userBannedDetails?.bannedUserDetails?.channelId; if (id) this.o.onBan(id); continue; }
        const m = parseYtMessage(it, history);
        if (m) this.o.onMessage(m);
      }
      if (r.nextPageToken) this.pageToken = r.nextPageToken;
      if (r.offlineAt) { this.reset(); this.set('searching', 'Эфир на YouTube закончился', ''); this.schedule(searchMs); return; }
      this.set('live', 'Чат YouTube подключён');
      this.schedule(Math.max(this.o.minPollMs ?? 10_000, Number(r.pollingIntervalMillis) || 0));
    } catch (e) {
      const err = e as YtError;
      if (err.reason === 'quotaExceeded' || (err.reason === 'rateLimitExceeded' && err.status === 403)) {
        this.set('quota', 'Дневной лимит YouTube API исчерпан — чат YouTube вернётся после 10:00–11:00 по Москве (полночь в Калифорнии)');
        this.schedule(60 * 60_000);
      } else if (['liveChatEnded', 'liveChatNotFound', 'liveChatDisabled', 'forbidden'].includes(err.reason) || err.status === 404) {
        this.reset();
        this.set('searching', err.reason === 'liveChatDisabled' ? 'Чат в эфире YouTube выключен' : 'Эфир на YouTube закончился');
        this.schedule(searchMs);
      } else if (this.o.auth.state.status !== 'ok') {
        this.reset(); this.set('off', 'Не выполнен вход в YouTube');
      } else {
        this.o.log.warn('YouTube: ошибка опроса чата', e);
        this.set('error', `Ошибка YouTube: ${err.message}`);
        this.schedule(30_000);
      }
    }
  }

  /** Отправить сообщение в текущий чат YouTube (до 200 символов). */
  async send(text: string): Promise<void> {
    if (!this.liveChatId) throw new Error('Эфир на YouTube не найден');
    if ([...text].length > 200) throw new Error('В чат YouTube — не длиннее 200 символов');
    try {
      await this.o.auth.request('POST', '/liveChat/messages', { part: 'snippet' }, {
        snippet: { liveChatId: this.liveChatId, type: 'textMessageEvent', textMessageDetails: { messageText: text } },
      });
    } finally { this.spend(COST.send); }
    // Своё сообщение придёт при следующем опросе — забираем его сразу.
    this.kick();
  }
}

/** Сутки квоты YouTube — по тихоокеанскому времени. */
export function quotaDay(now = Date.now()): string {
  return new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}
