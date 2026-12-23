import { EventEmitter } from 'node:events';
import { hasOtherPlatformLink, type ChatMessage } from './chat.ts';
import type { Lang } from './i18n.ts';
import type { ScopedLogger } from './logger.ts';
import { KNOWN_BOTS } from './stats.ts';

/**
 * Модерация чата и автоперевода (2.30.0 → 2.32.0).
 * Содержит универсальные правила Twitch Hateful Conduct (30 регулярок, без обычного мата и без личных данных)
 * и движок автомодерации вместо Nightbot: чёрный список, ссылки (+ белый список и !permit), капс, смайлики и повторы.
 */

/** 30 проверенных регулярных выражений для запрещённых оскорблений (Twitch Hateful Conduct). */
export const SLUR_PATTERNS: readonly RegExp[] = [
  // ориентация / гендер
  /(?<![а-яёa-z])п[иеы]д[оа]р\S*/i,
  /(?<![а-яёa-z])пидр\S*/i,
  /(?<![а-яёa-z])педик\S*/i,
  /(?<![а-яёa-z])педераст\S*/i,
  /(?<![а-яёa-z])гомик\S*/i,
  /(?<![а-яёa-z])трансух\S*/i,
  // раса / национальность / религия
  /(?<![а-яёa-z])ниг+ер(ы|а|у|ов|ом|ам|ами|ах|ок|ша|ское|ский)?(?![а-яёa-z])/i,
  /(?<![а-яёa-z])ниггер\S*/i,
  /(?<![а-яёa-z])негритос\S*/i,
  /черномаз/i,
  /(?<![а-яёa-z])чурк(а|и|у|ой|е|ам|ами|ах|ок)?(?![а-яёa-z])/i,
  /(?<![а-яёa-z])чурбан(ы|а|ов|ам)?(?![а-яёa-z])/i,
  /(?<![а-яёa-z])хач(и|у|а|ей|ам|ами|ах|ом|ик|ики|иков)?(?![а-яёa-z])/i,
  /(?<![а-яёa-z])жид(ы|а|у|ов|ом|ам|ами|ах|ок|яр\S*|овск\S*|ёнок|енок)?(?![а-яёa-z])/i,
  /(?<![а-яёa-z])хох(ол|лы|ла|лу|лов|лом|лам|лами|лах|лушк\S*|лятск\S*)(?![а-яёa-z])/i,
  /(?<![а-яёa-z])кацап\S*/i,
  /(?<![а-яёa-z])москал(ь|и|я|ю|ей|ям|ями|ях|ем)(?![а-яёa-z])/i,
  /(?<![а-яёa-z])русн(я|и|ю|ей)(?![а-яёa-z])/i,
  /узкоглаз/i,
  /(?<![а-яёa-z])чучмек\S*/i,
  // English
  /\bn+[i1!|]+g{2,}(e|3)+r+s?\b/i,
  /\bn+[i1!|]+g{2,}(a|@)+[sz]?\b/i,
  /\bnigr?\b/i,
  /\bf+[a@4]+g+(s|got+s?|gy)?\b/i,
  /\bretard(s|ed)?\b/i,
  /\btrann(y|ie|ies)\b/i,
  /\bkikes?\b/i,
  /\bchinks?\b/i,
  /\bspics?\b/i,
  /\bwetbacks?\b/i,
];

/** Ссылки и домены в тексте чата (без ложных срабатываний на «слово.слово» без пробела после точки). */
const LINK_TLDS = 'com|net|org|ru|su|\\u0440\\u0444|tv|gg|io|ly|cc|xyz|info|biz|pro|app|dev|live|online|site|store|shop|club|fun|top|vip|win|link|click|page|tech|uk|de|fr|es|pl|ua|kz|ca|jp|kr|cn|br|nl|se|fi|cz|ch|au|nz|eu|edu|gov|mil|int|test|invalid|localhost';
const LINK_PATH_TLDS = 'me|co|to|be|in|it|no|at|by|us|ai';
const LINK_SHORT_HOSTS = '(?:t|vk|wa)\\.me|youtu\\.be|boosty\\.to|g\\.co';
const CHAT_LINK_SRC = `(?:[a-z][a-z\\d+.-]*:\\/\\/\\S+|(?<![\\p{L}\\d])www\\.[^\\s]+|(?<![\\p{L}\\d@._-])(?:${LINK_SHORT_HOSTS})(?=$|[\\s.,!?;:)\\]}"'»\\/])(?:\\/[^\\s]*)?|(?<![\\p{L}\\d@._-])(?:[\\p{L}\\d](?:[\\p{L}\\d-]{0,61}[\\p{L}\\d])?\\.)+(?:${LINK_TLDS})(?=$|[\\s.,!?;:)\\]}"'»\\/])(?:\\/[^\\s]*)?|(?<![\\p{L}\\d@._-])(?:[\\p{L}\\d](?:[\\p{L}\\d-]{0,61}[\\p{L}\\d])?\\.)+(?:${LINK_PATH_TLDS})\\/[^\\s]*)`;
export const CHAT_LINK_RE = new RegExp(CHAT_LINK_SRC, 'iu');
const CHAT_LINK_GLOBAL = new RegExp(CHAT_LINK_SRC, 'giu');
const EMOJI_RE = /\p{Extended_Pictographic}/gu;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export type ModerationResult =
  | { ok: true }
  | { ok: false; reason: 'slur' | 'banned_word' | 'link' };

