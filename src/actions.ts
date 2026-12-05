import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ScopedLogger } from './logger.ts';
import type { ChatMessage } from './chat.ts';

/**
 * Действия в OBS (2.2.0): цепочки шагов — сменить сцену, показать/скрыть источник, включить фильтр, выключить звук,
 * сменить текст, сообщение в чат, звук бота, подождать — и возврат «как было».
 *
 * Запуск: награда (вместе с оповещением или после него), команда в чате (Twitch и YouTube), кнопка в Пульте и доке.
 * Действия зрителей (награды, команды) выполняются по очереди, одно за другим; кнопки стримера — сразу.
 * Что изменено, запоминается по «ключам» (сцена, источник в сцене, фильтр, звук, текст): пока ключ держат несколько
 * действий, исходное значение одно, и вернётся оно, когда отпустит последнее.
 * Хранение — meta 'actions' (JSON), как у счётчиков; в резервную копию входит вместе с базой.
 */

export type StepType = 'scene' | 'show' | 'hide' | 'transform' | 'filter_on' | 'filter_off' | 'mute' | 'unmute' | 'volume' | 'text'
  | 'media_restart' | 'chat' | 'sound' | 'replay' | 'wait';
export const STEP_TYPES: StepType[] = ['scene', 'show', 'hide', 'transform', 'filter_on', 'filter_off', 'mute', 'unmute', 'volume', 'text', 'media_restart', 'chat', 'sound', 'replay', 'wait'];
/** Шаги, которым нужен OBS. */
const OBS_STEPS = new Set<StepType>(['scene', 'show', 'hide', 'transform', 'filter_on', 'filter_off', 'mute', 'unmute', 'volume', 'text', 'media_restart', 'replay']);
/** transform: повернуть на 180° (вверх ногами) или отразить, как «Преобразовать» в OBS. */
export type FlipMode = 'flip' | 'mirror_h' | 'mirror_v';

export interface ActionStep {
  type: StepType;
  scene?: string;
  source?: string;
  filter?: string;
  /** wait: секунды. */
  seconds?: number;
  /** volume: громкость 0–100 %; sound: громкость звука. */
  percent?: number;
  /** text, chat: текст с подстановками {user}, {input}, {reward}. */
  text?: string;
  /** sound: файл медиатеки. */
  mediaId?: string;
  /** chat: куда писать. */
  to?: 'twitch' | 'youtube' | 'all';
  /** transform: как перевернуть. */
  mode?: FlipMode;
}

export type Who = 'all' | 'subs' | 'vip' | 'me';
export type Busy = 'queue' | 'extend' | 'skip';

export interface ActionDef {
  id: string;
  name: string;
  enabled: boolean;
  color: string;
  steps: ActionStep[];
  /** В конце вернуть всё, что изменили шаги. */
  revert: boolean;
  /** Награда, которая запускает действие ('' — нет). */
  rewardId: string;
  /** now — вместе с оповещением награды, after — после него. */
  rewardWhen: 'now' | 'after';
  commandOn: boolean;
  /** Команда в чате, например «!флип». */
  command: string;
  who: Who;
  /** Кнопка в Пульте и в доке. */
  button: boolean;
  /** Награда и команда — только во время эфира. */
  onlyLive: boolean;
  /** Действие уже идёт или ждёт, а его запускают снова. */
  busy: Busy;
  /** Не чаще одного раза в N секунд (для команд). */
  cooldownSec: number;
}

export interface ActionsSafety {
  /** Сцены, с которых действия зрителей не переключают сцену (заставки). */
  protectedScenes: string[];
  /** Действие зрителя без возврата: вернуть источники и фильтры через N минут (0 — не возвращать). */
  autoRevertMin: number;
}

export type RunSource = 'reward' | 'command' | 'button' | 'test';
export interface RunContext { source: RunSource; by: string; input?: string; reward?: string }

export interface RunView {
  id: string; actionId: string; name: string; color: string; by: string; source: RunSource;
  state: 'queued' | 'running'; step: number; steps: number; waitUntil: number | null; startedAt: number | null;
}
export interface HistoryItem { at: number; name: string; by: string; source: RunSource; result: 'done' | 'stopped' | 'failed' | 'skipped'; message: string }

