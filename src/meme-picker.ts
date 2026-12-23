import type { MediaRow } from './db.ts';
import type { KlipyType } from './find.ts';
import type { ChatMessage } from './chat.ts';
import type { Lang } from './i18n.ts';

/** 2.34.0: выбор мема зрителем при покупке награды с вводом текста. */
export const MEME_MODES = ['off', 'catalog', 'klipy', 'both'] as const;
export type MemeMode = typeof MEME_MODES[number];

export const MEME_KLIPY_TYPES = ['clips_or_gifs', 'clips', 'gifs', 'stickers'] as const;
export type MemeKlipyType = typeof MEME_KLIPY_TYPES[number];

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,200}$/i;
const KLIPY_TYPES_SET = new Set<string>(['clips', 'gifs', 'stickers']);

/**
 * Разбирает ссылку со страницы klipy.com, которую зритель скопировал глазами:
 * например `https://klipy.com/clips/dancing-cat--abc` или `klipy.com/ru/gifs/cat-jam`.
 * Возвращает null для любых чужих доменов и некорректных путей.
 */
export function parseKlipyUrl(raw: string): { type: KlipyType; slug: string } | null {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 320 || /\s/.test(s)) return null;
  const withProto = /^https?:\/\//i.test(s) ? s : (/^(?:www\.)?klipy\.com\//i.test(s) ? `https://${s}` : '');
  if (!withProto) return null;
  let u: URL;
  try { u = new URL(withProto); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  if (host !== 'klipy.com' && host !== 'www.klipy.com') return null;
  const segs = u.pathname.split('/').filter(Boolean);
  // Допускаем необязательный языковой префикс в пути: /ru/clips/<slug> или /en/gifs/<slug>.
  const start = segs.length >= 3 && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(segs[0]) ? 1 : 0;
  const type = segs[start]?.toLowerCase();
  const slug = segs[start + 1] ?? '';
  if (!type || !KLIPY_TYPES_SET.has(type) || !SLUG_RE.test(slug)) return null;
  return { type: type as KlipyType, slug };
}

/**
 * Поиск мема в каталоге Медиатеки по номеру (`3`, `#3`) или названию (точное → с начала → вхождение).
 */
export function findCatalogMeme(catalog: MediaRow[], raw: string): { index: number; media: MediaRow } | null {
  const q = String(raw ?? '').trim();
  if (!q || !catalog.length) return null;
  const numMatch = /^#?(\d+)$/.exec(q);
  if (numMatch) {
    const idx = Number(numMatch[1]);
    if (Number.isInteger(idx) && idx >= 1 && idx <= catalog.length) {
      return { index: idx, media: catalog[idx - 1] };
    }
    return null;
  }
  const low = q.toLowerCase();
  for (let i = 0; i < catalog.length; i++) {
    if (catalog[i].name.trim().toLowerCase() === low) return { index: i + 1, media: catalog[i] };
  }
  for (let i = 0; i < catalog.length; i++) {
    if (catalog[i].name.trim().toLowerCase().startsWith(low)) return { index: i + 1, media: catalog[i] };
  }
  if (low.length >= 2) {
    for (let i = 0; i < catalog.length; i++) {
      if (catalog[i].name.toLowerCase().includes(low)) return { index: i + 1, media: catalog[i] };
    }
  }
  return null;
}

/** Текст ответа в чат на команду `!мемы` / `!memes`. */
export function formatMemeCatalogChat(catalog: MediaRow[], hasKlipy: boolean, lang: Lang = 'ru'): string {
  const en = lang === 'en';
  if (!catalog.length) {
    if (hasKlipy) {
      return en
        ? '🎬 Pick any meme: type a keyword or paste a https://klipy.com link in the meme reward!'
        : '🎬 Выбирай любой мем: напиши слово или вставь ссылку с https://klipy.com в награде выбора мема!';
    }
    return en
      ? '🎬 The meme catalog is empty right now.'
      : '🎬 В каталоге мемов пока пусто.';
  }
  const head = en ? '🎬 Memes: ' : '🎬 Мемы: ';
  const tail = hasKlipy
    ? (en ? ' (or type any word / klipy.com link!)' : ' (или напиши слово / ссылку с klipy.com!)')
    : (en ? ' (type the number or name in the reward)' : ' (пиши номер или название в награде)');
  const maxBody = 440 - head.length - tail.length;
  const parts: string[] = [];
  let len = 0;
  let shown = 0;
  for (let i = 0; i < catalog.length; i++) {
    const entry = `${i + 1} — ${catalog[i].name.slice(0, 28)}`;
    const addLen = (parts.length ? 3 : 0) + entry.length;
    if (parts.length && len + addLen > maxBody - 30) break;
    parts.push(entry);
    len += addLen;
    shown++;
  }
  const left = catalog.length - shown;
  const more = left > 0 ? (en ? ` … and ${left} more` : ` … и ещё ${left}`) : '';
  return `${head}${parts.join(' · ')}${more}${tail}`;
}

const MEME_CMDS = new Set(['!мемы', '!memes']);
const CMD_COOLDOWN_MS = 15_000;
const HINT_COOLDOWN_MS = 8_000;

export interface MemeChatDeps {
  catalog: () => MediaRow[];
  hasKlipyReward: () => boolean;
  hasAnyMemeReward: () => boolean;
  lang: () => Lang;
  sendChat: (text: string) => Promise<unknown>;
  now?: () => number;
}

/** Обработчик команды `!мемы` / `!memes` и вежливых подсказок в чат при промахе выбора мема. */
export class MemeChatHelper {
  private d: MemeChatDeps;
  private lastCmd = 0;
  private lastHint = 0;

  constructor(deps: MemeChatDeps) { this.d = deps; }

  private now(): number { return this.d.now ? this.d.now() : Date.now(); }

  onChat(m: ChatMessage): void {
    if (m.platform !== 'twitch' || m.kind !== 'msg') return;
    const word = m.text.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (!MEME_CMDS.has(word)) return;
    const catalog = this.d.catalog();
    const hasKlipy = this.d.hasKlipyReward();
    if (!catalog.length && !this.d.hasAnyMemeReward()) return;
    const now = this.now();
    if (now - this.lastCmd < CMD_COOLDOWN_MS) return;
    this.lastCmd = now;
    void this.d.sendChat(formatMemeCatalogChat(catalog, hasKlipy, this.d.lang())).catch(() => {});
  }

  /** Вежливая подсказка в чат, когда по запросу зрителя мем не нашёлся. */
  notifyMiss(userName: string, query: string, refunded: boolean): void {
    const now = this.now();
    if (now - this.lastHint < HINT_COOLDOWN_MS) return;
    this.lastHint = now;
    const en = this.d.lang() === 'en';
    const q = query.trim().slice(0, 40);
    const msg = en
      ? `@${userName}, nothing matched “${q}”${refunded ? ' — points refunded' : ''}. Type !memes to see the catalog.`
      : `@${userName}, по запросу «${q}» мем не нашёлся${refunded ? ' — баллы вернулись' : ''}. Список мемов: !мемы`;
    void this.d.sendChat(msg).catch(() => {});
  }
}