/**
 * Проверяет текст перед отправкой в публичный чат (например, после локального перевода).
 * Возвращает причину блокировки, если найдено запрещённое оскорбление, слово из списка стримера или ссылка.
 */
export function checkModeratedText(text: string, opts: { extraWords?: string; blockLinks?: boolean } = {}): ModerationResult {
  const s = String(text ?? '');
  if (!s.trim()) return { ok: true };
  if (opts.blockLinks !== false && (CHAT_LINK_RE.test(s) || hasOtherPlatformLink(s))) {
    return { ok: false, reason: 'link' };
  }
  for (const rx of SLUR_PATTERNS) {
    if (rx.test(s)) return { ok: false, reason: 'slur' };
  }
  if (opts.extraWords) {
    const words = opts.extraWords.split(/[,\r\n]+/).map((w) => w.trim()).filter((w) => w.length >= 2);
    for (const w of words) {
      const rx = new RegExp(`(?<![\\p{L}\\d])${escapeRe(w)}(?![\\p{L}\\d])`, 'iu');
      if (rx.test(s)) return { ok: false, reason: 'banned_word' };
    }
  }
  return { ok: true };
}

/** Подставляет {channel}, {title}, {game} в шаблон сообщения о начале стрима. */
export function formatStreamAnnounce(template: string, vars: { channel: string; title: string; game: string }): string {
  const clean = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();
  const channel = clean(vars.channel);
  const title = clean(vars.title);
  const game = clean(vars.game);
  const text = (template || '{channel} начал стрим: {title}')
    .replace(/\{channel\}/gi, channel)
    .replace(/\{title\}/gi, title)
    .replace(/\{game\}/gi, game)
    .replace(/:\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return [...text].slice(0, 500).join('');
}

// ---------------------------------------------------------------------------------------------
// Автомодерация чата Twitch (2.32.0 — замена Nightbot)
// ---------------------------------------------------------------------------------------------

export type ModRule = 'slurs' | 'links' | 'caps' | 'emotes' | 'repeats';

export interface ModerationSettings {
  enabled: boolean;
  exemptVip: boolean;
  exemptSub: boolean;
  replyInChat: boolean;
  slurs: { on: boolean; timeoutSec: number; customWords: string };
  links: { on: boolean; timeoutSec: number; allowSub: boolean; allowVip: boolean; whitelist: string; permitSec: number };
  caps: { on: boolean; timeoutSec: number; minChars: number; maxPercent: number };
  emotes: { on: boolean; timeoutSec: number; maxCount: number };
  repeats: { on: boolean; timeoutSec: number; maxChars: number; maxWords: number };
}

export interface ModLogEntry {
  at: number;
  user: string;
  userId: string;
  rule: ModRule;
  action: 'timeout' | 'delete';
  durationSec: number;
  excerpt: string;
  error?: string;
}

export function defaultModeration(): ModerationSettings {
  return {
    enabled: false,
    exemptVip: true,
    exemptSub: false,
    replyInChat: true,
    slurs: { on: true, timeoutSec: 600, customWords: '' },
    links: { on: true, timeoutSec: 60, allowSub: false, allowVip: true, whitelist: 'twitch.tv, clips.twitch.tv', permitSec: 60 },
    caps: { on: true, timeoutSec: 30, minChars: 12, maxPercent: 70 },
    emotes: { on: true, timeoutSec: 30, maxCount: 8 },
    repeats: { on: true, timeoutSec: 30, maxChars: 12, maxWords: 5 },
  };
}

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const asBool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const asInt = (v: unknown, lo: number, hi: number, d: number): number => {
  if (v === undefined || v === null || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};
const asStr = (v: unknown, max: number, d: string): string => (typeof v === 'string' ? v.slice(0, max) : d);

export function cleanModeration(raw: unknown, prev: ModerationSettings = defaultModeration()): ModerationSettings {
  const r = asObj(raw);
  const sl = asObj(r.slurs);
  const ln = asObj(r.links);
  const cp = asObj(r.caps);
  const em = asObj(r.emotes);
  const rp = asObj(r.repeats);
  return {
    enabled: asBool(r.enabled, prev.enabled),
    exemptVip: asBool(r.exemptVip, prev.exemptVip),
    exemptSub: asBool(r.exemptSub, prev.exemptSub),
    replyInChat: asBool(r.replyInChat, prev.replyInChat),
    slurs: {
      on: asBool(sl.on, prev.slurs.on),
      timeoutSec: asInt(sl.timeoutSec, 0, 86400, prev.slurs.timeoutSec),
      customWords: asStr(sl.customWords, 3000, prev.slurs.customWords),
    },
    links: {
      on: asBool(ln.on, prev.links.on),
      timeoutSec: asInt(ln.timeoutSec, 0, 86400, prev.links.timeoutSec),
      allowSub: asBool(ln.allowSub, prev.links.allowSub),
      allowVip: asBool(ln.allowVip, prev.links.allowVip),
      whitelist: asStr(ln.whitelist, 3000, prev.links.whitelist),
      permitSec: asInt(ln.permitSec, 10, 600, prev.links.permitSec),
    },
    caps: {
      on: asBool(cp.on, prev.caps.on),
      timeoutSec: asInt(cp.timeoutSec, 0, 86400, prev.caps.timeoutSec),
      minChars: asInt(cp.minChars, 4, 200, prev.caps.minChars),
      maxPercent: asInt(cp.maxPercent, 30, 100, prev.caps.maxPercent),
    },
    emotes: {
      on: asBool(em.on, prev.emotes.on),
      timeoutSec: asInt(em.timeoutSec, 0, 86400, prev.emotes.timeoutSec),
      maxCount: asInt(em.maxCount, 1, 100, prev.emotes.maxCount),
    },
    repeats: {
      on: asBool(rp.on, prev.repeats.on),
      timeoutSec: asInt(rp.timeoutSec, 0, 86400, prev.repeats.timeoutSec),
      maxChars: asInt(rp.maxChars, 4, 100, prev.repeats.maxChars),
      maxWords: asInt(rp.maxWords, 3, 30, prev.repeats.maxWords),
    },
  };
}

export function parseWhitelist(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, ''))
    .filter((s) => s.length >= 3 && s.includes('.'));
}

