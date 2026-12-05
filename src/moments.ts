import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ScopedLogger } from './logger.ts';
import type { ChatMessage } from './chat.ts';
import type { ObsLike } from './actions.ts';
import { type Ffmpeg, type ShortLayout, type ShortOptions, type CamRect, shortArgs, findFont, wrapSubtitle } from './ffmpeg.ts';
import type { Whisper, Segment } from './whisper.ts';

/**
 * Моменты и шортсы (2.3.0). Во время эфира бот отмечает яркие моменты — всплеск чата, рейд, Super Chat / bits,
 * подарочные подписки, выбранные награды, кнопку «Момент!» и команду !момент — и в каждый момент:
 * сохраняет «Буфер повтора» OBS (видео последних секунд), ставит метку в записи Twitch и (по желанию) делает клип.
 * Из видео момента ffmpeg делает вертикальный шортс 1080×1920. Загружает шортс стример сам (YouTube оставляет
 * приватными видео, загруженные через API из непроверенных проектов Google Cloud).
 * Хранение — meta 'moments' (настройки, моменты, шортсы); кадры и шортсы — data\moments, data\shorts.
 */

export type MomentReason = 'chat' | 'raid' | 'paid' | 'gift' | 'reward' | 'manual' | 'command';

export interface Moment {
  id: string;
  at: number;
  /** Номер стрима (сессия статистики); '' — вне эфира. */
  stream: string;
  /** Секунда стрима; null — неизвестно. */
  offset: number | null;
  reason: MomentReason;
  /** Подробности: ник, сумма, слово из чата… (данные, не переводятся). */
  detail: string;
  by: string;
  video: string;
  videoState: 'pending' | 'ok' | 'none' | 'error';
  /** Почему нет видео / метки / клипа (сообщение, переводится в панели). */
  note: string;
  duration: number;
  thumb: boolean;
  marker: boolean;
  clipUrl: string;
}

export interface ShortItem { id: string; moment: string; file: string; title: string; layout: ShortLayout; duration: number; size: number; createdAt: number }

export interface MomentsConfig {
  chat: boolean;
  /** Во сколько раз чат быстрее обычного: 3 — чаще, 4 — обычно, 6 — реже. */
  chatFactor: number;
  raid: boolean;
  raidMin: number;
  paid: boolean;
  bitsMin: number;
  giftsMin: number;
  rewards: boolean;
  rewardIds: string[];
  manual: boolean;
  video: boolean;
  autoReplay: boolean;
  marker: boolean;
  clip: boolean;
  gapMin: number;
  keepDays: number;
  layout: ShortLayout;
  cam: CamRect;
  tag: boolean;
}

export const DEFAULT_CFG: MomentsConfig = {
  chat: true, chatFactor: 4, raid: true, raidMin: 10, paid: true, bitsMin: 500, giftsMin: 5, rewards: true, rewardIds: [], manual: true,
  video: true, autoReplay: true, marker: true, clip: false, gapMin: 2, keepDays: 14, layout: 'split', cam: { x: 0.72, y: 0.68, w: 0.26, h: 0.3 }, tag: true,
};

/** Право создавать клипы Twitch (необязательное: без него бот работает, просто без клипов). */
export const SCOPE_CLIPS = 'clips:edit';
export const MOMENT_COMMANDS = new Set(['!момент', '!moment', '!клип', '!clip']);
const MAX_MOMENTS = 500;
const WINDOW_MS = 30_000;
const HISTORY_MS = 10 * 60_000;
/** Минимум сообщений за 30 с, чтобы считать всплеском. */
const SPIKE_MIN = 8;
const LAYOUTS: ShortLayout[] = ['split', 'blur', 'full', 'cam'];
const VIDEO_EXT = /\.(mkv|mp4|mov|flv|ts|m4v|webm)$/i;
/** Формат id момента/шортса, которые генерирует бот (crypto.randomUUID().slice(0, 8)). */
const ID_RE = /^[0-9a-f]{8}$/;
/** Имя файла шортса, которое создаёт бот. */
const SHORT_FILE_RE = /^short-\d{4}-\d{2}-\d{2}-\d{6}(?:-[0-9a-f]{8})?\.mp4$/;
/** Путь видео из OBS: абсолютный, с видео-расширением, без «..», не сетевой (UNC). */
function validVideoPath(v: unknown): boolean {
  if (typeof v !== 'string' || !v || v.length > 1000 || v.includes('\0')) return false;
  if (!path.isAbsolute(v) || !VIDEO_EXT.test(v)) return false;
  if (/^[\\/]{2}/.test(v)) return false;
  return !v.split(/[\\/]/).includes('..');
}

