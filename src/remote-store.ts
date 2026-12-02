type Role = 'owner';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

/**
 * Пульт с телефона: настройки, устройства и их ключи доступа. Хранение — meta 'remote' (JSON, попадает в резервную копию).
 *
 * Ключ устройства — 32 случайных байта (base64url). В базе лежит только его SHA-256: по базе или резервной копии пульт не открыть.
 * Сам ключ виден один раз — в ссылке, которую бот отдаёт панели при создании. Сравнение — crypto.timingSafeEqual.
 */

export interface RemoteDevice { id: string; role: Role; name: string; tokenHash: string; createdAt: number; lastSeenAt: number; lastIp: string }
export interface RemoteSettings {
  wifiOn: boolean;
  /** 'auto' — выбрать один частный IPv4 физического адаптера, иначе — один выбранный адрес IPv4. */
  bindIp: string;
  devices: RemoteDevice[];
}

export const MAX_DEVICES = 20;
const TOUCH_MS = 30_000;

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
export const isIPv4 = (s: unknown): s is string => typeof s === 'string' && IPV4.test(s);

export function defaultRemote(): RemoteSettings {
  return { wifiOn: false, bindIp: 'auto', devices: [] };
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const text = (v: unknown, max: number, d = ''): string => (typeof v === 'string' ? [...v.replace(/[\r\n\t]+/g, ' ').trim()].slice(0, max).join('') : d);
const time = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const HASH = /^[0-9a-f]{64}$/;

/** Настройки из чего угодно (повреждённая запись — значения по умолчанию): чужие поля отбрасываются, всё проверяется. */
export function cleanRemote(raw: unknown): RemoteSettings {
  const r = obj(raw);
  const out = defaultRemote();
  out.wifiOn = r.wifiOn === true;
  out.bindIp = r.bindIp === 'auto' || isIPv4(r.bindIp) ? r.bindIp as string : 'auto';
  const seen = new Set<string>();
  for (const x of Array.isArray(r.devices) ? r.devices : []) {
    const d = obj(x);
    const id = text(d.id, 16);
    if (!id || seen.has(id) || d.role !== 'owner' || typeof d.tokenHash !== 'string' || !HASH.test(d.tokenHash)) continue;
    seen.add(id);
    out.devices.push({ id, role: d.role, name: text(d.name, 40, 'Телефон') || 'Телефон', tokenHash: d.tokenHash, createdAt: time(d.createdAt), lastSeenAt: time(d.lastSeenAt), lastIp: text(d.lastIp, 45) });
    if (out.devices.length >= MAX_DEVICES) break;
  }
  return out;
}

export const hashSecret = (s: string): Buffer => crypto.createHash('sha256').update(s, 'utf8').digest();
const eq = (hex: string, h: Buffer): boolean => { const a = Buffer.from(hex, 'hex'); return a.length === h.length && crypto.timingSafeEqual(a, h); };

export interface RemoteDeps {
  load: () => string | null;
  save: (json: string) => void;
  now?: () => number;
}

/** Событие 'change' — что-то изменилось (настройки, устройства); 'revoked' (deviceId[]) — ключи перестали действовать. */
export class RemoteStore extends EventEmitter {
  private d: RemoteDeps;
  private s: RemoteSettings = defaultRemote();

  constructor(deps: RemoteDeps) {
    super();
    this.d = deps;
    try { this.s = cleanRemote(JSON.parse(deps.load() ?? 'null')); } catch { /* повреждённая запись — всё выключено */ }
  }

  private now(): number { return this.d.now ? this.d.now() : Date.now(); }
  private persist(): void { this.d.save(JSON.stringify(this.s)); this.emit('change'); }

  get wifiOn(): boolean { return this.s.wifiOn; }
  get bindIp(): string { return this.s.bindIp; }

  /** Для панели: без хешей ключей. */
  view() {
    return {
      wifiOn: this.s.wifiOn, bindIp: this.s.bindIp,
      devices: this.s.devices.map((d) => ({ id: d.id, role: d.role, name: d.name, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, lastIp: d.lastIp })),
    };
  }

  /** Частичные настройки: wifiOn, bindIp. Устройства — только своими методами. */
  setConfig(patch: { wifiOn?: unknown; bindIp?: unknown }): void {
    if (patch.wifiOn !== undefined) {
      if (typeof patch.wifiOn !== 'boolean') throw new Error('Неверное значение: wifiOn');
      this.s.wifiOn = patch.wifiOn;
    }
    if (patch.bindIp !== undefined) {
      if (patch.bindIp !== 'auto' && !isIPv4(patch.bindIp)) throw new Error('Неверный сетевой адрес');
      this.s.bindIp = patch.bindIp as string;
    }
    this.persist();
  }

  // ---------------- устройства ----------------

  /**
   * Новый ключ устройства. Ссылка владельца заменяет прежнюю («Новая ссылка»): старый телефон перестаёт работать.
   * Возвращает ключ — единственный раз; в базе остаётся только его хеш.
   */
  createDevice(role: Role, name?: string): { device: { id: string; role: Role; name: string }; token: string; replaced: string[] } {
    if (role !== 'owner') throw new Error('Неизвестная роль');
    const replaced: string[] = [];
    if (role === 'owner') {
      for (const d of this.s.devices.filter((x) => x.role === 'owner')) replaced.push(d.id);
      this.s.devices = this.s.devices.filter((x) => x.role !== 'owner');
    }
    if (this.s.devices.length >= MAX_DEVICES) throw new Error('Слишком много устройств: отключите ненужные');
    const token = crypto.randomBytes(32).toString('base64url');
    const nm = text(name, 40) || 'Телефон стримера';
    const now = this.now();
    const dev: RemoteDevice = { id: crypto.randomUUID().slice(0, 8), role, name: nm, tokenHash: hashSecret(token).toString('hex'), createdAt: now, lastSeenAt: 0, lastIp: '' };
    this.s.devices.push(dev);
    this.persist();
    if (replaced.length) this.emit('revoked', replaced);
    return { device: { id: dev.id, role, name: nm }, token, replaced };
  }

  /** Найти устройство по ключу (null — ключа нет). Время и адрес последнего входа сохраняются не чаще раза в 30 с. */
  authenticate(token: unknown, ip = ''): { id: string; role: Role; name: string } | null {
    if (typeof token !== 'string' || token.length < 20 || token.length > 128) return null;
    const h = hashSecret(token);
    let found: RemoteDevice | null = null;
    for (const d of this.s.devices) if (eq(d.tokenHash, h)) found = d; // без раннего выхода: время не зависит от того, какое устройство подошло
    if (!found) return null;
    const now = this.now();
    if (now - found.lastSeenAt >= TOUCH_MS || (ip && found.lastIp !== ip)) {
      found.lastSeenAt = now; found.lastIp = ip.slice(0, 45);
      this.persist();
    }
    return { id: found.id, role: found.role, name: found.name };
  }

  revokeDevice(id: string): boolean {
    const n = this.s.devices.length;
    this.s.devices = this.s.devices.filter((d) => d.id !== id);
    if (this.s.devices.length === n) return false;
    this.persist();
    this.emit('revoked', [id]);
    return true;
  }
}