export interface ObsLike {
  readonly state: string;
  request(requestType: string, requestData?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface ActionsDeps {
  log: ScopedLogger;
  journal: (level: 'info' | 'warn' | 'error', type: string, message: string) => void;
  /** Подключение к OBS Studio или Streamlabs Desktop. */
  obs: () => ObsLike | null;
  /** Короткое название выбранной программы ('OBS' или 'Streamlabs'). */
  appShort?: () => string;
  isLive: () => boolean;
  sendChat: (text: string, to: { twitch: boolean; youtube: boolean }) => Promise<{ results: Array<{ platform: string; ok: boolean; error?: string }> }>;
  playMedia: (mediaId: string, percent: number) => { ok: boolean; error?: string };
  load: () => string | null;
  save: (json: string) => void;
}

export const MAX_ACTIONS = 50;
export const MAX_STEPS = 20;
const MAX_QUEUE = 20;
const HISTORY_MAX = 30;
const MAX_WAIT_SEC = 600;
const COLORS = ['violet', 'blue', 'green', 'amber', 'red', 'pink', 'grey'];

interface Held { restore: () => Promise<void>; holders: Set<string>; label: string }

interface Run {
  id: string;
  def: ActionDef;
  ctx: RunContext;
  state: 'queued' | 'running';
  step: number;
  startedAt: number | null;
  waitUntil: number | null;
  wake: (() => void) | null;
  timer: NodeJS.Timeout | null;
  aborted: boolean;
  /** Ключи, которые держит это действие (в порядке изменения). */
  keys: string[];
  /** Кнопка стримера — выполняется сразу, а не в очереди зрителей. */
  direct: boolean;
}

/** Ник и текст зрителя в тексте шага. */
function fill(text: string, ctx: RunContext): string {
  return text.replaceAll('{user}', ctx.by).replaceAll('{input}', ctx.input ?? '').replaceAll('{reward}', ctx.reward ?? '').trim();
}

/** Подходит ли зритель под «кто может» (значки чата Twitch и YouTube). */
export function allowed(who: Who, badges: string[]): boolean {
  const has = (...b: string[]) => b.some((x) => badges.includes(x));
  if (who === 'all') return true;
  if (who === 'me') return has('broadcaster');
  if (who === 'vip') return has('broadcaster', 'moderator', 'vip');
  return has('broadcaster', 'moderator', 'vip', 'subscriber', 'member');
}

const str = (v: unknown, max: number): string => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v: unknown, min: number, max: number, def: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
};

/** Шаг из панели → проверенный шаг (ошибка — понятным текстом). */
export function cleanStep(raw: unknown): ActionStep {
  const r = (raw ?? {}) as Record<string, unknown>;
  const type = String(r.type) as StepType;
  if (!STEP_TYPES.includes(type)) throw new Error('Неизвестный шаг действия');
  const s: ActionStep = { type };
  const need = (k: 'scene' | 'source' | 'filter') => {
    const v = str(r[k], 256);
    const l = STEP_LABELS[type];
    if (!v) throw new Error(k === 'scene' ? `Шаг «${l}»: выберите сцену` : k === 'source' ? `Шаг «${l}»: выберите источник` : `Шаг «${l}»: выберите фильтр`);
    s[k] = v;
  };
  switch (type) {
    case 'scene': need('scene'); break;
    case 'show': case 'hide': need('scene'); need('source'); break;
    case 'transform': need('scene'); need('source'); s.mode = r.mode === 'mirror_h' || r.mode === 'mirror_v' ? r.mode : 'flip'; break;
    case 'filter_on': case 'filter_off': need('source'); need('filter'); break;
    case 'mute': case 'unmute': case 'media_restart': need('source'); break;
    case 'volume': need('source'); s.percent = Math.round(num(r.percent, 0, 100, 50)); break;
    case 'text': need('source'); s.text = str(r.text, 300); break;
    case 'chat': {
      s.text = str(r.text, 200);
      if (!s.text) throw new Error('Шаг «Сообщение в чат»: напишите текст');
      // Сообщение бота не должно запускать команды (свои и чужих ботов).
      if (s.text.startsWith('!')) throw new Error('Шаг «Сообщение в чат»: текст не может начинаться с «!»');
      s.to = r.to === 'youtube' || r.to === 'all' ? r.to : 'twitch';
      break;
    }
    case 'sound': {
      const id = str(r.mediaId, 64);
      if (!id) throw new Error('Шаг «Звук бота»: выберите файл');
      s.mediaId = id;
      s.percent = Math.round(num(r.percent, 0, 100, 100));
      break;
    }
    case 'wait': s.seconds = Math.round(num(r.seconds, 0.1, MAX_WAIT_SEC, 5) * 10) / 10; break;
    case 'replay': break;
  }
  return s;
}

/** Названия шагов — для журнала и ошибок (в панели — свои подписи с переводом). */
export const STEP_LABELS: Record<StepType, string> = {
  scene: 'Сменить сцену', show: 'Показать источник', hide: 'Скрыть источник', transform: 'Перевернуть или отразить источник', filter_on: 'Включить фильтр', filter_off: 'Выключить фильтр',
  mute: 'Выключить звук', unmute: 'Включить звук', volume: 'Громкость', text: 'Сменить текст', media_restart: 'Видео-источник с начала',
  chat: 'Сообщение в чат', sound: 'Звук бота', replay: 'Сохранить повтор', wait: 'Подождать',
};

function cleanCommand(v: unknown): string {
  let c = str(v, 30).split(' ')[0].toLowerCase();
  if (!c) return '';
  if (!c.startsWith('!')) c = '!' + c;
  if (c.length < 2) return '';
  return c;
}

function defaults(id: string, name: string): ActionDef {
  return {
    id, name, enabled: true, color: 'violet', steps: [], revert: true, rewardId: '', rewardWhen: 'after',
    commandOn: false, command: '', who: 'vip', button: true, onlyLive: true, busy: 'queue', cooldownSec: 60,
  };
}

/** Действие из панели или из базы → проверенное (неизвестные поля отбрасываются). */
export function cleanAction(raw: unknown, base: ActionDef): ActionDef {
  const r = (raw ?? {}) as Record<string, unknown>;
  const a: ActionDef = { ...base, steps: [...base.steps] };
  if (r.name !== undefined) { a.name = str(r.name, 40); if (!a.name) throw new Error('Введите название действия'); }
  if (r.enabled !== undefined) a.enabled = Boolean(r.enabled);
  if (r.color !== undefined) a.color = COLORS.includes(String(r.color)) ? String(r.color) : 'violet';
  if (r.steps !== undefined) {
    if (!Array.isArray(r.steps)) throw new Error('Неверный список шагов');
    if (r.steps.length > MAX_STEPS) throw new Error(`Шагов не больше ${MAX_STEPS}`);
    a.steps = r.steps.map(cleanStep);
  }
  if (r.revert !== undefined) a.revert = Boolean(r.revert);
  if (r.rewardId !== undefined) a.rewardId = str(r.rewardId, 64);
  if (r.rewardWhen !== undefined) a.rewardWhen = r.rewardWhen === 'now' ? 'now' : 'after';
  if (r.commandOn !== undefined) a.commandOn = Boolean(r.commandOn);
  if (r.command !== undefined) a.command = cleanCommand(r.command);
  if (r.who !== undefined) a.who = (['all', 'subs', 'vip', 'me'] as const).includes(r.who as Who) ? (r.who as Who) : 'vip';
  if (r.button !== undefined) a.button = Boolean(r.button);
  if (r.onlyLive !== undefined) a.onlyLive = Boolean(r.onlyLive);
  if (r.busy !== undefined) a.busy = (['queue', 'extend', 'skip'] as const).includes(r.busy as Busy) ? (r.busy as Busy) : 'queue';
  if (r.cooldownSec !== undefined) a.cooldownSec = Math.round(num(r.cooldownSec, 0, 3600, 60));
  if (a.commandOn && !a.command) throw new Error('Введите команду, например «!флип»');
  return a;
}

function cleanSafety(raw: unknown, base: ActionsSafety): ActionsSafety {
  const r = (raw ?? {}) as Record<string, unknown>;
  const s = { ...base, protectedScenes: [...base.protectedScenes] };
  if (r.protectedScenes !== undefined) {
    if (!Array.isArray(r.protectedScenes)) throw new Error('Неверный список сцен');
    s.protectedScenes = [...new Set(r.protectedScenes.map((x) => str(x, 256)).filter(Boolean))].slice(0, 20);
  }
  if (r.autoRevertMin !== undefined) s.autoRevertMin = Math.round(num(r.autoRevertMin, 0, 120, 10));
  return s;
}

export class Actions extends EventEmitter {
  private d: ActionsDeps;
  private list: ActionDef[] = [];
  private safety: ActionsSafety = { protectedScenes: [], autoRevertMin: 10 };
  private runs: Run[] = [];
  private held = new Map<string, Held>();
  private lastRun = new Map<string, number>();
  private history: HistoryItem[] = [];
  /** Действия зрителей без возврата: через N минут вернуть изменения (id запуска → таймер). */
  private lingering = new Map<string, { run: Run; timer: NodeJS.Timeout }>();
  private emitTimer: NodeJS.Timeout | null = null;