export interface MomentsDeps {
  log: ScopedLogger;
  journal: (level: 'info' | 'warn' | 'error', type: string, message: string) => void;
  dataDir: string;
  load: () => string | null;
  save: (json: string) => void;
  isLive: () => boolean;
  stream: () => { id: string; startedAt: number } | null;
  /** OBS Studio или Streamlabs Desktop. */
  obs: () => ObsLike | null;
  /** Короткое название выбранной программы ('OBS' или 'Streamlabs'). */
  appShort?: () => string;
  marker: (description: string) => Promise<number>;
  clip: (() => Promise<{ id: string; url: string }>) | null;
  channel: () => string;
  ffmpeg: Ffmpeg;
  /** Распознавание речи для субтитров (null — нет). */
  whisper?: Whisper | null;
  /** Задержка перед сохранением буфера у автоматических моментов, мс (тесты — 0). */
  saveDelayMs?: number;
  /** Сколько ждать файл от OBS, мс. */
  replayWaitMs?: number;
  /** Часы (тесты). */
  now?: () => number;
}

const str = (v: unknown, max: number): string => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v: unknown, min: number, max: number, def: number): number => { const n = Number(v); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def; };

function cleanCam(v: unknown, base: CamRect): CamRect {
  const r = (v ?? {}) as Record<string, unknown>;
  const w = num(r.w, 0.05, 1, base.w), h = num(r.h, 0.05, 1, base.h);
  return { x: num(r.x, 0, 1 - w, base.x), y: num(r.y, 0, 1 - h, base.y), w, h };
}

export function cleanConfig(raw: unknown, base: MomentsConfig): MomentsConfig {
  const r = (raw ?? {}) as Record<string, unknown>;
  const c: MomentsConfig = { ...base, rewardIds: [...base.rewardIds], cam: { ...base.cam } };
  for (const k of ['chat', 'raid', 'paid', 'rewards', 'manual', 'video', 'autoReplay', 'marker', 'clip', 'tag'] as const) if (r[k] !== undefined) c[k] = Boolean(r[k]);
  if (r.chatFactor !== undefined) c.chatFactor = [3, 4, 6].includes(Number(r.chatFactor)) ? Number(r.chatFactor) : 4;
  if (r.raidMin !== undefined) c.raidMin = Math.round(num(r.raidMin, 1, 100_000, 10));
  if (r.bitsMin !== undefined) c.bitsMin = Math.round(num(r.bitsMin, 1, 1_000_000, 500));
  if (r.giftsMin !== undefined) c.giftsMin = Math.round(num(r.giftsMin, 1, 1000, 5));
  if (r.gapMin !== undefined) c.gapMin = Math.round(num(r.gapMin, 0, 60, 2) * 10) / 10;
  if (r.keepDays !== undefined) c.keepDays = Math.round(num(r.keepDays, 0, 365, 14));
  if (r.layout !== undefined) c.layout = LAYOUTS.includes(r.layout as ShortLayout) ? (r.layout as ShortLayout) : 'split';
  if (r.cam !== undefined) c.cam = cleanCam(r.cam, base.cam);
  if (r.rewardIds !== undefined) {
    if (!Array.isArray(r.rewardIds)) throw new Error('Неверный список наград');
    c.rewardIds = [...new Set(r.rewardIds.map((x) => str(x, 64)).filter(Boolean))].slice(0, 50);
  }
  return c;
}

