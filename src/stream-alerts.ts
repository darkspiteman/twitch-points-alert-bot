import crypto from 'node:crypto';
import type { Db } from './db.ts';
import type { MediaLibrary } from './media.ts';
import type { PlaybackQueue, PlayItem, MediaRef } from './queue.ts';
import type { ScopedLogger } from './logger.ts';
import type { AnnounceColor } from './chat-bot.ts';
import { ttsPrepare } from './tts.ts';
import { tr, type Lang } from './i18n.ts';

/**
 * 3.0.0: Свои оповещения о событиях Twitch.
 * События: фолловер, подписка, продление подписки, подарочные подписки, рейд, битсы.
 * Показываются через ту же очередь PlaybackQueue и тот же overlay.html (без новых источников OBS/Streamlabs)
 * и при желании отправляют поздравление в чат Twitch от лица бота.
 */

export const STREAM_ALERT_KINDS = ['follow', 'sub', 'resub', 'gift', 'raid', 'cheer'] as const;
export type StreamAlertKind = typeof STREAM_ALERT_KINDS[number];
export type StreamAlertStyle = 'neon' | 'clean';
export type StreamAlertSoundMode = 'jingle' | 'media' | 'none';

export const STREAM_ALERT_COLORS: Record<StreamAlertKind, string> = {
  follow: '#FF3DD0',
  sub: '#FFC83D',
  resub: '#FFC83D',
  gift: '#B791FF',
  raid: '#2EE6D6',
  cheer: '#5CC8FF',
};

const ANNOUNCE_COLORS: ReadonlySet<string> = new Set(['primary', 'purple', 'blue', 'green', 'orange']);

export interface StreamAlertRule {
  enabled: boolean;
  visualMediaId: string;
  audioMediaId: string;
  soundMode: StreamAlertSoundMode;
  /** Громкость события 0..100 (умножается на общую громкость событий и общую громкость бота). */
  volume: number;
  /** Длительность показа на экране в секундах (0 — автоматически по медиа). */
  durationSec: number;
  screenTemplate: string;
  chatEnabled: boolean;
  chatTemplate: string;
  chatAnnounce: boolean;
  announceColor: Exclude<AnnounceColor, 'off'>;
  /** Озвучивать текст сообщения зрителя (для продления подписки и битсов). */
  ttsEnabled: boolean;
  /** Минимальный порог (зрители для рейда, битсы для cheer). */
  minAmount: number;
}

export interface StreamAlertsConfig {
  enabled: boolean;
  style: StreamAlertStyle;
  onlyLive: boolean;
  antiRefollow: boolean;
  volume: number;
  events: Record<StreamAlertKind, StreamAlertRule>;
}

/** Данные карточки события, которые уходят в overlay.html внутри PlayItem. */
export interface StreamAlertMeta {
  kind: StreamAlertKind;
  style: StreamAlertStyle;
  tag: string;
  user: string;
  body: string;
  message?: string;
  color: string;
  jingle: StreamAlertKind | null;
}

export interface StreamAlertsDeps {
  db: Db;
  media: MediaLibrary;
  queue: PlaybackQueue;
  log: ScopedLogger;
  journal: (level: 'info' | 'warn' | 'error', type: string, message: string) => void;
  sendChat: (text: string, opts: { announce?: boolean; announceColor?: Exclude<AnnounceColor, 'off'> }) => Promise<void>;
  isLive: () => boolean;
  lang: () => Lang;
}

export type StreamAlertResult =
  | { ok: true; queued: boolean; chatSent?: boolean; kind: StreamAlertKind; id?: string }
  | { ok: false; skipped?: boolean; reason: string; kind?: StreamAlertKind };

export const EVENT_TYPE_TO_KIND: Record<string, StreamAlertKind> = {
  'channel.follow': 'follow',
  'channel.subscribe': 'sub',
  'channel.subscription.message': 'resub',
  'channel.subscription.gift': 'gift',
  'channel.raid': 'raid',
  'channel.cheer': 'cheer',
};