  constructor(deps: ActionsDeps) {
    super();
    this.d = deps;
    try {
      const j = JSON.parse(deps.load() ?? 'null') as { list?: unknown[]; safety?: unknown } | null;
      if (j && Array.isArray(j.list)) {
        for (const x of j.list.slice(0, MAX_ACTIONS)) {
          const id = String((x as { id?: unknown })?.id ?? '');
          if (!id) continue;
          try { this.list.push(cleanAction(x, defaults(id, 'Действие'))); } catch (e) { deps.log.warn(`Действие ${id} не загружено: ${(e as Error).message}`); }
        }
      }
      if (j?.safety) this.safety = cleanSafety(j.safety, this.safety);
    } catch { /* повреждённая запись — начинаем с пустого списка */ }
  }

  // ---------------- список ----------------

  all(): ActionDef[] { return this.list.map((a) => ({ ...a, steps: a.steps.map((s) => ({ ...s })) })); }
  get(id: string): ActionDef | undefined { return this.list.find((a) => a.id === id); }
  getSafety(): ActionsSafety { return { ...this.safety, protectedScenes: [...this.safety.protectedScenes] }; }

  /** Нужен ли OBS постоянно: есть включённые действия с шагами OBS. */
  needsObs(): boolean { return this.list.some((a) => a.enabled && a.steps.some((s) => OBS_STEPS.has(s.type))); }