export function cleanShortOptions(raw: unknown, cfg: MomentsConfig, duration: number, channel: string): ShortOptions {
  const r = (raw ?? {}) as Record<string, unknown>;
  const len = duration > 0 ? duration : 60;
  const start = num(r.start, 0, Math.max(0, len - 1), Math.max(0, len - 35));
  const end = num(r.end, start + 1, len, Math.min(len, start + 30));
  if (end - start > 180) throw new Error('Шортс — не длиннее 3 минут');
  // Субтитры приходят со временем от начала видео момента — переводим во время от начала шортса.
  const subs: ShortOptions['subs'] = [];
  if (r.subs !== undefined) {
    if (!Array.isArray(r.subs) || r.subs.length > 300) throw new Error('Неверный список субтитров');
    for (const x of r.subs as Array<Record<string, unknown>>) {
      const text = str(x?.text, 120);
      const from = Math.max(start, num(x?.from, 0, len, 0)), to = Math.min(end, num(x?.to, 0, len, 0));
      if (text && to - from >= 0.1) subs.push({ from: Math.round((from - start) * 100) / 100, to: Math.round((to - start) * 100) / 100, text });
    }
  }
  return {
    subs,
    layout: LAYOUTS.includes(r.layout as ShortLayout) ? (r.layout as ShortLayout) : cfg.layout,
    start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10,
    title: str(r.title, 60), sub: str(r.sub, 80),
    tag: (r.tag === undefined ? cfg.tag : Boolean(r.tag)) && channel ? `twitch.tv/${channel}` : '',
    cam: r.cam === undefined ? cfg.cam : cleanCam(r.cam, cfg.cam),
  };
}

/** Самое частое слово из сообщений (для подписи «Всплеск чата»). */
export function topWord(texts: string[]): string {
  const counts = new Map<string, number>();
  for (const t of texts) {
    const seen = new Set<string>();
    for (const w of t.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      if ([...w].length < 2 || seen.has(w)) continue;
      seen.add(w);
      counts.set(w, (counts.get(w) ?? 0) + 1);
    }
  }
  let best = '', n = 1;
  for (const [w, c] of counts) if (c > n) { best = w; n = c; }
  return best;
}

export class Moments extends EventEmitter {
  private d: MomentsDeps;
  private cfg: MomentsConfig = { ...DEFAULT_CFG, cam: { ...DEFAULT_CFG.cam } };
  private list: Moment[] = [];
  private shorts: ShortItem[] = [];
  private chatTimes: Array<{ at: number; text: string }> = [];
  private chatSince = 0;
  private lastAuto = 0;
  private emitTimer: NodeJS.Timeout | null = null;
  job: { moment: string; percent: number; error: string; file: string } | null = null;

  constructor(deps: MomentsDeps) {
    super();
    this.d = deps;
    try {
      const j = JSON.parse(deps.load() ?? 'null') as { cfg?: unknown; list?: Moment[]; shorts?: ShortItem[] } | null;
      if (j?.cfg) this.cfg = cleanConfig(j.cfg, this.cfg);
      if (Array.isArray(j?.list)) this.list = j.list.filter((m) => m && typeof m.id === 'string' && ID_RE.test(m.id)).slice(0, MAX_MOMENTS)
        .map((m) => (m.videoState === 'pending' ? { ...m, videoState: 'none' as const, note: 'Бот был закрыт, пока сохранялось видео' } : m))
        .map((m) => (m.video && !validVideoPath(m.video) ? { ...m, video: '', videoState: 'none' as const } : m));
      if (Array.isArray(j?.shorts)) this.shorts = j.shorts.filter((s) => s && typeof s.id === 'string' && ID_RE.test(s.id) && typeof s.file === 'string' && SHORT_FILE_RE.test(s.file));
    } catch { /* повреждённая запись — с чистого листа */ }
  }