export function isLinkWhitelisted(rawLink: string, whitelist: readonly string[]): boolean {
  if (!whitelist.length) return false;
  const cleaned = rawLink.trim().toLowerCase().replace(/[),.!?;:]+$/, '');
  const full = /^https?:\/\//.test(cleaned) ? cleaned : 'https://' + cleaned;
  let host = '';
  let hostPath = '';
  try {
    const u = new URL(full);
    host = u.hostname.toLowerCase().replace(/^www\./, '');
    const p = u.pathname.replace(/\/+$/, '').toLowerCase();
    hostPath = p && p !== '/' ? host + p : host;
  } catch {
    hostPath = cleaned.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
    host = hostPath.split('/')[0] ?? '';
  }
  if (!host) return false;
  for (const entry of whitelist) {
    if (entry.includes('/')) {
      if (hostPath === entry || hostPath.startsWith(entry + '/')) return true;
    } else {
      if (host === entry || host.endsWith('.' + entry)) return true;
    }
  }
  return false;
}

export type Evaluation =
  | { hit: false }
  | { hit: true; rule: ModRule; timeoutSec: number; reasonRu: string; reasonEn: string };

/**
 * Проверяет сообщение чата по правилам автомодерации (чистая функция — используется и в бою, и в «Проверке фразы»).
 */
