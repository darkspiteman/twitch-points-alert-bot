import languageProfiles from './chat-language-profiles.json' with { type: 'json' };
import type { ChatMessage } from './chat.ts';

type Lang = 'ru' | 'en';
type Translate = (text: string, from: Lang, to: Lang) => Promise<string>;

// Avoid treating every Latin-script message (including other languages and usernames) as English.
const english = /\b(?:i|i'm|you|your|we|they|the|this|that|there|these|what|where|why|how|when|who|is|are|was|were|have|has|can|could|would|will|should|and|with|for|from|it's|hello|hi|hey|thanks|thank|please|nice|good|great|awesome|love|like|playing|game|stream|streaming|welcome|congrats|bye|yes|nope|wow|everyone|today|morning|night|well|done)\b/i;
const russian = /(?:^|[^а-яё])(?:я|мы|вы|ты|он|она|это|что|как|где|когда|почему|для|спасибо|привет|хорошо|круто|класс|да|нет|всем|игра|красиво|пока|здравствуй(?:те)?)(?![а-яё])|[ыэъё]|(?:ешь|ешься|ого|ский|ская|ная|ные|ный|ную|ить|ать|ишь|ться|ется|ешьте)(?![а-яё])/i;
function rankProfiles(group: Record<string, string>) {
  return Object.entries(group).map(([id, profile]) => {
    const grams = profile.split('|');
    const weights = new Map(grams.map((gram, rank) => [gram, 1 - rank / (2 * grams.length)]));
    return { id, weights };
  });
}
const latin = rankProfiles(languageProfiles.Latin);
const cyrillic = rankProfiles(languageProfiles.Cyrillic);

// Short greetings have too few trigrams. Longer text is compared with competing
// languages of the same script, so a Latin or Cyrillic alphabet alone is insufficient.
function language(text: string, manual: boolean): Lang | undefined {
  const clean = text.toLowerCase().replace(/@[\p{L}\d_]+/gu, '').replace(/[^\p{L}]+/gu, ' ').trim();
  const letters = clean.replaceAll(' ', '');
  if (/[а-яё]/i.test(letters) && /[a-z]/i.test(letters) && /^[a-zа-яё]+$/i.test(letters)) {
    const ruWords = clean.replace(/[a-z]+/g, ' ').trim();
    const enWords = clean.replace(/[а-яё]+/g, ' ').trim();
    const ruPart = language(ruWords, false), enPart = language(enWords, false);
    return ruPart && enPart ? undefined : ruPart ?? enPart;
  }
  const ru = /^[а-яё]+$/i.test(letters);
  if (!ru && !/^[a-z]+$/i.test(letters)) return;
  const candidate = ru ? 'ru' : 'en';
  if (manual) return candidate;
  const familiar = ru ? russian.test(clean) : english.test(clean);
  if (letters.length < 10) return familiar ? candidate : undefined;
  const padded = ' ' + clean + ' ';
  const grams = new Set<string>();
  for (let i = 0; i + 2 < padded.length; i++) grams.add(padded.slice(i, i + 3));
  const scores = (ru ? cyrillic : latin).map(({ id, weights }) => {
    let score = 0;
    for (const gram of grams) score += weights.get(gram) ?? 0;
    return { id, score };
  }).sort((a, b) => b.score - a.score);
  const target = ru ? 'rus' : 'eng';
  const [best, second] = scores;
  if (best.id === target && best.score >= grams.size * 0.18 && (familiar || best.score > second.score * 1.1)) return candidate;
  if (familiar && (scores.find(entry => entry.id === target)?.score ?? 0) >= best.score * 0.8) return candidate;
}

const link = /(?:[a-z][a-z\d+.-]*:\/\/|www\.|(?:[\p{L}\d-]+\.)+[\p{L}]{2,}(?:\b|\/|$))/iu;
const prefix = /^\[(?:EN translation|RU перевод)\]/i;

export async function translateDraft(raw: unknown, translate: Translate, lang: Lang): Promise<{ text: string }> {
  const text = typeof raw === 'string' ? raw.trim() : '';
  const from = language(text, true);
  if (!from || [...text].length > 500) throw new Error(lang === 'en' ? 'Enter a Russian or English draft (up to 500 characters).' : 'Введите черновик на русском или английском до 500 символов.');
  let result: string;
  try { result = (await translate(text, from, from === 'ru' ? 'en' : 'ru')).trim(); }
  catch {
    throw new Error(lang === 'en' ? 'Local translation failed. Check the setup in docs/LOCAL-TRANSLATION.md.' : 'Локальный перевод не удался. Проверьте установку по инструкции docs/LOCAL-TRANSLATION.md.');
  }
  if (!result || [...result].length > 500) throw new Error(lang === 'en' ? 'Translation is empty or too long.' : 'Перевод пуст или слишком длинный.');
  return { text: result };
}

interface Options {
  target: (message: ChatMessage) => Lang | undefined;
  exists: (message: ChatMessage) => boolean;
  translate: Translate;
  deliver: (message: ChatMessage, text: string) => Promise<void>;
  onError: (error: unknown) => void;
}

export class IncomingTranslations {
  private pending = 0;
  private generation = 0;
  private starts: number[] = [];
  private options: Options;
  constructor(options: Options) { this.options = options; }
  invalidate(): void { this.generation++; }

  async receive(m: ChatMessage): Promise<void> {
    if (m.history || m.kind !== 'msg' || m.badges.includes('broadcaster') || /^\s*[!/#]/.test(m.text) || link.test(m.text) || prefix.test(m.text.trim())) return;
    const target = this.options.target(m);
    if (!target || this.pending >= 2) return;
    const text = m.parts.length ? m.parts.map(p => p.e ? ' ' : p.t).join('').trim() : m.text.trim();
    if ([...text].length > 500) return;
    const now = Date.now();
    this.starts = this.starts.filter(start => now - start < 60_000);
    if (this.starts.length >= 12) return;
    const from = language(text, false);
    if (!from || from === target) return;
    this.starts.push(now);
    const generation = this.generation;
    this.pending++;
    try {
      const result = (await this.options.translate(text, from, target)).trim();
      if (!result || generation !== this.generation || target !== this.options.target(m) || !this.options.exists(m)) return;
      const label = target === 'en' ? '[EN translation] ' : '[RU перевод] ';
      const max = m.platform === 'youtube' ? 200 : 500;
      const chars = [...result.replace(/[\r\n]+/g, ' ')];
      const available = max - label.length;
      const body = chars.length > available ? chars.slice(0, available - 1).join('') + '…' : chars.join('');
      await this.options.deliver(m, label + body);
    } catch (error) { this.options.onError(error); }
    finally { this.pending--; }
  }
}