export const KIND_TO_EVENT_TYPE: Record<StreamAlertKind, string> = {
  follow: 'channel.follow',
  sub: 'channel.subscribe',
  resub: 'channel.subscription.message',
  gift: 'channel.subscription.gift',
  raid: 'channel.raid',
  cheer: 'channel.cheer',
};

export function isStreamAlertEventType(type: string | undefined): boolean {
  return Boolean(type && type in EVENT_TYPE_TO_KIND);
}

export function defaultStreamAlertsConfig(): StreamAlertsConfig {
  return {
    enabled: true,
    style: 'neon',
    onlyLive: false,
    antiRefollow: true,
    volume: 85,
    events: {
      follow: {
        enabled: true, visualMediaId: '', audioMediaId: '', soundMode: 'jingle', volume: 100, durationSec: 5,
        screenTemplate: '{user} теперь с нами!',
        chatEnabled: true, chatTemplate: '💜 {user}, добро пожаловать на канал!', chatAnnounce: false, announceColor: 'purple',
        ttsEnabled: false, minAmount: 1,
      },
      sub: {
        enabled: true, visualMediaId: '', audioMediaId: '', soundMode: 'jingle', volume: 100, durationSec: 6,
        screenTemplate: '{user} оформил(а) подписку ({tier})!',
        chatEnabled: true, chatTemplate: '👑 {user} оформил(а) подписку ({tier})! Спасибо за поддержку!', chatAnnounce: true, announceColor: 'purple',
        ttsEnabled: false, minAmount: 1,
      },
      resub: {
        enabled: true, visualMediaId: '', audioMediaId: '', soundMode: 'jingle', volume: 100, durationSec: 7,
        screenTemplate: '{user} с нами уже {months} мес.!',
        chatEnabled: true, chatTemplate: '👑 {user} продлил(а) подписку — уже {months} мес. с нами!', chatAnnounce: true, announceColor: 'purple',
        ttsEnabled: true, minAmount: 1,
      },
      gift: {
        enabled: true, visualMediaId: '', audioMediaId: '', soundMode: 'jingle', volume: 100, durationSec: 7,
        screenTemplate: '{user} подарил(а) подписок: {count}!',
        chatEnabled: true, chatTemplate: '🎁 {user} раздаёт подписки (×{count})! Огромное спасибо!', chatAnnounce: true, announceColor: 'purple',
        ttsEnabled: false, minAmount: 1,
      },
      raid: {
        enabled: true, visualMediaId: '', audioMediaId: '', soundMode: 'jingle', volume: 100, durationSec: 7,
        screenTemplate: '{user} привёл(а) рейд из {viewers} зр.!',
        chatEnabled: true, chatTemplate: '⚡ К нам ворвался рейд от {user} ({viewers} зр.)! Добро пожаловать!', chatAnnounce: true, announceColor: 'blue',
        ttsEnabled: false, minAmount: 1,
      },
      cheer: {
        enabled: true, visualMediaId: '', audioMediaId: '', soundMode: 'jingle', volume: 100, durationSec: 6,
        screenTemplate: '{user} поддержал(а) на {bits} битсов!',
        chatEnabled: true, chatTemplate: '💎 {user} поддержал(а) на {bits} битсов! Спасибо!', chatAnnounce: false, announceColor: 'blue',
        ttsEnabled: true, minAmount: 1,
      },
    },
  };
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function cleanRule(raw: unknown, base: StreamAlertRule): StreamAlertRule {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const soundMode: StreamAlertSoundMode = r.soundMode === 'jingle' || r.soundMode === 'media' || r.soundMode === 'none' ? r.soundMode : base.soundMode;
  const announceColor = typeof r.announceColor === 'string' && ANNOUNCE_COLORS.has(r.announceColor) ? r.announceColor as Exclude<AnnounceColor, 'off'> : base.announceColor;
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : base.enabled,
    visualMediaId: typeof r.visualMediaId === 'string' ? r.visualMediaId.trim().slice(0, 80) : base.visualMediaId,
    audioMediaId: typeof r.audioMediaId === 'string' ? r.audioMediaId.trim().slice(0, 80) : base.audioMediaId,
    soundMode,
    volume: clampInt(r.volume, 0, 100, base.volume),
    durationSec: clampInt(r.durationSec, 0, 30, base.durationSec),
    screenTemplate: typeof r.screenTemplate === 'string' ? r.screenTemplate.trim().slice(0, 200) || base.screenTemplate : base.screenTemplate,
    chatEnabled: typeof r.chatEnabled === 'boolean' ? r.chatEnabled : base.chatEnabled,
    chatTemplate: typeof r.chatTemplate === 'string' ? r.chatTemplate.trim().slice(0, 400) || base.chatTemplate : base.chatTemplate,
    chatAnnounce: typeof r.chatAnnounce === 'boolean' ? r.chatAnnounce : base.chatAnnounce,
    announceColor,
    ttsEnabled: typeof r.ttsEnabled === 'boolean' ? r.ttsEnabled : base.ttsEnabled,
    minAmount: clampInt(r.minAmount, 1, 1_000_000, base.minAmount),
  };
}

