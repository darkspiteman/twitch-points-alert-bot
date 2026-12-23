import { EventEmitter } from 'node:events';
import type { ChatPart } from './chat.ts';
import type { ScopedLogger } from './logger.ts';

export type EmoteProvider = '7tv' | 'bttv' | 'ffz';

export interface EmoteEntry {
  code: string;
  url: string;
  provider: EmoteProvider;
  scope: 'global' | 'channel';
}

export interface EmoteFlags {
  sevenTv: boolean;
  bttv: boolean;
  ffz: boolean;
}

export interface EmoteCatalogStatus {
  loading: boolean;
  lastUpdated: number;
  userId: string;
  counts: { sevenTv: number; bttv: number; ffz: number; total: number };
  errors: Partial<Record<EmoteProvider, string>>;
}

export interface EmoteCatalogOptions {
  log: ScopedLogger;
  fetchFn?: typeof fetch;
  bases?: { sevenTv?: string; bttv?: string; ffz?: string };
  refreshMs?: number;
}

const DEFAULT_BASES = {
  sevenTv: 'https://7tv.io/v3',
  bttv: 'https://api.betterttv.net/3/cached',
  ffz: 'https://api.frankerfacez.com/v1',
};

const VALID_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function sevenTvUrl(id: string): string | null {
  return VALID_ID.test(id) ? `https://cdn.7tv.app/emote/${encodeURIComponent(id)}/2x.webp` : null;
}

export function bttvUrl(id: string): string | null {
  return VALID_ID.test(id) ? `https://cdn.betterttv.net/emote/${encodeURIComponent(id)}/2x` : null;
}

export function ffzUrl(id: string | number, urls?: Record<string, string>): string | null {
  const sid = String(id ?? '');
  if (!/^\d{1,16}$/.test(sid)) return null;
  const scale = urls && (urls['2'] || urls['4']) ? '2' : '1';
  return `https://cdn.frankerfacez.com/emote/${sid}/${scale}`;
}

/**
 * Подменяет коды сторонних смайлов (7TV / BTTV / FFZ) на картинки в текстовых фрагментах сообщения.
 * Родные смайлы Twitch/Kick/VK (где уже задано p.e) не затрагиваются.
 */
export function applyEmotesToParts(parts: ChatPart[], lookup: ReadonlyMap<string, EmoteEntry>): ChatPart[] {
  if (!parts.length || !lookup.size) return parts;
  let changed = false;
  const out: ChatPart[] = [];
  const pushText = (t: string) => {
    if (!t) return;
    const prev = out[out.length - 1];
    if (prev && !prev.e) prev.t += t;
    else out.push({ t });
  };
  for (const p of parts) {
    if (p.e || !p.t) {
      out.push(p);
      continue;
    }
    const tokens = p.t.split(/(\s+)/);
    for (const tok of tokens) {
      if (!tok) continue;
      const hit = lookup.get(tok);
      if (hit) {
        out.push({ t: tok, e: hit.url });
        changed = true;
      } else {
        pushText(tok);
      }
    }
  }
  return changed ? out : parts;
}

/**
 * Локальный каталог сторонних смайлов (7TV, BetterTTV, FrankerFaceZ).
 * Загружает глобальные и канальные наборы напрямую с открытых API, кэширует в памяти и
 * периодически обновляет без нагрузки на стрим.
 */
export class ChatEmoteCatalog extends EventEmitter {
  private log: ScopedLogger;
  private fetchFn: typeof fetch;
  private bases: { sevenTv: string; bttv: string; ffz: string };
  private refreshMs: number;
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<EmoteCatalogStatus> | null = null;
  private userId = '';
  private loading = false;
  private lastUpdated = 0;
  private errors: Partial<Record<EmoteProvider, string>> = {};
  private byProvider: Record<EmoteProvider, { global: EmoteEntry[]; channel: EmoteEntry[] }> = {
    '7tv': { global: [], channel: [] },
    bttv: { global: [], channel: [] },
    ffz: { global: [], channel: [] },
  };
  private cacheKey = '';
  private cachedMap: Map<string, EmoteEntry> = new Map();

  constructor(opts: EmoteCatalogOptions) {
    super();
    this.log = opts.log;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.bases = {
      sevenTv: (opts.bases?.sevenTv ?? DEFAULT_BASES.sevenTv).replace(/\/+$/, ''),
      bttv: (opts.bases?.bttv ?? DEFAULT_BASES.bttv).replace(/\/+$/, ''),
      ffz: (opts.bases?.ffz ?? DEFAULT_BASES.ffz).replace(/\/+$/, ''),
    };
    this.refreshMs = opts.refreshMs ?? 30 * 60_000;
  }