  create(raw: unknown): ActionDef {
    if (this.list.length >= MAX_ACTIONS) throw new Error(`Действий не больше ${MAX_ACTIONS}`);
    const name = str((raw as { name?: unknown } | null)?.name, 40) || 'Новое действие';
    const a = cleanAction(raw, defaults(crypto.randomUUID().slice(0, 8), name));
    this.checkUnique(a);
    this.list.push(a);
    this.persist();
    return { ...a };
  }

  update(id: string, raw: unknown): ActionDef {
    const i = this.list.findIndex((a) => a.id === id);
    if (i < 0) throw new Error('Действие не найдено');
    const a = cleanAction(raw, this.list[i]);
    this.checkUnique(a);
    this.list[i] = a;
    this.persist();
    return { ...a };
  }

  remove(id: string): boolean {
    const n = this.list.length;
    this.list = this.list.filter((a) => a.id !== id);
    if (n === this.list.length) return false;
    for (const r of this.runs) if (r.def.id === id && r.state === 'queued') r.aborted = true;
    this.runs = this.runs.filter((r) => !(r.def.id === id && r.state === 'queued'));
    this.persist();
    return true;
  }

  setSafety(raw: unknown): ActionsSafety {
    this.safety = cleanSafety(raw, this.safety);
    this.persist();
    return this.getSafety();
  }

  /** Привязать действие к награде (у награды — одно действие). actionId null — отвязать. */
  setRewardAction(rewardId: string, actionId: string | null, when?: 'now' | 'after'): void {
    if (actionId && !this.get(actionId)) throw new Error('Действие не найдено');
    for (const a of this.list) {
      if (a.rewardId === rewardId && a.id !== actionId) a.rewardId = '';
      if (actionId && a.id === actionId) { a.rewardId = rewardId; if (when) a.rewardWhen = when; }
    }
    this.persist();
  }

  /** Действие награды (включённое). */
  forReward(rewardId: string): { id: string; when: 'now' | 'after'; name: string } | null {
    const a = this.list.find((x) => x.rewardId === rewardId && x.enabled);
    return a ? { id: a.id, when: a.rewardWhen, name: a.name } : null;
  }

  private checkUnique(a: ActionDef): void {
    if (a.commandOn && this.list.some((x) => x.id !== a.id && x.commandOn && x.command === a.command)) throw new Error(`Команда ${a.command} уже есть у другого действия`);
  }

  private persist(): void {
    this.d.save(JSON.stringify({ list: this.list, safety: this.safety }));
    this.changed();
  }

  // ---------------- состояние для панели ----------------

  private changed(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => { this.emitTimer = null; this.emit('change'); }, 50);
    this.emitTimer.unref();
  }

  runsView(): RunView[] {
    return this.runs.map((r) => ({
      id: r.id, actionId: r.def.id, name: r.def.name, color: r.def.color, by: r.ctx.by, source: r.ctx.source, state: r.state,
      step: r.step, steps: r.def.steps.length, waitUntil: r.waitUntil, startedAt: r.startedAt,
    }));
  }

  historyView(): HistoryItem[] { return this.history.map((h) => ({ ...h })); }

  private note(run: Run, result: HistoryItem['result'], message = ''): void {
    this.history.unshift({ at: Date.now(), name: run.def.name, by: run.ctx.by, source: run.ctx.source, result, message });
    if (this.history.length > HISTORY_MAX) this.history.length = HISTORY_MAX;
  }

  // ---------------- запуск ----------------

  /**
   * Запустить действие. Награды и команды — в общую очередь зрителей, кнопки стримера и тест — сразу.
   * Ошибка — понятным текстом (у награды бота баллы тогда возвращаются).
   */
  trigger(id: string, ctx: RunContext): { ok: true; queued: boolean; extended?: boolean } | { ok: false; error: string } {
    const def = this.get(id);
    if (!def) return { ok: false, error: 'Действие не найдено' };
    const viewer = ctx.source === 'reward' || ctx.source === 'command';
    if (!def.enabled && ctx.source !== 'test') return { ok: false, error: `Действие «${def.name}» выключено` };
    if (!def.steps.length) return { ok: false, error: `У действия «${def.name}» нет шагов` };
    if (def.steps.some((s) => OBS_STEPS.has(s.type))) {
      const obs = this.d.obs();
      if (!obs) return { ok: false, error: 'Действия в OBS работают только с OBS Studio' };
      if (obs.state !== 'ok') return { ok: false, error: this.appLabel() === 'Streamlabs' ? 'Нет связи со Streamlabs' : 'Нет связи с OBS' };
    }
    if (viewer && def.onlyLive && !this.d.isLive()) return { ok: false, error: `Действие «${def.name}» работает только в эфире` };

    const mine = this.runs.filter((r) => r.def.id === id && !r.direct);
    if (viewer && mine.length) {
      if (def.busy === 'skip') return { ok: false, error: `Действие «${def.name}» уже идёт` };
      if (def.busy === 'extend') {
        const cur = mine.find((r) => r.state === 'running' && r.waitUntil);
        if (cur) { this.extend(cur); return { ok: true, queued: false, extended: true }; }
      }
    }
    if (viewer && this.runs.filter((r) => r.state === 'queued').length >= MAX_QUEUE) return { ok: false, error: 'Очередь действий переполнена' };

    const run: Run = {
      id: crypto.randomUUID().slice(0, 8), def: { ...def, steps: def.steps.map((s) => ({ ...s })) }, ctx, state: 'queued', step: 0,
      startedAt: null, waitUntil: null, wake: null, timer: null, aborted: false, keys: [], direct: !viewer,
    };
    this.runs.push(run);
    if (run.direct) void this.execute(run);
    else this.pump();
    this.changed();
    return { ok: true, queued: !run.direct && run.state === 'queued' };
  }

