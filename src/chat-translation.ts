import languageProfiles from './chat-language-profiles.json' with { type: 'json' };
import { hasOtherPlatformLink, type ChatMessage } from './chat.ts';

type Lang = 'ru' | 'en';
type Translate = (text: string, from: Lang, to: Lang) => Promise<string>;

const SLUR_PATTERNS: readonly RegExp[] = [
  /(?<![а-яёa-z])п[иеы]д[оа]р\S*/i,
  /(?<![а-яёa-z])пидр\S*/i,
  /(?<![а-яёa-z])педик\S*/i,
  /(?<![а-яёa-z])педераст\S*/i,
  /(?<![а-яёa-z])гомик\S*/i,
  /(?<![а-яёa-z])трансух\S*/i,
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

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const LINK_TLDS = 'com|net|org|ru|su|\\u0440\\u0444|tv|gg|io|ly|cc|xyz|info|biz|pro|app|dev|live|online|site|store|shop|club|fun|top|vip|win|link|click|page|tech|uk|de|fr|es|pl|ua|kz|ca|jp|kr|cn|br|nl|se|fi|cz|ch|au|nz|eu|edu|gov|mil|int|test|invalid|localhost';
const LINK_PATH_TLDS = 'me|co|to|be|in|it|no|at|by|us|ai';
const LINK_SHORT_HOSTS = '(?:t|vk|wa)\\.me|youtu\\.be|boosty\\.to|g\\.co';
const link = new RegExp(`(?:[a-z][a-z\\d+.-]*:\\/\\/\\S+|(?<![\\p{L}\\d])www\\.[^\\s]+|(?<![\\p{L}\\d@._-])(?:${LINK_SHORT_HOSTS})(?=$|[\\s.,!?;:)\\]}"'»\\/])(?:\\/[^\\s]*)?|(?<![\\p{L}\\d@._-])(?:[\\p{L}\\d](?:[\\p{L}\\d-]{0,61}[\\p{L}\\d])?\\.)+(?:${LINK_TLDS})(?=$|[\\s.,!?;:)\\]}"'»\\/])(?:\\/[^\\s]*)?|(?<![\\p{L}\\d@._-])(?:[\\p{L}\\d](?:[\\p{L}\\d-]{0,61}[\\p{L}\\d])?\\.)+(?:${LINK_PATH_TLDS})\\/[^\\s]*)`, 'iu');

export function checkSafeTranslation(text: string, opts: { extraWords?: string; blockLinks?: boolean } = {}): { ok: true } | { ok: false; reason: 'slur' | 'banned_word' | 'link' } {
  const s = String(text ?? '');
  if (!s.trim()) return { ok: true };
  if (opts.blockLinks !== false && (link.test(s) || hasOtherPlatformLink(s))) return { ok: false, reason: 'link' };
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

// Avoid treating every Latin-script message (including other languages and usernames) as English.
const englishWord = /\b(?:i|i'm|i've|i'll|i'd|it's|don't|can't|won't|didn't|doesn't|isn't|aren't|wasn't|weren't|haven't|hasn't|couldn't|wouldn't|shouldn't|let's|what's|that's|there's|here's|he's|she's|you're|you've|you'll|you'd|we're|we've|we'll|they're|they've|they'll|ain't|gonna|wanna|gotta|you|your|yours|we|our|they|them|their|the|this|that|there|here|these|those|what|where|why|how|when|who|which|is|are|was|were|been|being|have|has|had|can|could|would|will|should|did|does|doing|done|and|but|not|with|for|from|about|after|before|under|over|into|out|off|down|around|through|between|without|behind|again|still|already|almost|always|never|maybe|really|actually|because|though|very|just|now|only|even|also|much|many|more|most|some|any|all|every|other|another|first|last|next|new|old|hard|easy|fast|slow|bad|best|better|worst|wrong|true|sure|hello|hi|hey|thanks|thank|please|sorry|welcome|congrats|bye|yes|nope|yeah|yep|nah|wow|nice|good|great|awesome|amazing|cool|funny|crazy|scary|love|like|wait|look|check|show|help|try|keep|going|go|back|left|right|way|know|think|want|need|see|saw|seen|feel|make|made|take|took|give|gave|get|got|find|found|open|close|start|stop|turn|jump|kill|dead|win|won|lost|save|load|crash|crashed|happen|happened|happening|play|played|playing|game|gameplay|stream|streaming|watch|watching|chat|bro|dude|guys|friend|people|everyone|someone|anyone|nothing|something|everything|thing|things|stuff|today|tonight|morning|night|second|minute|time|well|boss|map|quest|sound|audio|mic|loud|quiet)\b/gi;
const competingLatin = /\b(?:hola|mundo|gracias|por|para|con|los|las|una|uno|pero|como|est[aá]|est[aá]n|muy|bueno|buenos|buenas|d[ií]as|noches|qu[eé]|donde|d[oó]nde|caminan|bosque|animales|bonjour|merci|tout|tous|avec|pour|dans|vous|nous|tr[eè]s|c'est|bien|salut|monde|mais|pas|qui|hallo|danke|nicht|und|ich|das|ist|auch|aber|sehr|wie|geht|bitte|sch[oö]n|ol[aá]|obrigado|obrigada|voc[eê]|n[aã]o|muito|tudo|bom|ciao|grazie|sono|molto|questo|questa|buongiorno|cze[sś][cć]|dzi[eę]ki|bardzo|merhaba|te[sş]ekk[uü]r)\b/gi;
const foreignLatinChars = /[ñ¿¡çßäöüłłąęśźżğşıãõêôîâàèìòù]/i;
const nonRussianCyrillic = /[іїєґўђјљњћџәғқңөұүһ]/i;
const russianWord = /(?:^|[^а-яё])(?:я|мы|вы|ты|он|она|оно|они|это|этот|эта|эти|что|как|где|когда|почему|зачем|куда|откуда|для|про|без|при|после|перед|через|под|над|или|если|тоже|только|уже|ещ[её]|просто|очень|можно|нужно|надо|будет|было|была|были|есть|нет|да|вот|вс[её]|все|всем|так|тут|там|сюда|туда|сейчас|потом|дальше|раз|давай|давайте|спасибо|привет|пока|здравствуй(?:те)?|хорошо|круто|класс|классно|норм|ого|вау|блин|чел|братан|бро|игра|игру|игры|стрим|чат|босс|карта|карту|звук|музыка|красиво|смешно|страшно|ж[её]стко|покажи|поиграй|смотри|иди|беги|стой|жди|найди|открой|закрой|купи|возьми|попробуй|кажется|думаю|знаю|хочу|люблю|нравится|включаю|го)(?![а-яё])|[ыэъё]|(?:ешь|ешься|ишь|ого|его|ому|ему|ский|ская|ная|ные|ный|ную|ать|ять|ить|еть|уть|ться|ется|ится|ешьте|ай|ей|ость|ение|ание)(?![а-яё])/gi;
const MAJOR_LATIN = new Set(['eng', 'spa', 'fra', 'deu', 'por', 'ita', 'pol', 'tur', 'nld', 'ron', 'ces', 'hun', 'ind', 'vie']);

function rankProfiles(group: Record<string, string>, filter?: Set<string>) {
  return Object.entries(group)
    .filter(([id]) => !filter || filter.has(id))
    .map(([id, profile]) => {
      const grams = profile.split('|');
      const weights = new Map(grams.map((gram, rank) => [gram, 1 - rank / (2 * grams.length)]));
      return { id, weights };
    });
}
const latin = rankProfiles(languageProfiles.Latin, MAJOR_LATIN);
const cyrillic = rankProfiles(languageProfiles.Cyrillic);

function countMatches(re: RegExp, text: string): number {
  re.lastIndex = 0;
  return text.match(re)?.length ?? 0;
}

// Short greetings have too few trigrams. Longer text is compared with competing
// languages of the same script, so a Latin or Cyrillic alphabet alone is insufficient.
export function detectLanguage(text: string, manual: boolean): Lang | undefined {
  const normalized = text.toLowerCase().replace(/@[\p{L}\d_]+/gu, '').replace(/[’‘`]/g, "'");
  if (nonRussianCyrillic.test(normalized)) return undefined;
  const clean = normalized.replace(/[^\p{L}']+/gu, ' ').replace(/(?:^|\s)'+|'+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  const letters = clean.replace(/[^a-zа-яё]/gi, '');
  if (!letters) return;
  const hasCyr = /[а-яё]/i.test(clean);
  const hasLat = /[a-z]/i.test(clean);
  const hasOtherScripts = /[^\p{Script=Latin}\p{Script=Cyrillic}\s']/u.test(clean);
  if (hasOtherScripts) return undefined;

  if (hasCyr && hasLat) {
    const ruWords = clean.replace(/[\p{Script=Latin}']+/gu, ' ').replace(/\s+/g, ' ').trim();
    const enWords = clean.replace(/[а-яё]+/gi, ' ').replace(/\s+/g, ' ').trim();
    const ruPart = detectLanguage(ruWords, false), enPart = detectLanguage(enWords, false);
    if (ruPart && enPart) return undefined;
    if (ruPart || enPart) return ruPart ?? enPart;
    if (manual) {
      const ruCount = (ruWords.match(/[а-яё]/gi) ?? []).length;
      const enCount = (enWords.match(/[a-z]/gi) ?? []).length;
      if (ruCount >= 2 && countMatches(englishWord, enWords) === 0) return 'ru';
      if (enCount >= 2 && countMatches(russianWord, ruWords) === 0) return 'en';
      return ruCount >= enCount ? 'ru' : 'en';
    }
    return undefined;
  }

  const ru = hasCyr;
  if (manual) return ru ? 'ru' : 'en';

  const words = clean.split(' ').filter(Boolean);
  if (ru) {
    const ruHits = countMatches(russianWord, clean);
    if (ruHits >= 2) return 'ru';
    if (ruHits >= 1 && (letters.length < 14 || words.length <= 5)) return 'ru';
    if (letters.length < 10) return undefined;
    const padded = ' ' + clean.replaceAll("'", '') + ' ';
    const grams = new Set<string>();
    for (let i = 0; i + 2 < padded.length; i++) grams.add(padded.slice(i, i + 3));
    const scores = cyrillic.map(({ id, weights }) => {
      let score = 0;
      for (const gram of grams) score += weights.get(gram) ?? 0;
      return { id, score };
    }).sort((a, b) => b.score - a.score);
    const [best, second] = scores;
    const rusScore = scores.find(entry => entry.id === 'rus')?.score ?? 0;
    if (best.id === 'rus' && best.score >= grams.size * 0.16 && (ruHits > 0 || best.score > second.score * 1.05)) return 'ru';
    if (ruHits > 0 && rusScore >= best.score * 0.55) return 'ru';
    return undefined;
  }

  // Latin script: guard against Spanish/French/German/Portuguese/etc. while reliably catching colloquial English chat.
  const enHits = countMatches(englishWord, clean);
  const foreignHits = countMatches(competingLatin, clean);
  const accentedCount = (clean.match(/[^\x00-\x7f]/g) ?? []).length;
  if (foreignHits >= 2 || (foreignHits >= 1 && enHits === 0)) return undefined;
  if (foreignLatinChars.test(clean) && enHits < 2) return undefined;
  if (accentedCount >= 2 && enHits < 2) return undefined;
  if (enHits >= 2 && foreignHits === 0) return 'en';
  if (enHits >= 1 && foreignHits === 0 && accentedCount === 0 && words.length <= 5) return 'en';
  if (letters.length < 10) return undefined;

  const asciiClean = clean.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll("'", '');
  const padded = ' ' + asciiClean + ' ';
  const grams = new Set<string>();
  for (let i = 0; i + 2 < padded.length; i++) grams.add(padded.slice(i, i + 3));
  const scores = latin.map(({ id, weights }) => {
    let score = 0;
    for (const gram of grams) score += weights.get(gram) ?? 0;
    return { id, score };
  }).sort((a, b) => b.score - a.score);
  const [best, second] = scores;
  const engScore = scores.find(entry => entry.id === 'eng')?.score ?? 0;
  if (best.id === 'eng' && best.score >= grams.size * 0.16 && (enHits > 0 || best.score > second.score * 1.1)) return 'en';
  if (enHits > 0 && foreignHits === 0 && engScore >= best.score * 0.75) return 'en';
  return undefined;
}

const prefix = /^\[(?:EN translation|RU перевод|EN\s*·|RU\s*·)/i;

export async function translateDraft(raw: unknown, translate: Translate, lang: Lang): Promise<{ text: string }> {
  const text = typeof raw === 'string' ? raw.trim() : '';
  const from = detectLanguage(text, true);
  if (!from || [...text].length > 500) throw new Error(lang === 'en' ? 'Enter a Russian or English draft (up to 500 characters).' : 'Введите черновик на русском или английском до 500 символов.');
  let result: string;
  try { result = (await translate(text, from, from === 'ru' ? 'en' : 'ru')).trim(); }
  catch {
    throw new Error(lang === 'en' ? 'Check the translator in the desktop panel under Chat → Platforms.' : 'Проверьте переводчик в панели на компьютере в разделе «Чат → Площадки».');
  }
  if (!result || [...result].length > 500) throw new Error(lang === 'en' ? 'Translation is empty or too long.' : 'Перевод пуст или слишком длинный.');
  return { text: result };
}

export interface TranslationDeliveryMeta {
  target: Lang;
  blocked?: boolean;
  reason?: string;
}

interface Options {
  target: (message: ChatMessage) => Lang | undefined;
  exists: (message: ChatMessage) => boolean;
  isIgnored?: (message: ChatMessage) => boolean;
  moderate?: (text: string) => { ok: true } | { ok: false; reason: string };
  translate: Translate;
  deliver: (message: ChatMessage, body: string, meta: TranslationDeliveryMeta) => Promise<void>;
  onError: (error: unknown) => void;
  concurrency?: number;
  maxQueue?: number;
  maxPerMinute?: number;
}

interface QueuedTranslation {
  message: ChatMessage;
  text: string;
  from: Lang;
  target: Lang;
  generation: number;
  resolve: () => void;
}

export class IncomingTranslations {
  private pending = 0;
  private generation = 0;
  private starts: number[] = [];
  private queue: QueuedTranslation[] = [];
  private options: Options;
  private concurrency: number;
  private maxQueue: number;
  private maxPerMinute: number;

  constructor(options: Options) {
    this.options = options;
    this.concurrency = options.concurrency ?? 2;
    this.maxQueue = options.maxQueue ?? 20;
    this.maxPerMinute = options.maxPerMinute ?? 60;
  }

  invalidate(): void {
    this.generation++;
    const dropped = this.queue.splice(0);
    for (const item of dropped) item.resolve();
  }

  receive(m: ChatMessage): Promise<void> {
    if (m.history || m.kind !== 'msg' || m.badges.includes('broadcaster') || /^\s*[!/#]/.test(m.text) || link.test(m.text) || prefix.test(m.text.trim())) {
      return Promise.resolve();
    }
    if (this.options.isIgnored?.(m)) return Promise.resolve();
    const target = this.options.target(m);
    if (!target) return Promise.resolve();
    const text = m.parts.length ? m.parts.map(p => p.e ? ' ' : p.t).join('').trim() : m.text.trim();
    if (!text || [...text].length > 500) return Promise.resolve();
    const from = detectLanguage(text, false);
    if (!from || from === target) return Promise.resolve();

    const now = Date.now();
    this.starts = this.starts.filter(start => now - start < 60_000);
    if (this.starts.length + this.queue.length >= this.maxPerMinute) return Promise.resolve();
    if (this.pending >= this.concurrency && this.queue.length >= this.maxQueue) return Promise.resolve();

    return new Promise<void>((resolve) => {
      this.queue.push({ message: m, text, from, target, generation: this.generation, resolve });
      this.drain();
    });
  }

  private drain(): void {
    while (this.pending < this.concurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      void this.runJob(job);
    }
  }

  private async runJob(job: QueuedTranslation): Promise<void> {
    const { message: m, text, from, target, generation, resolve } = job;
    if (generation !== this.generation || target !== this.options.target(m) || !this.options.exists(m)) {
      resolve();
      this.drain();
      return;
    }
    const now = Date.now();
    this.starts = this.starts.filter(start => now - start < 60_000);
    if (this.starts.length >= this.maxPerMinute) {
      resolve();
      this.drain();
      return;
    }
    this.starts.push(now);
    this.pending++;
    try {
      const result = (await this.options.translate(text, from, target)).trim();
      if (!result || generation !== this.generation || target !== this.options.target(m) || !this.options.exists(m)) return;
      const flat = result.replace(/[\r\n]+/g, ' ').trim();
      if (!flat) return;
      const mod = this.options.moderate ? this.options.moderate(flat) : checkSafeTranslation(flat, { blockLinks: true });
      const max = m.platform === 'youtube' ? 200 : 440;
      const chars = [...flat];
      const body = chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
      await this.options.deliver(m, body, mod.ok ? { target } : { target, blocked: true, reason: mod.reason });
    } catch (error) {
      const idx = this.starts.lastIndexOf(now);
      if (idx >= 0) this.starts.splice(idx, 1);
      this.options.onError(error);
    } finally {
      this.pending--;
      resolve();
      this.drain();
    }
  }
}