export function evaluateModeration(
  m: Pick<ChatMessage, 'text' | 'parts' | 'badges'>,
  s: ModerationSettings,
  opts: { permitted?: boolean; repeatSpam?: boolean } = {},
): Evaluation {
  const badges = m.badges ?? [];
  if (badges.includes('broadcaster')) return { hit: false };
  const isMod = badges.includes('moderator');

  const text = String(m.text ?? '').trim();
  if (!text) return { hit: false };

  // 1. Чёрный список (слюры Twitch Hateful Conduct + свои слова) — действует на всех, включая VIP, подписчиков и модераторов.
  // Для модераторов — только удаление сообщения (timeoutSec: 0), чтобы Twitch не снимал права модератора.
  if (s.slurs.on) {
    const res = checkModeratedText(text, { extraWords: s.slurs.customWords, blockLinks: false });
    if (!res.ok) {
      return {
        hit: true, rule: 'slurs', timeoutSec: isMod ? 0 : s.slurs.timeoutSec,
        reasonRu: 'запрещённые слова', reasonEn: 'prohibited language',
      };
    }
  }
  if (isMod) return { hit: false };

  const isVip = badges.includes('vip');
  const isSub = badges.includes('subscriber') || badges.includes('member');

  // 2. Ссылки (с белым списком и !permit)
  if (s.links.on && !opts.permitted && !(isVip && (s.exemptVip || s.links.allowVip)) && !(isSub && (s.exemptSub || s.links.allowSub))) {
    const matches = text.match(CHAT_LINK_GLOBAL);
    if (matches && matches.length > 0) {
      const wl = parseWhitelist(s.links.whitelist);
      const hasBlocked = matches.some((link) => !isLinkWhitelisted(link, wl));
      if (hasBlocked) {
        return {
          hit: true, rule: 'links', timeoutSec: s.links.timeoutSec,
          reasonRu: 'ссылки запрещены', reasonEn: 'links are not allowed',
        };
      }
    }
  }

  // Для спам-фильтров (капс, смайлики, повторы) действуют общие исключения VIP / подписчиков.
  if ((isVip && s.exemptVip) || (isSub && s.exemptSub)) return { hit: false };

  // Текст без названий смайликов Twitch и без @упоминаний
  const plainText = (Array.isArray(m.parts) && m.parts.length
    ? m.parts.filter((p) => !p.e).map((p) => p.t).join(' ')
    : text).replace(/@[\p{L}\d_]+/gu, ' ').trim();

  // 3. КАПС
  if (s.caps.on && plainText) {
    let total = 0;
    let upper = 0;
    for (const ch of plainText) {
      const lo = ch.toLowerCase();
      const hi = ch.toUpperCase();
      if (lo !== hi) {
        total++;
        if (ch === hi) upper++;
      }
    }
    if (total >= s.caps.minChars && (upper * 100) / total >= s.caps.maxPercent) {
      return {
        hit: true, rule: 'caps', timeoutSec: s.caps.timeoutSec,
        reasonRu: 'слишком много заглавных букв', reasonEn: 'excessive caps',
      };
    }
  }

  // 4. Смайлики (Twitch emotes + Unicode emoji)
  if (s.emotes.on) {
    const twEmotes = Array.isArray(m.parts) ? m.parts.filter((p) => !!p.e).length : 0;
    const unicodeEmoji = (plainText.match(EMOJI_RE) ?? []).length;
    if (twEmotes + unicodeEmoji > s.emotes.maxCount) {
      return {
        hit: true, rule: 'emotes', timeoutSec: s.emotes.timeoutSec,
        reasonRu: 'слишком много смайликов', reasonEn: 'emote spam',
      };
    }
  }

  // 5. Повторы (символов, слов или одинаковых сообщений подряд)
  if (s.repeats.on) {
    if (opts.repeatSpam) {
      return {
        hit: true, rule: 'repeats', timeoutSec: s.repeats.timeoutSec,
        reasonRu: 'повтор сообщений', reasonEn: 'repeated messages',
      };
    }
    const charRe = new RegExp(`([^\\s])\\1{${s.repeats.maxChars - 1},}`, 'u');
    const wordRe = new RegExp(`(?:^|\\s)([^\\s]{1,30})(?:\\s+\\1){${s.repeats.maxWords - 1},}(?=$|\\s)`, 'iu');
    if (charRe.test(plainText) || wordRe.test(plainText)) {
      return {
        hit: true, rule: 'repeats', timeoutSec: s.repeats.timeoutSec,
        reasonRu: 'повторы и спам', reasonEn: 'repeated text',
      };
    }
  }

  return { hit: false };
}