  /** Команда в чате: «!флип» и т. п. Повторы, чужие права и перезарядка — молча (зрители пишут часто). */
  onChat(m: ChatMessage): void {
    if (m.history || m.kind !== 'msg') return;
    const text = m.text.trim();
    if (!text.startsWith('!')) return;
    const [first, ...rest] = text.split(/\s+/);
    const cmd = first.toLowerCase();
    const def = this.list.find((a) => a.commandOn && a.enabled && a.command === cmd);
    if (!def) return;
    if (!allowed(def.who, m.badges)) return;
    const now = Date.now();
    const last = this.lastRun.get(def.id) ?? 0;
    const owner = m.badges.includes('broadcaster');
    if (!owner && def.cooldownSec > 0 && now - last < def.cooldownSec * 1000) {
      this.d.log.debug(`Команда ${cmd} от ${m.user}: перезарядка`);
      return;
    }
    const r = this.trigger(def.id, { source: 'command', by: m.user, input: rest.join(' ') });
    if (r.ok) this.lastRun.set(def.id, now);
    else this.d.log.info(`Команда ${cmd} от ${m.user}: ${r.error}`);
  }

  private pump(): void {
    if (this.runs.some((r) => !r.direct && r.state === 'running')) return;
    const next = this.runs.find((r) => !r.direct && r.state === 'queued');
    if (next) void this.execute(next);
  }

  private extend(run: Run): void {
    const wait = run.def.steps[run.step];
    if (!wait || wait.type !== 'wait' || !run.waitUntil) return;
    run.waitUntil = Date.now() + (wait.seconds ?? 0) * 1000;
    this.armWait(run);
    this.changed();
  }

  private armWait(run: Run): void {
    if (run.timer) clearTimeout(run.timer);
    const ms = Math.max(0, (run.waitUntil ?? 0) - Date.now());
    run.timer = setTimeout(() => { run.timer = null; const w = run.wake; run.wake = null; w?.(); }, ms);
  }

  private sleep(run: Run, seconds: number): Promise<void> {
    return new Promise((resolve) => {
      run.wake = resolve;
      run.waitUntil = Date.now() + seconds * 1000;
      this.armWait(run);
      this.changed();
    });
  }

  private async execute(run: Run): Promise<void> {
    run.state = 'running';
    run.startedAt = Date.now();
    this.lastRun.set(run.def.id, run.startedAt);
    this.changed();
    const who = run.ctx.source === 'test' ? 'тест' : run.ctx.source === 'button' ? 'кнопка' : run.ctx.by;
    let error = '';
    try {
      for (let i = 0; i < run.def.steps.length; i++) {
        if (run.aborted) break;
        run.step = i;
        run.waitUntil = null;
        this.changed();
        const step = run.def.steps[i];
        try {
          await this.apply(run, step);
        } catch (e) {
          throw new Error(`шаг ${i + 1} «${STEP_LABELS[step.type]}»: ${(e as Error).message}`);
        }
      }
    } catch (e) {
      error = (e as Error).message;
    }
    run.waitUntil = null;
    const viewer = run.ctx.source === 'reward' || run.ctx.source === 'command';
    if (run.def.revert || run.aborted || error) await this.revert(run);
    else if (viewer && this.safety.autoRevertMin > 0 && run.keys.length) {
      // Без возврата зрители не должны оставить экран перевёрнутым до конца стрима.
      const timer = setTimeout(() => { this.lingering.delete(run.id); void this.revert(run).then(() => this.changed()); }, this.safety.autoRevertMin * 60_000);
      timer.unref();
      this.lingering.set(run.id, { run, timer });
    } else this.release(run);
    this.runs = this.runs.filter((r) => r !== run);
    if (error) {
      this.note(run, 'failed', error);
      this.d.journal('error', 'action', `Действие «${run.def.name}» (${who}): ${error}`);
    } else if (run.aborted) {
      this.note(run, 'stopped');
      this.d.journal('info', 'action', `Действие «${run.def.name}» остановлено — всё вернули как было`);
    } else {
      this.note(run, 'done');
      this.d.journal('info', 'action', `Действие «${run.def.name}» (${who})`);
    }
    this.changed();
    if (!run.direct) this.pump();
  }