export function cleanStreamAlertsConfig(raw: unknown, prev: StreamAlertsConfig = defaultStreamAlertsConfig()): StreamAlertsConfig {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const evRaw = r.events && typeof r.events === 'object' && !Array.isArray(r.events) ? r.events as Record<string, unknown> : {};
  const events = {} as Record<StreamAlertKind, StreamAlertRule>;
  for (const k of STREAM_ALERT_KINDS) events[k] = cleanRule(evRaw[k], prev.events[k]);
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : prev.enabled,
    style: r.style === 'neon' || r.style === 'clean' ? r.style : prev.style,
    onlyLive: typeof r.onlyLive === 'boolean' ? r.onlyLive : prev.onlyLive,
    antiRefollow: typeof r.antiRefollow === 'boolean' ? r.antiRefollow : prev.antiRefollow,
    volume: clampInt(r.volume, 0, 100, prev.volume),
    events,
  };
}

function formatTier(raw: unknown, isPrime: boolean, lang: Lang): string {
  if (isPrime) return 'Prime';
  const s = String(raw ?? '1000');
  if (s === '2000') return tr('Уровень 2', lang);
  if (s === '3000') return tr('Уровень 3', lang);
  return tr('Уровень 1', lang);
}

function renderTemplate(tpl: string, vars: Record<string, string>): string {
  let out = tpl;
  for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, v);
  return out.replace(/\s+/g, ' ').trim();
}

function splitUserBody(tpl: string, vars: Record<string, string>): { user: string; body: string } {
  const trimmed = tpl.trim();
  if (trimmed.startsWith('{user}')) {
    const restTpl = trimmed.slice('{user}'.length).trim();
    return { user: vars.user || '', body: renderTemplate(restTpl, vars) };
  }
  return { user: '', body: renderTemplate(trimmed, vars) };
}

function eventTag(kind: StreamAlertKind, vars: Record<string, string>, lang: Lang): string {
  switch (kind) {
    case 'follow': return tr('НОВЫЙ ФОЛЛОВЕР', lang);
    case 'sub': return tr('НОВАЯ ПОДПИСКА', lang);
    case 'resub': return vars.months && Number(vars.months) > 0
      ? tr(`ПРОДЛЕНИЕ · ${vars.months} МЕС.`, lang)
      : tr('ПРОДЛЕНИЕ ПОДПИСКИ', lang);
    case 'gift': return Number(vars.count) > 1
      ? tr(`ПОДАРОЧНЫЕ ПОДПИСКИ ×${vars.count}`, lang)
      : tr('ПОДАРОЧНАЯ ПОДПИСКА', lang);
    case 'raid': return tr(`РЕЙД · ${vars.viewers} ЗР.`, lang);
    case 'cheer': return tr(`БИТСЫ · ${vars.bits}`, lang);
  }
}