export interface ChatModeratorDeps {
  log: ScopedLogger;
  journal: (level: 'info' | 'warn' | 'error', topic: string, msg: string) => void;
  load: () => string | null;
  save: (json: string) => void;
  deleteMessage: (messageId: string, opts?: { asBroadcaster?: boolean }) => Promise<void>;
  timeoutUser: (userId: string, durationSec: number, reason: string) => Promise<void>;
  sendChat: (text: string) => Promise<void>;
  isBotUser: (m: ChatMessage) => boolean;
  lang: () => Lang;
  now?: () => number;
}

const LOG_MAX = 50;
const PERMIT_CMD_RE = /^!(?:permit|разрешить)\s+@?([\p{L}\d_]{1,40})\b/iu;

export class ChatModerator extends EventEmitter {
  private deps: ChatModeratorDeps;
  private now: () => number;
  private cfg: ModerationSettings = defaultModeration();
  private logItems: ModLogEntry[] = [];
  private permits = new Map<string, number>();
  private recentByUser = new Map<string, { text: string; count: number; at: number }>();
  private lastReplyAt = 0;

  constructor(deps: ChatModeratorDeps) {
    super();
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.load();
  }

  private load(): void {
    try {
      const raw = this.deps.load();
      if (!raw) return;
      const parsed = JSON.parse(raw) as { settings?: unknown; log?: unknown };
      this.cfg = cleanModeration(parsed.settings ?? parsed, defaultModeration());
      if (Array.isArray(parsed.log)) {
        this.logItems = (parsed.log as ModLogEntry[]).slice(0, LOG_MAX);
      }
    } catch {
      this.cfg = defaultModeration();
    }
  }

  private persist(): void {
    this.deps.save(JSON.stringify({ settings: this.cfg, log: this.logItems }));
    this.emit('change');
  }

  settings(): ModerationSettings {
    return JSON.parse(JSON.stringify(this.cfg)) as ModerationSettings;
  }

  state(): { settings: ModerationSettings; log: ModLogEntry[]; slurCount: number; permits: Array<{ user: string; until: number }> } {
    const now = this.now();
    const activePermits: Array<{ user: string; until: number }> = [];
    for (const [user, until] of this.permits) {
      if (until > now) activePermits.push({ user, until });
      else this.permits.delete(user);
    }
    return { settings: this.settings(), log: this.logItems.slice(), slurCount: SLUR_PATTERNS.length, permits: activePermits };
  }

  update(patch: unknown): ModerationSettings {
    const prevOn = this.cfg.enabled;
    this.cfg = cleanModeration(patch, this.cfg);
    if (prevOn !== this.cfg.enabled) {
      this.deps.journal('info', 'chat', this.cfg.enabled ? 'Автомодерация чата включена' : 'Автомодерация чата выключена');
    }
    this.persist();
    return this.settings();
  }

  clearLog(): void {
    this.logItems = [];
    this.persist();
  }

  permit(username: string, sec = this.cfg.links.permitSec): number {
    const key = username.trim().replace(/^@+/, '').toLowerCase();
    if (!key) return 0;
    const until = this.now() + Math.max(10, sec) * 1000;
    this.permits.set(key, until);
    if (this.permits.size > 200) {
      const now = this.now();
      for (const [k, exp] of this.permits) if (exp <= now) this.permits.delete(k);
    }
    this.emit('change');
    return until;
  }

  hasPermit(m: Pick<ChatMessage, 'user' | 'login'>): boolean {
    const now = this.now();
    for (const candidate of [m.login, m.user]) {
      const key = String(candidate ?? '').trim().toLowerCase();
      if (!key) continue;
      const exp = this.permits.get(key);
      if (exp && exp > now) return true;
      if (exp) this.permits.delete(key);
    }
    return false;
  }

  /** Проверка произвольной фразы из панели (без наказаний). */
  testText(text: string): Evaluation {
    return evaluateModeration({ text, parts: [{ t: text }], badges: [] }, this.cfg);
  }

  private trackRepeat(m: ChatMessage): boolean {
    const key = (m.userId || m.user).toLowerCase();
    const norm = m.text.trim().toLowerCase().replace(/\s+/g, ' ');
    if (norm.length < 3) return false;
    const now = this.now();
    const prev = this.recentByUser.get(key);
    if (prev && prev.text === norm && now - prev.at <= 30_000) {
      prev.count++;
      prev.at = now;
      return prev.count >= 3;
    }
    this.recentByUser.set(key, { text: norm, count: 1, at: now });
    if (this.recentByUser.size > 500) {
      for (const [k, v] of this.recentByUser) if (now - v.at > 60_000) this.recentByUser.delete(k);
    }
    return false;
  }