  /** Запомнить исходное значение ключа (если его ещё никто не держит) и отметить, что ключ держит это действие. */
  private async hold(run: Run, key: string, label: string, capture: () => Promise<() => Promise<void>>): Promise<void> {
    let h = this.held.get(key);
    if (!h) {
      const restore = await capture();
      h = { restore, holders: new Set(), label };
      this.held.set(key, h);
    }
    h.holders.add(run.id);
    if (!run.keys.includes(key)) run.keys.push(key);
  }

  /** Вернуть всё, что держит действие (в обратном порядке). */
  private async revert(run: Run): Promise<void> {
    for (const key of [...run.keys].reverse()) {
      const h = this.held.get(key);
      if (!h) continue;
      h.holders.delete(run.id);
      if (h.holders.size) continue;
      this.held.delete(key);
      try { await h.restore(); } catch (e) {
        this.d.journal('warn', 'action', `Не удалось вернуть ${h.label}: ${(e as Error).message}`);
      }
    }
    run.keys = [];
  }

  /** Действие без возврата: изменения остаются, исходные значения забываем. */
  private release(run: Run): void {
    for (const key of run.keys) {
      const h = this.held.get(key);
      if (!h) continue;
      h.holders.delete(run.id);
      if (!h.holders.size) this.held.delete(key);
    }
    run.keys = [];
  }

  private appLabel(): string { return this.d.appShort?.() || 'OBS'; }

  private obs(): ObsLike {
    const o = this.d.obs();
    if (!o) throw new Error('нужен OBS Studio');
    if (o.state !== 'ok') throw new Error(this.appLabel() === 'Streamlabs' ? 'нет связи со Streamlabs' : 'нет связи с OBS');
    return o;
  }