  start(userId: string): void {
    this.stop();
    if (this.refreshMs > 0) {
      this.timer = setInterval(() => {
        void this.refresh(this.userId);
      }, this.refreshMs);
      this.timer.unref();
    }
    void this.refresh(userId);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  status(): EmoteCatalogStatus {
    const countOf = (p: EmoteProvider) => {
      const codes = new Set<string>();
      for (const e of this.byProvider[p].global) codes.add(e.code);
      for (const e of this.byProvider[p].channel) codes.add(e.code);
      return codes.size;
    };
    const sevenTv = countOf('7tv');
    const bttv = countOf('bttv');
    const ffz = countOf('ffz');
    return {
      loading: this.loading,
      lastUpdated: this.lastUpdated,
      userId: this.userId,
      counts: { sevenTv, bttv, ffz, total: sevenTv + bttv + ffz },
      errors: { ...this.errors },
    };
  }

  /** Строит объединённую карту кодов с учётом включённых провайдеров (канальные важнее глобальных). */
  lookup(flags: EmoteFlags): ReadonlyMap<string, EmoteEntry> {
    const key = `${flags.sevenTv ? 1 : 0}${flags.bttv ? 1 : 0}${flags.ffz ? 1 : 0}:${this.lastUpdated}`;
    if (key === this.cacheKey) return this.cachedMap;
    const map = new Map<string, EmoteEntry>();
    const addList = (list: EmoteEntry[]) => {
      for (const e of list) map.set(e.code, e);
    };
    if (flags.ffz) addList(this.byProvider.ffz.global);
    if (flags.bttv) addList(this.byProvider.bttv.global);
    if (flags.sevenTv) addList(this.byProvider['7tv'].global);
    if (flags.ffz) addList(this.byProvider.ffz.channel);
    if (flags.bttv) addList(this.byProvider.bttv.channel);
    if (flags.sevenTv) addList(this.byProvider['7tv'].channel);
    this.cacheKey = key;
    this.cachedMap = map;
    return map;
  }

  enrich(parts: ChatPart[], flags: EmoteFlags): ChatPart[] {
    if (!flags.sevenTv && !flags.bttv && !flags.ffz) return parts;
    return applyEmotesToParts(parts, this.lookup(flags));
  }

  /** Списки смайлов по провайдерам для эмоут-пикера в чате. */
  list(flags: EmoteFlags): Record<EmoteProvider, { channel: Array<{ code: string; url: string }>; global: Array<{ code: string; url: string }> }> {
    const mapList = (on: boolean, items: EmoteEntry[]) => (on ? items.map((e) => ({ code: e.code, url: e.url })) : []);
    return {
      '7tv': { channel: mapList(flags.sevenTv, this.byProvider['7tv'].channel), global: mapList(flags.sevenTv, this.byProvider['7tv'].global) },
      bttv: { channel: mapList(flags.bttv, this.byProvider.bttv.channel), global: mapList(flags.bttv, this.byProvider.bttv.global) },
      ffz: { channel: mapList(flags.ffz, this.byProvider.ffz.channel), global: mapList(flags.ffz, this.byProvider.ffz.global) },
    };
  }

  /** Загрузить/обновить все наборы смайлов для указанного Twitch userId (можно пустым — тогда только глобальные). */
  refresh(userId = this.userId): Promise<EmoteCatalogStatus> {
    const uid = String(userId ?? '').trim();
    if (this.inflight && uid === this.userId) return this.inflight;
    this.userId = uid;
    this.loading = true;
    this.emit('change', this.status());
    const task = this.loadAll(uid).finally(() => {
      if (this.inflight === task) this.inflight = null;
      this.loading = false;
      this.emit('change', this.status());
    });
    this.inflight = task;
    return task;
  }

  private async getJson<T>(url: string): Promise<{ ok: boolean; status: number; data: T | null }> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await this.fetchFn(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal });
      if (res.status === 404) return { ok: true, status: 404, data: null };
      if (!res.ok) return { ok: false, status: res.status, data: null };
      return { ok: true, status: res.status, data: (await res.json()) as T };
    } finally {
      clearTimeout(t);
    }
  }

  private async loadAll(uid: string): Promise<EmoteCatalogStatus> {
    const nextErrors: Partial<Record<EmoteProvider, string>> = {};
    await Promise.all([
      this.load7tv(uid).catch((e) => {
        const msg = e instanceof Error ? e.message : String(e);
        nextErrors['7tv'] = msg;
        this.log.warn(`Смайлы 7TV: ${msg}`);
      }),
      this.loadBttv(uid).catch((e) => {
        const msg = e instanceof Error ? e.message : String(e);
        nextErrors.bttv = msg;
        this.log.warn(`Смайлы BTTV: ${msg}`);
      }),
      this.loadFfz(uid).catch((e) => {
        const msg = e instanceof Error ? e.message : String(e);
        nextErrors.ffz = msg;
        this.log.warn(`Смайлы FFZ: ${msg}`);
      }),
    ]);
    this.errors = nextErrors;
    this.lastUpdated = Date.now();
    this.cacheKey = '';
    this.loading = false;
    return this.status();
  }

  private async load7tv(uid: string): Promise<void> {
    const parseSet = (items: unknown, scope: 'global' | 'channel'): EmoteEntry[] => {
      if (!Array.isArray(items)) return [];
      const out: EmoteEntry[] = [];
      for (const raw of items) {
        const e = raw as { id?: string; name?: string; data?: { id?: string; name?: string } };
        const code = String(e?.name ?? e?.data?.name ?? '').trim();
        const id = String(e?.id ?? e?.data?.id ?? '').trim();
        const url = sevenTvUrl(id);
        if (code && url) out.push({ code, url, provider: '7tv', scope });
      }
      return out;
    };
    const glob = await this.getJson<{ emotes?: unknown[] }>(`${this.bases.sevenTv}/emote-sets/global`);
    if (!glob.ok) throw new Error(`HTTP ${glob.status}`);
    this.byProvider['7tv'].global = parseSet(glob.data?.emotes, 'global');
    if (uid) {
      const ch = await this.getJson<{ emote_set?: { emotes?: unknown[] } }>(`${this.bases.sevenTv}/users/twitch/${encodeURIComponent(uid)}`);
      if (!ch.ok) throw new Error(`HTTP ${ch.status}`);
      this.byProvider['7tv'].channel = parseSet(ch.data?.emote_set?.emotes, 'channel');
    } else {
      this.byProvider['7tv'].channel = [];
    }
  }

  private async loadBttv(uid: string): Promise<void> {
    const parseList = (items: unknown, scope: 'global' | 'channel'): EmoteEntry[] => {
      if (!Array.isArray(items)) return [];
      const out: EmoteEntry[] = [];
      for (const raw of items) {
        const e = raw as { id?: string; code?: string };
        const code = String(e?.code ?? '').trim();
        const url = bttvUrl(String(e?.id ?? '').trim());
        if (code && url) out.push({ code, url, provider: 'bttv', scope });
      }
      return out;
    };
    const glob = await this.getJson<unknown[]>(`${this.bases.bttv}/emotes/global`);
    if (!glob.ok) throw new Error(`HTTP ${glob.status}`);
    this.byProvider.bttv.global = parseList(glob.data, 'global');
    if (uid) {
      const ch = await this.getJson<{ channelEmotes?: unknown[]; sharedEmotes?: unknown[] }>(`${this.bases.bttv}/users/twitch/${encodeURIComponent(uid)}`);
      if (!ch.ok) throw new Error(`HTTP ${ch.status}`);
      this.byProvider.bttv.channel = [
        ...parseList(ch.data?.channelEmotes, 'channel'),
        ...parseList(ch.data?.sharedEmotes, 'channel'),
      ];
    } else {
      this.byProvider.bttv.channel = [];
    }
  }

  private async loadFfz(uid: string): Promise<void> {
    const parseSets = (sets: Record<string, { emoticons?: unknown[] }> | undefined, ids: number[] | undefined, scope: 'global' | 'channel'): EmoteEntry[] => {
      if (!sets || typeof sets !== 'object') return [];
      const keys = ids?.length ? ids.map(String) : Object.keys(sets);
      const out: EmoteEntry[] = [];
      for (const k of keys) {
        const emotes = sets[k]?.emoticons;
        if (!Array.isArray(emotes)) continue;
        for (const raw of emotes) {
          const e = raw as { id?: number | string; name?: string; urls?: Record<string, string> };
          const code = String(e?.name ?? '').trim();
          const url = ffzUrl(e?.id ?? '', e?.urls);
          if (code && url) out.push({ code, url, provider: 'ffz', scope });
        }
      }
      return out;
    };
    const glob = await this.getJson<{ default_sets?: number[]; sets?: Record<string, { emoticons?: unknown[] }> }>(`${this.bases.ffz}/set/global`);
    if (!glob.ok) throw new Error(`HTTP ${glob.status}`);
    this.byProvider.ffz.global = parseSets(glob.data?.sets, glob.data?.default_sets, 'global');
    if (uid) {
      const ch = await this.getJson<{ room?: { set?: number }; sets?: Record<string, { emoticons?: unknown[] }> }>(`${this.bases.ffz}/room/id/${encodeURIComponent(uid)}`);
      if (!ch.ok) throw new Error(`HTTP ${ch.status}`);
      const setId = ch.data?.room?.set;
      this.byProvider.ffz.channel = parseSets(ch.data?.sets, setId ? [setId] : undefined, 'channel');
    } else {
      this.byProvider.ffz.channel = [];
    }
  }
}