  /**
   * Проверяет входящее сообщение чата Twitch. Возвращает true, если сообщение было наказано (тогда
   * дальнейшие обработчики игр/команд/перевода его пропустят).
   */
  onChat(m: ChatMessage): boolean {
    if (!this.cfg.enabled) return false;
    if (m.platform !== 'twitch' || m.history || m.kind !== 'msg') return false;
    if (KNOWN_BOTS.has(m.user.toLowerCase()) || this.deps.isBotUser(m)) return false;

    const isBroadcaster = m.badges.includes('broadcaster');
    const isMod = m.badges.includes('moderator');
    if (isBroadcaster || isMod) {
      const pm = PERMIT_CMD_RE.exec(m.text.trim());
      if (pm) {
        const target = pm[1];
        const sec = this.cfg.links.permitSec;
        this.permit(target, sec);
        const reply = this.deps.lang() === 'en'
          ? `@${target} may post a link for ${sec}s.`
          : `@${target} может отправить ссылку в течение ${sec} с.`;
        void this.deps.sendChat(reply).catch((e) => this.deps.log.warn('!permit: ошибка ответа в чат', e));
        return false;
      }
      if (isBroadcaster) return false;
      // Модераторов проверяем только по чёрному списку запреток и удаляем сообщение от имени стримера (без тайм-аута).
      const modRes = evaluateModeration(m, this.cfg);
      if (!modRes.hit) return false;
      void this.enforce(m, modRes, { asBroadcaster: true });
      return true;
    }

    const repeatSpam = this.cfg.repeats.on ? this.trackRepeat(m) : false;
    const res = evaluateModeration(m, this.cfg, { permitted: this.hasPermit(m), repeatSpam });
    if (!res.hit) return false;

    void this.enforce(m, res);
    return true;
  }

  private async enforce(m: ChatMessage, res: Extract<Evaluation, { hit: true }>, opts?: { asBroadcaster?: boolean }): Promise<void> {
    const lang = this.deps.lang();
    const reason = lang === 'en' ? res.reasonEn : res.reasonRu;
    const action: 'timeout' | 'delete' = res.timeoutSec > 0 ? 'timeout' : 'delete';
    let errorMsg = '';
    try {
      if (action === 'timeout') {
        await this.deps.timeoutUser(m.userId, res.timeoutSec, reason);
      } else {
        await this.deps.deleteMessage(m.id, opts);
      }
    } catch (e) {
      errorMsg = (e as Error).message;
      this.deps.log.warn(`Модерация (${res.rule}) для ${m.user} не удалась: ${errorMsg}`);
    }

    const entry: ModLogEntry = {
      at: this.now(),
      user: m.user,
      userId: m.userId,
      rule: res.rule,
      action,
      durationSec: action === 'timeout' ? res.timeoutSec : 0,
      excerpt: [...m.text.trim()].slice(0, 120).join(''),
      ...(errorMsg ? { error: errorMsg } : {}),
    };
    this.logItems.unshift(entry);
    if (this.logItems.length > LOG_MAX) this.logItems.length = LOG_MAX;
    this.persist();

    if (errorMsg) {
      this.deps.journal('warn', 'chat', `Модерация (${m.user}): не удалось выполнить действие — ${errorMsg}`);
      return;
    }

    const verb = action === 'timeout' ? `тайм-аут ${res.timeoutSec} с` : 'сообщение удалено';
    this.deps.journal('info', 'chat', `Модерация: ${m.user} — ${res.reasonRu} (${verb})`);

    if (this.cfg.replyInChat && this.now() - this.lastReplyAt >= 3000) {
      this.lastReplyAt = this.now();
      const notice = lang === 'en'
        ? (action === 'timeout' ? `@${m.user}, ${res.reasonEn} (timeout ${res.timeoutSec}s).` : `@${m.user}, ${res.reasonEn} (message removed).`)
        : (action === 'timeout' ? `@${m.user}, ${res.reasonRu} (тайм-аут ${res.timeoutSec} с).` : `@${m.user}, ${res.reasonRu} (сообщение удалено).`);
      void this.deps.sendChat(notice).catch((e) => this.deps.log.debug(`Модерация: ответ в чат не ушёл: ${(e as Error).message}`));
    }
  }
}