function eventTitleRu(kind: StreamAlertKind): string {
  switch (kind) {
    case 'follow': return 'Новый фолловер';
    case 'sub': return 'Новая подписка';
    case 'resub': return 'Продление подписки';
    case 'gift': return 'Подарочные подписки';
    case 'raid': return 'Рейд';
    case 'cheer': return 'Битсы';
  }
}

export class StreamAlerts {
  private d: StreamAlertsDeps;
  private cfg: StreamAlertsConfig;
  private seenFollowers = new Map<string, number>();

  constructor(deps: StreamAlertsDeps) {
    this.d = deps;
    this.cfg = this.load();
  }

  private load(): StreamAlertsConfig {
    const raw = this.d.db.getMeta('stream_alerts');
    if (!raw) return defaultStreamAlertsConfig();
    try { return cleanStreamAlertsConfig(JSON.parse(raw), defaultStreamAlertsConfig()); } catch { return defaultStreamAlertsConfig(); }
  }

  private save(): void {
    this.d.db.setMeta('stream_alerts', JSON.stringify(this.cfg));
  }

  getConfig(): StreamAlertsConfig {
    return cleanStreamAlertsConfig(this.cfg, defaultStreamAlertsConfig());
  }

  updateConfig(patch: unknown): StreamAlertsConfig {
    this.cfg = cleanStreamAlertsConfig(patch, this.cfg);
    this.save();
    return this.getConfig();
  }

  onStreamOnline(): void {
    this.seenFollowers.clear();
  }

  private resolveMediaRef(id: string): MediaRef | null {
    if (!id) return null;
    const row = this.d.db.getMedia(id);
    if (!row || !this.d.media.exists(row)) return null;
    if (row.source === 'klipy' && row.remote_ref) {
      return { id: row.id, url: '', kind: row.kind, mime: row.mime, remote: row.remote_ref };
    }
    return { id: row.id, url: `/media/${row.id}`, kind: row.kind, mime: row.mime };
  }