  private now(): number { return (this.d.now ?? Date.now)(); }

  get dirMoments(): string { return path.join(this.d.dataDir, 'moments'); }
  get dirShorts(): string { return path.join(this.d.dataDir, 'shorts'); }

  config(): MomentsConfig { return { ...this.cfg, rewardIds: [...this.cfg.rewardIds], cam: { ...this.cfg.cam } }; }
  setConfig(raw: unknown): MomentsConfig { this.cfg = cleanConfig(raw, this.cfg); this.persist(); return this.config(); }
  all(): Moment[] { return this.list.map((m) => ({ ...m })); }
  get(id: string): Moment | undefined { return this.list.find((m) => m.id === id); }
  allShorts(): ShortItem[] { return this.shorts.map((s) => ({ ...s })); }
  getShort(id: string): ShortItem | undefined { return this.shorts.find((s) => s.id === id); }
  /** Нужна связь с OBS: сохранять видео моментов. */
  needsObs(): boolean { return this.cfg.video; }

  private stopped = false;
  stop(): void {
    this.stopped = true;
    if (this.emitTimer) clearTimeout(this.emitTimer);
  }

  private persist(): void {
    if (this.stopped) return;
    this.d.save(JSON.stringify({ cfg: this.cfg, list: this.list, shorts: this.shorts }));
    this.changed();
  }
  changed(): void {
    if (this.stopped || this.emitTimer) return;
    this.emitTimer = setTimeout(() => { this.emitTimer = null; this.emit('change'); }, 50);
    this.emitTimer.unref();
  }

  // ---------------- поиск моментов ----------------

  /** Чат: всплеск, Super Chat / bits, команда !момент. */
  onChat(m: ChatMessage): void {
    if (m.history) return;
    const text = m.text.trim();
    if (m.kind === 'msg' && text.startsWith('!')) {
      const [first, ...rest] = text.split(/\s+/);
      if (MOMENT_COMMANDS.has(first.toLowerCase())) {
        if (this.cfg.manual && m.badges.some((b) => b === 'broadcaster' || b === 'moderator' || b === 'vip')) this.mark('command', rest.join(' ').slice(0, 100), m.user);
        return;
      }
      return; // команды других ботов не считаются чатом
    }
    if (m.kind === 'paid') {
      if (!this.cfg.paid) return;
      const bits = /(\d+)\s*bits/i.exec(m.amount ?? '');
      if (bits ? Number(bits[1]) >= this.cfg.bitsMin : true) this.auto('paid', `${m.platform === 'youtube' ? 'YouTube' : 'Twitch'} · ${m.amount ?? ''}${text ? ` · «${text.slice(0, 60)}»` : ''}`, m.user);
      return;
    }
    if (m.kind !== 'msg') return;
    const now = this.now();
    if (!this.chatSince) this.chatSince = now;
    this.chatTimes.push({ at: now, text });
    while (this.chatTimes.length && this.chatTimes[0].at < now - HISTORY_MS) this.chatTimes.shift();
    if (!this.cfg.chat) return;
    const recent = this.chatTimes.filter((x) => x.at >= now - WINDOW_MS);
    if (recent.length < SPIKE_MIN) return;
    // Обычная скорость чата — за последние 10 минут, без последних 30 секунд (нужно хотя бы 2 минуты истории).
    const span = Math.min(HISTORY_MS, now - this.chatSince) - WINDOW_MS;
    if (span < 2 * 60_000) return;
    const before = this.chatTimes.length - recent.length;
    const base = Math.max(1, (before / span) * WINDOW_MS);
    const factor = recent.length / base;
    if (factor < this.cfg.chatFactor) return;
    const w = topWord(recent.map((x) => x.text));
    this.auto('chat', `×${Math.round(factor)}${w ? ` · «${w}»` : ''}`, '');
  }