  private async apply(run: Run, step: ActionStep): Promise<void> {
    const viewer = run.ctx.source === 'reward' || run.ctx.source === 'command';
    switch (step.type) {
      case 'wait':
        await this.sleep(run, step.seconds ?? 0);
        return;
      case 'chat': {
        const text = fill(step.text ?? '', run.ctx);
        if (!text) return;
        const r = await this.d.sendChat(text, { twitch: step.to !== 'youtube', youtube: step.to !== 'twitch' });
        const bad = r.results.filter((x) => !x.ok);
        if (bad.length && bad.length === r.results.length) throw new Error(bad.map((x) => x.error).join('; '));
        return;
      }
      case 'sound': {
        const r = this.d.playMedia(step.mediaId ?? '', step.percent ?? 100);
        if (!r.ok) throw new Error(r.error ?? 'звук не воспроизведён');
        return;
      }
      default: break;
    }
    const obs = this.obs();
    const src = step.source ?? '';
    switch (step.type) {
      case 'scene': {
        const cur = await obs.request('GetCurrentProgramScene');
        const curName = String(cur.currentProgramSceneName ?? cur.sceneName ?? '');
        if (viewer && this.safety.protectedScenes.includes(curName)) {
          this.d.journal('info', 'action', `«${run.def.name}»: сцена не сменена — сейчас защищённая сцена «${curName}»`);
          return;
        }
        const target = step.scene ?? '';
        await this.hold(run, 'scene', `сцену «${curName}»`, async () => async () => {
          // Стример сам переключил сцену — не уводим его обратно.
          const now = await obs.request('GetCurrentProgramScene');
          if (String(now.currentProgramSceneName ?? now.sceneName ?? '') === target) await obs.request('SetCurrentProgramScene', { sceneName: curName });
        });
        await obs.request('SetCurrentProgramScene', { sceneName: target });
        return;
      }
      case 'show': case 'hide': {
        const sceneName = step.scene ?? '';
        const idr = await obs.request('GetSceneItemId', { sceneName, sourceName: src });
        const sceneItemId = Number(idr.sceneItemId);
        await this.hold(run, `item:${sceneName}\u0000${src}`, `источник «${src}»`, async () => {
          const was = Boolean((await obs.request('GetSceneItemEnabled', { sceneName, sceneItemId })).sceneItemEnabled);
          return async () => { await obs.request('SetSceneItemEnabled', { sceneName, sceneItemId, sceneItemEnabled: was }); };
        });
        await obs.request('SetSceneItemEnabled', { sceneName, sceneItemId, sceneItemEnabled: step.type === 'show' });
        return;
      }
      case 'transform': {
        const sceneName = step.scene ?? '';
        const sceneItemId = Number((await obs.request('GetSceneItemId', { sceneName, sourceName: src })).sceneItemId);
        const cur = ((await obs.request('GetSceneItemTransform', { sceneName, sceneItemId })).sceneItemTransform ?? {}) as Record<string, unknown>;
        await this.hold(run, `xf:${sceneName}\u0000${src}`, `положение «${src}»`, async () => {
          const was = { positionX: Number(cur.positionX) || 0, positionY: Number(cur.positionY) || 0, rotation: Number(cur.rotation) || 0, scaleX: Number(cur.scaleX ?? 1), scaleY: Number(cur.scaleY ?? 1) };
          return async () => { await obs.request('SetSceneItemTransform', { sceneName, sceneItemId, sceneItemTransform: was }); };
        });
        await obs.request('SetSceneItemTransform', { sceneName, sceneItemId, sceneItemTransform: flipTransform(cur, step.mode ?? 'flip') });
        return;
      }
      case 'filter_on': case 'filter_off': {
        const filterName = step.filter ?? '';
        await this.hold(run, `filter:${src}\u0000${filterName}`, `фильтр «${filterName}»`, async () => {
          const was = Boolean((await obs.request('GetSourceFilter', { sourceName: src, filterName })).filterEnabled);
          return async () => { await obs.request('SetSourceFilterEnabled', { sourceName: src, filterName, filterEnabled: was }); };
        });
        await obs.request('SetSourceFilterEnabled', { sourceName: src, filterName, filterEnabled: step.type === 'filter_on' });
        return;
      }
      case 'mute': case 'unmute': {
        await this.hold(run, `mute:${src}`, `звук «${src}»`, async () => {
          const was = Boolean((await obs.request('GetInputMute', { inputName: src })).inputMuted);
          return async () => { await obs.request('SetInputMute', { inputName: src, inputMuted: was }); };
        });
        await obs.request('SetInputMute', { inputName: src, inputMuted: step.type === 'mute' });
        return;
      }
      case 'volume': {
        await this.hold(run, `vol:${src}`, `громкость «${src}»`, async () => {
          const was = Number((await obs.request('GetInputVolume', { inputName: src })).inputVolumeMul ?? 1);
          return async () => { await obs.request('SetInputVolume', { inputName: src, inputVolumeMul: was }); };
        });
        await obs.request('SetInputVolume', { inputName: src, inputVolumeMul: (step.percent ?? 100) / 100 });
        return;
      }
      case 'text': {
        await this.hold(run, `text:${src}`, `текст «${src}»`, async () => {
          const was = String(((await obs.request('GetInputSettings', { inputName: src })).inputSettings as { text?: unknown } | undefined)?.text ?? '');
          return async () => { await obs.request('SetInputSettings', { inputName: src, inputSettings: { text: was } }); };
        });
        await obs.request('SetInputSettings', { inputName: src, inputSettings: { text: fill(step.text ?? '', run.ctx) } });
        return;
      }
      case 'media_restart':
        await obs.request('TriggerMediaInputAction', { inputName: src, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' });
        return;
      case 'replay':
        try { await obs.request('SaveReplayBuffer'); } catch (e) {
          const msg = this.appLabel() === 'Streamlabs'
            ? 'в Streamlabs не запущен «Буфер повтора» (Replay Buffer)'
            : 'в OBS не запущен «Буфер повтора» (Replay Buffer)';
          throw new Error(/not active|не активен|604|501/i.test((e as Error).message) ? msg : (e as Error).message);
        }
        return;
      default: break;
    }
  }

  // ---------------- остановка ----------------

  /** Остановить одно действие (идущее — с возвратом, ждущее — убрать из очереди). */
  stop(runId: string): boolean {
    const run = this.runs.find((r) => r.id === runId);
    if (!run) return false;
    if (run.state === 'queued') {
      this.runs = this.runs.filter((r) => r !== run);
      this.note(run, 'skipped', 'убрано из очереди');
      this.changed();
      return true;
    }
    this.abort(run);
    return true;
  }

  private abort(run: Run): void {
    run.aborted = true;
    if (run.timer) { clearTimeout(run.timer); run.timer = null; }
    const w = run.wake; run.wake = null; w?.();
  }

  /** «Стоп — вернуть всё»: очередь очищается, идущие действия останавливаются, все изменения возвращаются. */
  async stopAll(): Promise<number> {
    const queued = this.runs.filter((r) => r.state === 'queued');
    for (const r of queued) this.note(r, 'skipped', 'очередь очищена');
    this.runs = this.runs.filter((r) => r.state !== 'queued');
    const running = [...this.runs];
    for (const r of running) this.abort(r);
    // Дождаться, пока идущие действия вернут своё (шаг OBS может ещё выполняться).
    const until = Date.now() + 5000;
    while (this.runs.length && Date.now() < until) await new Promise((res) => setTimeout(res, 20));
    for (const { run, timer } of this.lingering.values()) { clearTimeout(timer); await this.revert(run); }
    this.lingering.clear();
    // Всё, что осталось (например, оборвалась связь посреди шага), — тоже вернуть.
    for (const [key, h] of [...this.held]) {
      this.held.delete(key);
      try { await h.restore(); } catch (e) { this.d.journal('warn', 'action', `Не удалось вернуть ${h.label}: ${(e as Error).message}`); }
    }
    this.changed();
    return queued.length + running.length;
  }

  /** Есть что останавливать (идущие, ждущие или отложенный возврат). */
  get busy(): boolean { return this.runs.length > 0 || this.lingering.size > 0 || this.held.size > 0; }
}

/**
 * Новое положение источника: повернуть на 180° или отразить так, чтобы центр источника остался на месте
 * (как «Преобразовать» → «Отразить» в OBS). Учитывается точка привязки (alignment) и рамка (bounds).
 */
export function flipTransform(t: Record<string, unknown>, mode: FlipMode): { positionX: number; positionY: number; rotation: number; scaleX: number; scaleY: number } {
  const n = (k: string, d = 0) => { const v = Number(t[k]); return Number.isFinite(v) ? v : d; };
  const sx = n('scaleX', 1) || 1, sy = n('scaleY', 1) || 1, rot = n('rotation');
  const align = n('alignment', 5);
  const bounds = String(t.boundsType ?? 'OBS_BOUNDS_NONE') !== 'OBS_BOUNDS_NONE';
  const w = bounds ? n('boundsWidth') : n('sourceWidth');
  const h = bounds ? n('boundsHeight') : n('sourceHeight');
  // Точка привязки внутри источника (OBS_ALIGN_LEFT 1, RIGHT 2, TOP 4, BOTTOM 8; 0 — центр).
  const ax = align & 1 ? 0 : align & 2 ? w : w / 2;
  const ay = align & 4 ? 0 : align & 8 ? h : h / 2;
  const kx = bounds ? 1 : sx, ky = bounds ? 1 : sy;
  const rad = (rot * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const turn = (x: number, y: number): [number, number] => [x * cos - y * sin, x * sin + y * cos];
  // Вектор от точки привязки до центра источника на экране.
  const [vx, vy] = turn(kx * (w / 2 - ax), ky * (h / 2 - ay));
  const px = n('positionX'), py = n('positionY');
  const cx = px + vx, cy = py + vy;
  const out = { positionX: px, positionY: py, rotation: rot, scaleX: sx, scaleY: sy };
  if (mode === 'flip') {
    out.rotation = (rot + 180) % 360;
    out.positionX = px + 2 * vx;
    out.positionY = py + 2 * vy;
  } else {
    if (mode === 'mirror_h') out.scaleX = -sx; else out.scaleY = -sy;
    if (!bounds) {
      const [wx, wy] = turn((mode === 'mirror_h' ? -kx : kx) * (w / 2 - ax), (mode === 'mirror_v' ? -ky : ky) * (h / 2 - ay));
      out.positionX = cx - wx;
      out.positionY = cy - wy;
    }
  }
  const r3 = (x: number) => Math.round(x * 1000) / 1000 || 0; // без «−0»
  return { positionX: r3(out.positionX), positionY: r3(out.positionY), rotation: r3(out.rotation), scaleX: r3(out.scaleX), scaleY: r3(out.scaleY) };
}

/** Сцены, источники и фильтры OBS — для выпадающих списков в панели. */

export interface ObsInventory {
  scenes: Array<{ name: string; items: Array<{ source: string; group: boolean; kind: string }> }>;
  inputs: Array<{ name: string; kind: string; text: boolean; media: boolean; audio: boolean }>;
  filters: Record<string, string[]>;
}

const TEXT_KINDS = /^text_(gdiplus|ft2_source)/;
const MEDIA_KINDS = new Set(['ffmpeg_source', 'vlc_source']);

export async function obsInventory(obs: ObsLike): Promise<ObsInventory> {
  const sl = await obs.request('GetSceneList');
  // OBS отдаёт сцены снизу вверх — в панели показываем как в OBS (сверху вниз).
  const sceneNames = ((sl.scenes as Array<{ sceneName?: string }>) ?? []).map((s) => String(s.sceneName ?? '')).filter(Boolean).reverse();
  const scenes: ObsInventory['scenes'] = [];
  for (const name of sceneNames) {
    const r = await obs.request('GetSceneItemList', { sceneName: name });
    const items = ((r.sceneItems as Array<{ sourceName?: string; isGroup?: boolean | null; inputKind?: string | null }>) ?? [])
      .map((i) => ({ source: String(i.sourceName ?? ''), group: Boolean(i.isGroup), kind: String(i.inputKind ?? '') })).filter((i) => i.source).reverse();
    scenes.push({ name, items });
  }
  const il = await obs.request('GetInputList');
  const inputs = ((il.inputs as Array<{ inputName?: string; inputKind?: string; unversionedInputKind?: string }>) ?? []).map((i) => {
    const kind = String(i.unversionedInputKind ?? i.inputKind ?? '');
    return { name: String(i.inputName ?? ''), kind, text: TEXT_KINDS.test(kind), media: MEDIA_KINDS.has(kind), audio: /audio|wasapi|coreaudio|pulse|alsa|pipewire|ffmpeg|vlc|browser/.test(kind) };
  }).filter((i) => i.name);
  const filters: Record<string, string[]> = {};
  for (const name of [...new Set([...inputs.map((i) => i.name), ...sceneNames])]) {
    try {
      const fr = await obs.request('GetSourceFilterList', { sourceName: name });
      const list = ((fr.filters as Array<{ filterName?: string }>) ?? []).map((f) => String(f.filterName ?? '')).filter(Boolean);
      if (list.length) filters[name] = list;
    } catch { /* у источника нет фильтров */ }
  }
  return { scenes, inputs, filters };
}
