import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ChatMessage } from './chat.ts';
import type { Lang } from './i18n.ts';
import type { ScopedLogger } from './logger.ts';
import { KNOWN_BOTS } from './stats.ts';

/**
 * Свой чат-бот (2.31.0): конструктор текстовых команд (с рус./лат. псевдонимами, правами, кулдауном,
 * переменными) и таймеры автосообщений в чат (только в эфире + минимум сообщений в чате).
 * Хранится целиком в базе бота (`meta.chatbot`) — никаких личных ссылок в коде.
 */

export type CommandRole = 'all' | 'sub' | 'vip' | 'mod' | 'broadcaster';
export type AnnounceColor = 'off' | 'primary' | 'blue' | 'green' | 'orange' | 'purple';

export const COMMAND_ROLES: readonly CommandRole[] = ['all', 'sub', 'vip', 'mod', 'broadcaster'];
export const ANNOUNCE_COLORS: readonly AnnounceColor[] = ['off', 'primary', 'blue', 'green', 'orange', 'purple'];
export const MAX_COMMANDS = 100;
export const MAX_TIMERS = 30;
const TICK_MS = 30_000;

export interface CustomCommand {
  id: string;
  name: string;
  aliases: string[];
  response: string;
  role: CommandRole;
  cooldownSec: number;
  enabled: boolean;
  count: number;
}

export interface ChatTimer {
  id: string;
  name: string;
  message: string;
  intervalMin: number;
  minLines: number;
  enabled: boolean;
  announceColor: AnnounceColor;
}

export interface ChatBotData {
  enabled: boolean;
  commands: CustomCommand[];
  timers: ChatTimer[];
}

export interface ChatBotDeps {
  log: ScopedLogger;
  journal: (level: 'info' | 'warn' | 'error', topic: string, msg: string) => void;
  sendChat: (text: string, to: { twitch: boolean; youtube: boolean }, announceColor?: AnnounceColor) => Promise<void>;
  load: () => string | null;
  save: (json: string) => void;
  isLive: () => boolean;
  streamInfo: () => { channel: string; title: string; game: string; startedAt: number | null };
  isBotUser: (m: ChatMessage) => boolean;
  lang: () => Lang;
  now?: () => number;
}

const CMD_RE = /^![\p{L}\d_-]{1,39}$/u;

export function normalizeTrigger(raw: unknown): string {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return '';
  const withBang = s.startsWith('!') ? s : '!' + s;
  return CMD_RE.test(withBang) ? withBang : '';
}

export function normalizeAliases(raw: unknown, primary: string): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,\s]+/) : [];
  const out: string[] = [];
  for (const item of list) {
    const t = normalizeTrigger(item);
    if (t && t !== primary && !out.includes(t)) out.push(t);
    if (out.length >= 10) break;
  }
  return out;
}

function clampInt(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;
}

export function validateCommandInput(raw: unknown, existing?: CustomCommand): CustomCommand {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const name = normalizeTrigger(r.name ?? existing?.name);
  if (!name) throw new Error('Название команды должно начинаться с «!» и содержать только буквы, цифры, «_» или «-» (до 40 символов)');
  const response = String(r.response ?? existing?.response ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!response) throw new Error('Введите текст ответа команды');
  if ([...response].length > 480) throw new Error('Текст ответа команды длиннее 480 символов');
  const roleRaw = String(r.role ?? existing?.role ?? 'all') as CommandRole;
  if (!COMMAND_ROLES.includes(roleRaw)) throw new Error('Неверные права для команды');
  const aliases = r.aliases !== undefined ? normalizeAliases(r.aliases, name) : (existing?.aliases ?? []).filter((a) => a !== name);
  return {
    id: existing?.id || (typeof r.id === 'string' && /^[a-z0-9_-]{3,40}$/i.test(r.id) ? r.id : 'cmd_' + crypto.randomBytes(6).toString('hex')),
    name,
    aliases,
    response,
    role: roleRaw,
    cooldownSec: clampInt(r.cooldownSec ?? existing?.cooldownSec, 0, 3600, 5),
    enabled: typeof r.enabled === 'boolean' ? r.enabled : (existing?.enabled ?? true),
    count: clampInt(r.count ?? existing?.count, 0, 1_000_000_000, existing?.count ?? 0),
  };
}