  /** События Twitch: рейд, подарочные подписки. */
  onEvent(type: string, ev: Record<string, unknown>): void {
    if (type === 'channel.raid' && this.cfg.raid && Number(ev.viewers) >= this.cfg.raidMin) {
      this.auto('raid', `${String(ev.from_broadcaster_user_name ?? '')} · ${Number(ev.viewers) || 0}`, String(ev.from_broadcaster_user_name ?? ''));
    } else if (type === 'channel.subscription.gift' && this.cfg.paid && Number(ev.total) >= this.cfg.giftsMin) {
      this.auto('gift', String(Number(ev.total) || 0), ev.is_anonymous ? '' : String(ev.user_name ?? ''));
    }
  }

  /** Награда за баллы (из выбранных). */
  onRedemption(rewardId: string, title: string, user: string): void {
    if (this.cfg.rewards && this.cfg.rewardIds.includes(rewardId)) this.auto('reward', title, user);
  }

  private auto(reason: MomentReason, detail: string, by: string): void {
    if (!this.d.isLive()) return;
    const now = this.now();
    if (now - this.lastAuto < this.cfg.gapMin * 60_000) { this.d.log.debug(`Момент «${reason}» пропущен: недавно уже был`); return; }
    this.lastAuto = now;
    void this.capture(reason, detail, by, this.d.saveDelayMs ?? 5000);
  }

  /** «Момент!» — кнопка в Пульте и доке (или команда в чате). */
  mark(reason: 'manual' | 'command', detail: string, by: string): Moment {
    if (reason === 'manual' && !this.cfg.manual) throw new Error('Кнопка «Момент!» выключена в настройках моментов');
    return this.capture(reason, detail, by, 0);
  }

  private capture(reason: MomentReason, detail: string, by: string, delayMs: number): Moment {
    const at = this.now();
    const st = this.d.stream();
    const obs = this.d.obs();
    const m: Moment = {
      id: crypto.randomUUID().slice(0, 8), at, stream: st?.id ?? '', offset: st ? Math.max(0, Math.round((at - st.startedAt) / 1000)) : null,
      reason, detail: str(detail, 140), by: str(by, 50), video: '', videoState: 'none', note: '', duration: 0, thumb: false, marker: false, clipUrl: '',
    };
    const isSl = this.d.appShort?.() === 'Streamlabs';
    if (this.cfg.video) {
      if (!obs) m.note = 'Видео моментов сохраняется только в OBS Studio';
      else if (obs.state !== 'ok') m.note = isSl ? 'Нет связи со Streamlabs — видео не сохранено' : 'Нет связи с OBS — видео не сохранено';
      else m.videoState = 'pending';
    }
    this.list.unshift(m);
    if (this.list.length > MAX_MOMENTS) this.list.length = MAX_MOMENTS;
    this.persist();
    this.d.journal('info', 'moment', m.by ? `Момент: ${REASON_LABEL[reason]} (${m.by})` : `Момент: ${REASON_LABEL[reason]}`);
    void this.extras(m, delayMs);
    return { ...m };
  }

  private note(m: Moment, text: string): void { m.note = m.note ? `${m.note}. ${text}` : text; }

  private async extras(m: Moment, delayMs: number): Promise<void> {
    if (this.cfg.marker && this.d.isLive()) {
      try { await this.d.marker(`${REASON_LABEL[m.reason]}${m.detail ? `: ${m.detail}` : ''}`); m.marker = true; } catch (e) { this.d.log.info(`Метка момента не поставлена: ${(e as Error).message}`); }
    }
    if (!this.stopped && this.cfg.clip && this.d.clip && this.d.isLive()) {
      try { m.clipUrl = (await this.d.clip()).url; } catch (e) { this.note(m, `Клип не создан: ${(e as Error).message}`); }
    }
    this.persist();
    if (m.videoState === 'pending') {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (this.stopped) return;
      try {
        m.video = await this.saveReplay();
        m.videoState = 'ok';
        await this.makeThumb(m);
      } catch (e) {
        m.videoState = 'error';
        this.note(m, (e as Error).message);
      }
      this.persist();
    }
  }