  async handleEvent(
    type: string,
    ev: Record<string, unknown>,
    opts: { test?: boolean; sendChat?: boolean } = {},
  ): Promise<StreamAlertResult> {
    const kind = EVENT_TYPE_TO_KIND[type];
    if (!kind) return { ok: false, skipped: true, reason: 'Неизвестный тип события' };

    const settings = this.d.db.getSettings();
    const isTest = Boolean(opts.test);
    if (!isTest) {
      if (!settings.modules.streamAlerts) return { ok: false, skipped: true, reason: 'Модуль выключен', kind };
      if (!this.cfg.enabled) return { ok: false, skipped: true, reason: 'Оповещения событий выключены', kind };
      if (this.cfg.onlyLive && !this.d.isLive()) return { ok: false, skipped: true, reason: 'Стрим не в эфире', kind };
    }

    const rule = this.cfg.events[kind];
    if (!isTest && !rule.enabled) return { ok: false, skipped: true, reason: 'Событие выключено', kind };

    if (kind === 'sub' && ev.is_gift === true && !isTest) {
      return { ok: false, skipped: true, reason: 'Подарочная подписка уже показана в событии подарков', kind };
    }

    const lang = this.d.lang();
    const anon = tr('Аноним', lang);
    let user = '';
    let viewerMessage = '';
    const vars: Record<string, string> = {};

    if (kind === 'follow') {
      user = String(ev.user_name || ev.user_login || '').trim() || anon;
      const key = String(ev.user_id || ev.user_login || user).toLowerCase();
      if (!isTest && this.cfg.antiRefollow && key) {
        const now = Date.now();
        const prevAt = this.seenFollowers.get(key);
        if (prevAt && now - prevAt < 6 * 3600 * 1000) {
          this.d.log.info(`События Twitch: повторный фоллоу от ${user} пропущен (анти-перефоллоу)`);
          return { ok: false, skipped: true, reason: 'Повторный фоллоу пропущен', kind };
        }
        this.seenFollowers.set(key, now);
        if (this.seenFollowers.size > 2000) {
          const oldest = this.seenFollowers.keys().next().value;
          if (oldest) this.seenFollowers.delete(oldest);
        }
      }
      vars.user = user;
    } else if (kind === 'sub') {
      user = String(ev.user_name || ev.user_login || '').trim() || anon;
      vars.user = user;
      vars.tier = formatTier(ev.tier, Boolean(ev.is_prime), lang);
    } else if (kind === 'resub') {
      user = String(ev.user_name || ev.user_login || '').trim() || anon;
      const months = Math.max(1, Number(ev.cumulative_months) || 1);
      const streak = Number(ev.streak_months) || months;
      const msgObj = ev.message && typeof ev.message === 'object' ? ev.message as { text?: string } : null;
      viewerMessage = String(msgObj?.text ?? ev.message_text ?? '').trim().slice(0, 260);
      vars.user = user;
      vars.months = String(months);
      vars.streak = String(streak);
      vars.tier = formatTier(ev.tier, Boolean(ev.is_prime), lang);
      vars.message = viewerMessage;
    } else if (kind === 'gift') {
      user = ev.is_anonymous ? anon : (String(ev.user_name || ev.user_login || '').trim() || anon);
      const count = Math.max(1, Number(ev.total) || 1);
      const total = Math.max(count, Number(ev.cumulative_total) || count);
      vars.user = user;
      vars.count = String(count);
      vars.total = String(total);
      vars.tier = formatTier(ev.tier, false, lang);
    } else if (kind === 'raid') {
      user = String(ev.from_broadcaster_user_name || ev.from_broadcaster_user_login || ev.user_name || '').trim() || anon;
      const viewers = Math.max(0, Number(ev.viewers) || 0);
      if (!isTest && viewers < rule.minAmount) {
        return { ok: false, skipped: true, reason: 'Меньше минимального числа зрителей для рейда', kind };
      }
      vars.user = user;
      vars.viewers = String(viewers);
    } else if (kind === 'cheer') {
      user = ev.is_anonymous ? anon : (String(ev.user_name || ev.user_login || '').trim() || anon);
      const bits = Math.max(0, Number(ev.bits) || 0);
      if (!isTest && bits < rule.minAmount) {
        return { ok: false, skipped: true, reason: 'Меньше минимального числа битсов', kind };
      }
      viewerMessage = String(ev.message ?? '').trim().slice(0, 260);
      vars.user = user;
      vars.bits = String(bits);
      vars.message = viewerMessage;
    }

    const visual = settings.audioOnly ? null : this.resolveMediaRef(rule.visualMediaId);
    const mediaAudio = rule.soundMode === 'media' ? this.resolveMediaRef(rule.audioMediaId) : null;
    const audio = mediaAudio && mediaAudio.kind === 'audio' ? mediaAudio : null;
    const useJingle = rule.soundMode === 'jingle' || (rule.soundMode === 'media' && !audio && rule.audioMediaId === '');

    let ttsText: string | null = null;
    let ttsLang: 'ru' | 'en' | undefined;
    let ttsAlias: string | null = null;
    if ((kind === 'resub' || kind === 'cheer') && rule.ttsEnabled && viewerMessage && settings.ttsEnabled && settings.modules.tts) {
      const prep = ttsPrepare(user, viewerMessage, {
        template: settings.ttsTemplate,
        templateEn: settings.ttsTemplateEn,
        viewerVoice: settings.ttsViewerVoice,
        maxChars: settings.ttsMaxChars,
        filter: settings.ttsFilter,
        bannedWords: settings.ttsBannedWords,
      });
      if (prep?.text) {
        ttsText = prep.text;
        ttsLang = prep.lang;
        ttsAlias = prep.alias ?? null;
      }
    }

    const { user: splitUser, body } = splitUserBody(rule.screenTemplate, vars);
    const meta: StreamAlertMeta = {
      kind,
      style: this.cfg.style,
      tag: eventTag(kind, vars, lang),
      user: splitUser,
      body,
      message: viewerMessage || undefined,
      color: STREAM_ALERT_COLORS[kind],
      jingle: useJingle ? kind : null,
    };

    const effectiveVol = Math.max(0, Math.min(1, (this.cfg.volume / 100) * (rule.volume / 100)));
    const durationMs = rule.durationSec > 0 ? rule.durationSec * 1000 : (visual || audio ? 0 : 5000);
    const itemId = `ev-${kind}-${crypto.randomUUID()}`;
    const item: PlayItem = {
      id: itemId,
      redemptionId: null,
      rewardId: `event:${kind}`,
      rewardTitle: eventTitleRu(kind),
      userName: user,
      userInput: viewerMessage,
      visual,
      audio,
      volume: effectiveVol,
      durationMs,
      delayMs: 0,
      caption: null,
      ttsText,
      ttsLang,
      ttsAlias,
      alertMeta: meta,
      source: isTest ? 'test' : 'eventsub',
      createdAt: Date.now(),
    };

    const enq = this.d.queue.enqueue(item);
    if (!enq.ok) {
      this.d.journal('warn', 'stream_alerts', `Событие «${eventTitleRu(kind)}» от ${user} не показано: ${enq.reason}`);
      return { ok: false, reason: enq.reason, kind };
    }

    this.d.journal(
      'info',
      'stream_alerts',
      isTest
        ? `Проверка события «${eventTitleRu(kind)}» (${user})`
        : `Событие Twitch: ${eventTitleRu(kind)} — ${user}`,
    );

    let chatSent = false;
    const shouldChat = rule.chatEnabled && (!isTest || opts.sendChat === true);
    if (shouldChat) {
      const chatText = renderTemplate(rule.chatTemplate, vars);
      if (chatText) {
        try {
          await this.d.sendChat(chatText, { announce: rule.chatAnnounce, announceColor: rule.announceColor });
          chatSent = true;
        } catch (e) {
          this.d.log.warn(`События Twitch: не удалось отправить сообщение в чат (${kind})`, e);
        }
      }
    }

    return { ok: true, queued: true, chatSent, kind, id: itemId };
  }