export function validateTimerInput(raw: unknown, existing?: ChatTimer): ChatTimer {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const name = String(r.name ?? existing?.name ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!name) throw new Error('Введите название таймера');
  if ([...name].length > 60) throw new Error('Название таймера длиннее 60 символов');
  const message = String(r.message ?? existing?.message ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!message) throw new Error('Введите текст сообщения таймера');
  if ([...message].length > 480) throw new Error('Текст сообщения таймера длиннее 480 символов');
  const colorRaw = String(r.announceColor ?? existing?.announceColor ?? 'off') as AnnounceColor;
  if (!ANNOUNCE_COLORS.includes(colorRaw)) throw new Error('Неверный цвет объявления в чате');
  return {
    id: existing?.id || (typeof r.id === 'string' && /^[a-z0-9_-]{3,40}$/i.test(r.id) ? r.id : 'tmr_' + crypto.randomBytes(6).toString('hex')),
    name,
    message,
    intervalMin: clampInt(r.intervalMin ?? existing?.intervalMin, 2, 240, 30),
    minLines: clampInt(r.minLines ?? existing?.minLines, 0, 200, 10),
    enabled: typeof r.enabled === 'boolean' ? r.enabled : (existing?.enabled ?? true),
    announceColor: colorRaw,
  };
}

export function roleAllowed(badges: string[], role: CommandRole): boolean {
  if (role === 'all') return true;
  if (badges.includes('broadcaster')) return true;
  if (role === 'broadcaster') return false;
  if (badges.includes('moderator')) return true;
  if (role === 'mod') return false;
  if (badges.includes('vip')) return true;
  if (role === 'vip') return false;
  return badges.includes('subscriber') || badges.includes('member');
}