  /** Сохранить буфер повтора OBS/Streamlabs и дождаться файла. */
  private async saveReplay(): Promise<string> {
    const isSl = this.d.appShort?.() === 'Streamlabs';
    const obs = this.d.obs();
    if (!obs || obs.state !== 'ok') throw new Error(isSl ? 'Нет связи со Streamlabs — видео не сохранено' : 'Нет связи с OBS — видео не сохранено');
    let active = false;
    try { active = Boolean((await obs.request('GetReplayBufferStatus')).outputActive); } catch { active = false; }
    if (!active) throw new Error(isSl ? 'В Streamlabs не включён буфер повтора' : 'В OBS не включён буфер повтора');
    const last = async () => { try { return String((await obs.request('GetLastReplayBufferReplay')).savedReplayPath ?? ''); } catch { return ''; } };
    const before = await last();
    await obs.request('SaveReplayBuffer');
    const until = Date.now() + (this.d.replayWaitMs ?? 15_000);
    while (!this.stopped && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 300));
      const p = await last();
      if (p && p !== before) {
        if (!validVideoPath(p)) throw new Error(isSl ? 'Streamlabs не сообщил, куда сохранил видео' : 'OBS не сообщил, куда сохранил видео');
        return p;
      }
    }
    throw new Error(isSl ? 'Streamlabs не сообщил, куда сохранил видео' : 'OBS не сообщил, куда сохранил видео');
  }

  private async makeThumb(m: Moment): Promise<void> {
    if (!this.d.ffmpeg.exe().file || !m.video) return;
    try {
      fs.mkdirSync(this.dirMoments, { recursive: true });
      m.duration = await this.d.ffmpeg.duration(m.video);
      await this.d.ffmpeg.thumb(m.video, this.thumbPath(m.id), Math.max(0, (m.duration || 30) - 8));
      m.thumb = true;
    } catch (e) { this.d.log.info(`Кадр момента не сделан: ${(e as Error).message}`); }
  }

  thumbPath(id: string): string { return path.join(this.dirMoments, `${id}.jpg`); }

  /** После установки ffmpeg: кадры и длительность у моментов, где их ещё нет. */
  async fillThumbs(): Promise<void> {
    for (const m of this.list) if (m.videoState === 'ok' && !m.thumb && fs.existsSync(m.video)) await this.makeThumb(m);
    this.persist();
  }

  /** OBS/Streamlabs начал трансляцию (или бот подключился во время эфира): включить буфер повтора. */
  async ensureReplay(): Promise<void> {
    if (this.stopped || !this.cfg.video || !this.cfg.autoReplay) return;
    const isSl = this.d.appShort?.() === 'Streamlabs';
    const obs = this.d.obs();
    if (!obs || obs.state !== 'ok') return;
    try {
      if ((await obs.request('GetReplayBufferStatus')).outputActive) return;
      await obs.request('StartReplayBuffer');
      this.d.journal('info', 'moment', isSl
        ? 'Буфер повтора Streamlabs включён — бот сохраняет видео моментов'
        : 'Буфер повтора OBS включён — бот сохраняет видео моментов');
    } catch (e) {
      this.d.journal('warn', 'moment', isSl
        ? `Не удалось включить буфер повтора Streamlabs: ${(e as Error).message}. Включите его в Streamlabs: «Настройки» → «Вывод» → «Буфер повтора».`
        : `Не удалось включить буфер повтора OBS: ${(e as Error).message}. Включите его в OBS: «Настройки» → «Вывод» → «Буфер повтора».`);
    }
  }

  /** Состояние буфера повтора — для настроек. */
  async replayStatus(): Promise<{ ok: boolean; active: boolean; error: string }> {
    const isSl = this.d.appShort?.() === 'Streamlabs';
    const obs = this.d.obs();
    if (!obs) return { ok: false, active: false, error: 'Видео моментов сохраняется только в OBS Studio' };
    if (obs.state !== 'ok') return { ok: false, active: false, error: isSl ? 'Нет связи со Streamlabs' : 'Нет связи с OBS' };
    try { return { ok: true, active: Boolean((await obs.request('GetReplayBufferStatus')).outputActive), error: '' }; } catch (e) {
      return { ok: false, active: false, error: (e as Error).message };
    }
  }

  // ---------------- удаление ----------------

  remove(id: string, withFile: boolean): boolean {
    const m = this.get(id);
    if (!m) return false;
    this.list = this.list.filter((x) => x !== m);
    fs.rmSync(this.thumbPath(id), { force: true });
    // Удаляем только файл, который сохранил OBS по команде бота (видео-расширение).
    if (withFile && m.video && validVideoPath(m.video)) { try { fs.rmSync(m.video, { force: true }); } catch { /* занят — останется */ } }
    this.persist();
    return true;
  }

  /** Старые моменты (и их видео) — раз в несколько часов. */
  cleanup(now = this.now()): number {
    if (!this.cfg.keepDays) return 0;
    const old = this.list.filter((m) => now - m.at > this.cfg.keepDays * 86_400_000);
    for (const m of old) this.remove(m.id, true);
    return old.length;
  }

  removeShort(id: string): boolean {
    const s = this.getShort(id);
    if (!s) return false;
    this.shorts = this.shorts.filter((x) => x !== s);
    const f = path.resolve(this.dirShorts, s.file);
    if (SHORT_FILE_RE.test(s.file) && path.dirname(f) === path.resolve(this.dirShorts)) fs.rmSync(f, { force: true });
    this.persist();
    return true;
  }

  // ---------------- шортсы ----------------

  /** Папка для ffmpeg: шрифт и тексты (без экранирования в графе фильтров). */
  private workDir(o: ShortOptions): { dir: string; font: boolean } {
    const dir = path.join(this.dirShorts, `work-${crypto.randomUUID().slice(0, 8)}`);
    fs.mkdirSync(dir, { recursive: true });
    const font = findFont();
    if (font) fs.copyFileSync(font, path.join(dir, 'font.ttf'));
    fs.writeFileSync(path.join(dir, 'title.txt'), o.title);
    fs.writeFileSync(path.join(dir, 'sub.txt'), o.sub);
    fs.writeFileSync(path.join(dir, 'tag.txt'), o.tag);
    o.subs.forEach((s, i) => fs.writeFileSync(path.join(dir, `s${i}.txt`), wrapSubtitle(s.text)));
    return { dir, font: !!font };
  }

  private transcribing = false;

  /** Распознать речь в куске видео момента: фразы со временем от начала видео. */
  async transcribe(id: string, raw: unknown): Promise<Segment[]> {
    const w = this.d.whisper;
    if (!w || !w.installed()) throw new Error('Не установлено распознавание речи: «Моменты» → «Как ловить моменты»');
    if (!this.d.ffmpeg.exe().file) throw new Error('Не установлен ffmpeg: «Моменты» → «Как ловить моменты» → «Установить ffmpeg»');
    if (this.transcribing) throw new Error('Уже идёт распознавание речи — подождите');
    const m = this.videoOf(id);
    if (!m.duration) m.duration = await this.d.ffmpeg.duration(m.video);
    const r = (raw ?? {}) as Record<string, unknown>;
    const o = cleanShortOptions({ start: r.start, end: r.end }, this.cfg, m.duration, '');
    const lang = ['ru', 'en', 'auto'].includes(String(r.lang)) ? String(r.lang) : 'ru';
    this.transcribing = true;
    const dir = path.join(this.dirShorts, `work-${crypto.randomUUID().slice(0, 8)}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const wav = path.join(dir, 'audio.wav');
      await this.d.ffmpeg.extractAudio(m.video, o.start, o.end - o.start, wav);
      const segs = await w.transcribe(wav, lang);
      return segs.map((s) => ({ from: Math.round((s.from + o.start) * 100) / 100, to: Math.round((Math.min(s.to, o.end - o.start) + o.start) * 100) / 100, text: s.text }));
    } finally {
      this.transcribing = false;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }


  private videoOf(id: string): Moment {
    const m = this.get(id);
    if (!m) throw new Error('Момент не найден');
    if (m.videoState !== 'ok' || !m.video || !fs.existsSync(m.video)) throw new Error('У этого момента нет видео');
    return m;
  }

  /** Кадр будущего шортса (540×960) — предпросмотр в панели. */
  async preview(id: string, raw: unknown): Promise<string> {
    const m = this.videoOf(id);
    if (!m.duration) m.duration = await this.d.ffmpeg.duration(m.video);
    const o = cleanShortOptions(raw, this.cfg, m.duration, this.d.channel());
    const w = this.workDir(o);
    try {
      const out = path.join(this.dirShorts, `preview-${m.id}.jpg`);
      await this.d.ffmpeg.runFfmpeg(shortArgs(m.video, o, out, w.font, true), { cwd: w.dir, timeoutMs: 60_000 });
      return `/shorts/preview/${m.id}.jpg?t=${Date.now()}`;
    } finally { fs.rmSync(w.dir, { recursive: true, force: true }); }
  }

  /** Сделать шортс (в фоне; ход — this.job и событие 'change'). */
  make(id: string, raw: unknown): void {
    if (this.job && !this.job.error && this.job.percent < 100) throw new Error('Уже делается другой шортс — подождите');
    const m = this.videoOf(id);
    if (!this.d.ffmpeg.exe().file) throw new Error('Не установлен ffmpeg: «Моменты» → «Как ловить моменты» → «Установить ffmpeg»');
    const o = cleanShortOptions(raw, this.cfg, m.duration, this.d.channel());
    // Раскладку и место вебки запоминаем для следующих шортсов.
    this.cfg.layout = o.layout; this.cfg.cam = { ...o.cam };
    this.job = { moment: m.id, percent: 0, error: '', file: '' };
    this.persist();
    void this.render(m, o);
  }

  private async render(m: Moment, o: ShortOptions): Promise<void> {
    const job = this.job!;
    const w = this.workDir(o);
    const d = new Date(this.now());
    let id: string;
    do { id = crypto.randomUUID().slice(0, 8); } while (this.getShort(id));
    const p = (n: number) => String(n).padStart(2, '0');
    const file = `short-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${id}.mp4`;
    const out = path.join(this.dirShorts, file);
    const dur = o.end - o.start;
    try {
      await this.d.ffmpeg.runFfmpeg(shortArgs(m.video, o, out, w.font), {
        cwd: w.dir, timeoutMs: 600_000,
        onTime: (sec) => { const pc = Math.min(99, Math.round((sec / dur) * 100)); if (pc !== job.percent) { job.percent = pc; this.changed(); } },
      });
      const s: ShortItem = { id, moment: m.id, file, title: o.title || REASON_LABEL[m.reason], layout: o.layout, duration: Math.round(dur * 10) / 10, size: fs.statSync(out).size, createdAt: Date.now() };
      this.shorts.unshift(s);
      job.percent = 100; job.file = file;
      this.d.journal('info', 'moment', `Шортс готов: ${file}`);
    } catch (e) {
      job.error = (e as Error).message;
      fs.rmSync(out, { force: true });
      this.d.journal('error', 'moment', `Шортс не получился: ${job.error}`);
    } finally {
      fs.rmSync(w.dir, { recursive: true, force: true });
      this.persist();
    }
  }
}

/** Причина момента — для журнала и метки в записи Twitch. */
export const REASON_LABEL: Record<MomentReason, string> = {
  chat: 'всплеск чата', raid: 'рейд', paid: 'донат', gift: 'подарочные подписки', reward: 'награда', manual: 'вручную', command: 'команда !момент',
};