  async test(kind: StreamAlertKind, opts: { sendChat?: boolean } = {}): Promise<StreamAlertResult> {
    const samples: Record<StreamAlertKind, { type: string; ev: Record<string, unknown> }> = {
      follow: { type: 'channel.follow', ev: { user_id: 'test-1', user_login: 'sample_cat', user_name: 'SampleCat' } },
      sub: { type: 'channel.subscribe', ev: { user_name: 'MistyWolf', tier: '1000', is_gift: false } },
      resub: {
        type: 'channel.subscription.message',
        ev: { user_name: 'StarGamer', tier: '1000', cumulative_months: 6, streak_months: 6, message: { text: 'Отличный стрим, так держать!' } },
      },
      gift: { type: 'channel.subscription.gift', ev: { user_name: 'NeonFox', total: 5, cumulative_total: 12, tier: '1000', is_anonymous: false } },
      raid: { type: 'channel.raid', ev: { from_broadcaster_user_name: 'RetroStreamer', viewers: 24 } },
      cheer: { type: 'channel.cheer', ev: { user_name: 'PixelKnight', bits: 500, message: 'Отличный стрим!', is_anonymous: false } },
    };
    const s = samples[kind];
    if (!s) return { ok: false, reason: 'Неизвестный тип события' };
    return this.handleEvent(s.type, s.ev, { test: true, sendChat: Boolean(opts.sendChat) });
  }
}