export function formatUptime(startedAt: number | null, now: number, lang: Lang): string {
  if (!startedAt || startedAt > now) return lang === 'en' ? 'offline' : 'не в эфире';
  const totalMin = Math.max(1, Math.floor((now - startedAt) / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (lang === 'en') return h ? `${h}h ${m}m` : `${m}m`;
  return h ? `${h} ч ${m} мин` : `${m} мин`;
}

export function renderBotTemplate(
  template: string,
  vars: { user: string; target: string; query: string; count: number; channel: string; game: string; title: string; uptime: string },
): string {
  const clean = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();
  const text = template
    .replace(/\{user\}/gi, clean(vars.user))
    .replace(/\{target\}/gi, clean(vars.target || vars.user))
    .replace(/\{query\}/gi, clean(vars.query))
    .replace(/\{count\}/gi, String(vars.count))
    .replace(/\{channel\}/gi, clean(vars.channel))
    .replace(/\{game\}/gi, clean(vars.game))
    .replace(/\{title\}/gi, clean(vars.title))
    .replace(/\{uptime\}/gi, clean(vars.uptime))
    .replace(/\s{2,}/g, ' ')
    .trim();
  return [...text].slice(0, 500).join('');
}

export class ChatBot extends EventEmitter {
  private deps: ChatBotDeps;
  private now: () => number;
  private data: ChatBotData = { enabled: true, commands: [], timers: [] };
  private cmdLastRun = new Map<string, number>();
  private timerState = new Map<string, { lastSent: number; lines: number }>();
  private tickHandle: NodeJS.Timeout | null = null;
  private wasLive = false;

  constructor(deps: ChatBotDeps) {
    super();
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.load();
  }

  private load(): void {
    try {
      const raw = this.deps.load();
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const enabled = typeof parsed.enabled === 'boolean' ? parsed.enabled : true;
      const commands: CustomCommand[] = [];
      if (Array.isArray(parsed.commands)) {
        for (const item of parsed.commands.slice(0, MAX_COMMANDS)) {
          try { commands.push(validateCommandInput(item)); } catch { /* skip broken */ }
        }
      }
      const timers: ChatTimer[] = [];
      if (Array.isArray(parsed.timers)) {
        for (const item of parsed.timers.slice(0, MAX_TIMERS)) {
          try { timers.push(validateTimerInput(item)); } catch { /* skip broken */ }
        }
      }
      this.data = { enabled, commands, timers };
    } catch {
      this.data = { enabled: true, commands: [], timers: [] };
    }
  }

  private persist(): void {
    this.deps.save(JSON.stringify(this.data));
    this.emit('change');
  }

  state(): ChatBotData & { live: boolean } {
    return {
      enabled: this.data.enabled,
      commands: this.data.commands.map((c) => ({ ...c, aliases: [...c.aliases] })),
      timers: this.data.timers.map((t) => ({ ...t })),
      live: this.deps.isLive(),
    };
  }

  setEnabled(enabled: boolean): void {
    this.data.enabled = Boolean(enabled);
    this.deps.journal('info', 'chat', this.data.enabled ? 'Свои команды и таймеры включены' : 'Свои команды и таймеры выключены');
    this.persist();
  }

  upsertCommand(raw: unknown, id?: string): CustomCommand {
    const existing = id ? this.data.commands.find((c) => c.id === id) : undefined;
    if (id && !existing) throw new Error('Команда не найдена');
    if (!existing && this.data.commands.length >= MAX_COMMANDS) throw new Error('Достигнут лимит команд (100)');
    const next = validateCommandInput(raw, existing);
    const triggers = new Set([next.name, ...next.aliases]);
    for (const other of this.data.commands) {
      if (other.id === next.id) continue;
      for (const trig of [other.name, ...other.aliases]) {
        if (triggers.has(trig)) throw new Error(`Команда «${trig}» уже занята командой «${other.name}»`);
      }
    }
    if (existing) {
      const idx = this.data.commands.findIndex((c) => c.id === existing.id);
      this.data.commands[idx] = next;
    } else {
      this.data.commands.push(next);
    }
    this.persist();
    return { ...next, aliases: [...next.aliases] };
  }

  deleteCommand(id: string): boolean {
    const idx = this.data.commands.findIndex((c) => c.id === id);
    if (idx < 0) return false;
    this.data.commands.splice(idx, 1);
    this.cmdLastRun.delete(id);
    this.persist();
    return true;
  }

  upsertTimer(raw: unknown, id?: string): ChatTimer {
    const existing = id ? this.data.timers.find((t) => t.id === id) : undefined;
    if (id && !existing) throw new Error('Таймер не найден');
    if (!existing && this.data.timers.length >= MAX_TIMERS) throw new Error('Достигнут лимит таймеров (30)');
    const next = validateTimerInput(raw, existing);
    if (existing) {
      const idx = this.data.timers.findIndex((t) => t.id === existing.id);
      this.data.timers[idx] = next;
    } else {
      this.data.timers.push(next);
    }
    this.persist();
    return { ...next };
  }

  deleteTimer(id: string): boolean {
    const idx = this.data.timers.findIndex((t) => t.id === id);
    if (idx < 0) return false;
    this.data.timers.splice(idx, 1);
    this.timerState.delete(id);
    this.persist();
    return true;
  }

  /** Импорт команд и таймеров из JSON (режим merge обновляет совпавшие по имени и добавляет новые). */
  importConfig(raw: unknown, mode: 'merge' | 'replace' = 'merge'): { commands: number; timers: number } {
    const obj = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null) as Record<string, unknown> | null;
    if (!obj) throw new Error('Неверный формат JSON для импорта');
    const inCmds = Array.isArray(obj.commands) ? obj.commands : [];
    const inTimers = Array.isArray(obj.timers) ? obj.timers : [];
    if (!inCmds.length && !inTimers.length) throw new Error('В файле импорта нет команд и таймеров');

    const prevCommands = this.data.commands;
    const prevTimers = this.data.timers;
    try {
      if (mode === 'replace') {
        this.data.commands = [];
        this.data.timers = [];
      }
      let addedCmds = 0;
      for (const item of inCmds) {
        const parsed = validateCommandInput(item);
        const existing = this.data.commands.find((c) => c.name === parsed.name);
        this.upsertCommand(parsed, existing?.id);
        addedCmds++;
      }
      let addedTimers = 0;
      for (const item of inTimers) {
        const parsed = validateTimerInput(item);
        const existing = this.data.timers.find((t) => t.name.toLowerCase() === parsed.name.toLowerCase());
        this.upsertTimer(parsed, existing?.id);
        addedTimers++;
      }
      this.deps.journal('info', 'chat', `Импорт команд и таймеров: команд — ${addedCmds}, таймеров — ${addedTimers}`);
      return { commands: addedCmds, timers: addedTimers };
    } catch (e) {
      this.data.commands = prevCommands;
      this.data.timers = prevTimers;
      this.persist();
      throw e;
    }
  }

  exportConfig(): { version: 1; commands: Array<Omit<CustomCommand, 'id' | 'count'>>; timers: Array<Omit<ChatTimer, 'id'>> } {
    return {
      version: 1,
      commands: this.data.commands.map(({ name, aliases, response, role, cooldownSec, enabled }) => ({ name, aliases: [...aliases], response, role, cooldownSec, enabled })),
      timers: this.data.timers.map(({ name, message, intervalMin, minLines, enabled, announceColor }) => ({ name, message, intervalMin, minLines, enabled, announceColor })),
    };
  }

  private render(template: string, user: string, query: string, count: number): string {
    const info = this.deps.streamInfo();
    const firstArg = query.split(/\s+/)[0]?.replace(/^@+/, '') ?? '';
    return renderBotTemplate(template, {
      user,
      target: firstArg || user,
      query,
      count,
      channel: info.channel,
      game: info.game,
      title: info.title,
      uptime: formatUptime(info.startedAt, this.now(), this.deps.lang()),
    });
  }

  async testCommand(id: string): Promise<{ text: string }> {
    const cmd = this.data.commands.find((c) => c.id === id);
    if (!cmd) throw new Error('Команда не найдена');
    const info = this.deps.streamInfo();
    const text = this.render(cmd.response, info.channel || 'streamer', '', cmd.count);
    if (!text) throw new Error('Пустое сообщение');
    await this.deps.sendChat(text, { twitch: true, youtube: false });
    return { text };
  }

  async testTimer(id: string): Promise<{ text: string }> {
    const tmr = this.data.timers.find((t) => t.id === id);
    if (!tmr) throw new Error('Таймер не найден');
    const info = this.deps.streamInfo();
    const text = this.render(tmr.message, info.channel || 'streamer', '', 0);
    if (!text) throw new Error('Пустое сообщение');
    await this.deps.sendChat(text, { twitch: true, youtube: false }, tmr.announceColor);
    return { text };
  }

  start(): void {
    if (this.tickHandle) return;
    this.tickHandle = setInterval(() => { void this.tickTimers(); }, TICK_MS);
    this.tickHandle.unref?.();
  }

  stop(): void {
    if (this.tickHandle) { clearInterval(this.tickHandle); this.tickHandle = null; }
  }

  /** Обработка входящего сообщения чата (Twitch / YouTube): счётчик строк для таймеров + запуск своих команд. */
  onChat(m: ChatMessage): void {
    if (!this.data.enabled) return;
    if (m.history || m.kind !== 'msg') return;
    if (KNOWN_BOTS.has(m.user.toLowerCase()) || this.deps.isBotUser(m)) return;

    const raw = m.text.trim();
    if (!raw) return;

    // Считаем живые сообщения чата для таймеров (только когда эфир идёт и это не команда).
    if (this.deps.isLive() && !raw.startsWith('!')) {
      for (const tmr of this.data.timers) {
        if (!tmr.enabled) continue;
        const st = this.timerState.get(tmr.id) ?? { lastSent: this.now(), lines: 0 };
        st.lines++;
        this.timerState.set(tmr.id, st);
      }
    }

    if (!raw.startsWith('!')) return;
    const spaceIdx = raw.search(/\s/);
    const trigger = (spaceIdx >= 0 ? raw.slice(0, spaceIdx) : raw).toLowerCase();
    const query = spaceIdx >= 0 ? raw.slice(spaceIdx + 1).trim() : '';

    const cmd = this.data.commands.find((c) => c.enabled && (c.name === trigger || c.aliases.includes(trigger)));
    if (!cmd) return;
    if (!roleAllowed(m.badges, cmd.role)) return;

    const now = this.now();
    const isBroadcaster = m.badges.includes('broadcaster');
    if (!isBroadcaster && cmd.cooldownSec > 0) {
      const last = this.cmdLastRun.get(cmd.id) ?? 0;
      if (now - last < cmd.cooldownSec * 1000) return;
    }
    this.cmdLastRun.set(cmd.id, now);

    const needsCount = /\{count\}/i.test(cmd.response);
    if (needsCount) {
      cmd.count++;
      this.persist();
    }
    const text = this.render(cmd.response, m.user, query, cmd.count);
    if (!text) return;
    if (m.platform === 'twitch' || m.platform === 'youtube') {
      void this.deps.sendChat(text, { twitch: m.platform === 'twitch', youtube: m.platform === 'youtube' })
        .catch((e) => this.deps.log.warn(`Команда ${cmd.name}: ошибка отправки`, e));
    }
  }

  /** Тик таймеров: отправляет готовые таймеры (только в эфире, не чаще интервала и при >= minLines сообщений). */
  async tickTimers(): Promise<void> {
    if (!this.data.enabled) return;
    const live = this.deps.isLive();
    const now = this.now();
    if (!live) {
      this.wasLive = false;
      this.timerState.clear();
      return;
    }
    if (!this.wasLive) {
      this.wasLive = true;
      for (const tmr of this.data.timers) {
        if (!this.timerState.has(tmr.id)) this.timerState.set(tmr.id, { lastSent: now, lines: 0 });
      }
    }
    for (const tmr of this.data.timers) {
      if (!tmr.enabled) continue;
      let st = this.timerState.get(tmr.id);
      if (!st) {
        st = { lastSent: now, lines: 0 };
        this.timerState.set(tmr.id, st);
        continue;
      }
      if (now - st.lastSent < tmr.intervalMin * 60_000) continue;
      if (st.lines < tmr.minLines) continue;
      st.lastSent = now;
      st.lines = 0;
      const info = this.deps.streamInfo();
      const text = this.render(tmr.message, info.channel || 'streamer', '', 0);
      if (!text) continue;
      try {
        await this.deps.sendChat(text, { twitch: true, youtube: false }, tmr.announceColor);
      } catch (e) {
        this.deps.log.warn(`Таймер «${tmr.name}»: ошибка отправки`, e);
      }
      break; // не отправлять несколько таймеров в одну секунду
    }
  }
}
