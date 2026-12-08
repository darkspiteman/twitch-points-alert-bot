import { IncomingTranslations, checkSafeTranslation, translateDraft } from './chat-translation.ts';
import { stopLocalTranslator, translateLocal } from './local-translate.ts';
import { TranslationInstaller } from './translation-installer.ts';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Db } from './db.ts';
import { Logger, type ScopedLogger } from './logger.ts';
import { type Paths, APP_VERSION, APP_ROOT, UPDATE_REPO, SECRET_SETTINGS, ENC_PREFIX } from './config.ts';
import { type SecureStore, type Protector, TestProtector } from './secure-store.ts';
import { TwitchAuth, type FetchFn, SCOPE_MANAGE } from './twitch/auth.ts';
import { HelixClient, HelixError, type HelixReward } from './twitch/helix.ts';
import { EventSubClient } from './twitch/eventsub.ts';
import { PlaybackQueue } from './queue.ts';
import { MediaLibrary } from './media.ts';
import { RedemptionRouter, REDEMPTION_TYPE, REDEMPTION_VERSION } from './router.ts';
import { Hub } from './server/hub.ts';
import { Backoff } from './backoff.ts';
import { MediaFinder } from './find.ts';
import { STREAM_APPS, backupScenes as copySceneFiles } from './stream-app.ts';
import { isCodecMessage } from './media.ts';
import { Updater } from './update.ts';
import { writeLoader } from './overlay-loader.ts';
import type { Transport } from './net/safe-download.ts';
import { type Lang, effectiveLang, localize, tr } from './i18n.ts';
import { StreamStats, STATS_SCOPES, STATS_EVENTS, STATS_EVENT_TYPES, SCOPE_MARKERS, SCOPE_SHOUTOUTS, KNOWN_BOTS, type StreamSummary } from './stats.ts';
import { ChatBuffer, CHAT_SCOPES, CHAT_EVENTS, CHAT_EVENT_TYPES, SCOPE_CHAT_READ, SCOPE_CHAT_WRITE, applyTwitchChatEvent, hasOtherPlatformLink, onScreen, type ChatMessage, type ChatPlatform } from './chat.ts';
import { YouTubeAuth, YouTubeChat, quotaDay } from './youtube.ts';
import { KickChat } from './kick-chat.ts';
import { VkLiveChat } from './vk-live-chat.ts';
import type { ChatKind } from './server/hub.ts';
import { TtsEngine, wavDurationMs, ttsPrepare, chooseVoice, type RunFn } from './tts.ts';
import { PiperInstaller } from './piper.ts';
import type { PlayItem } from './queue.ts';
import { readObsWsConfig, type ObsWsConfig } from './obs-ws.ts';
import { DEFAULT_SLOBS_PORT, type StreamlabsConfig } from './streamlabs-rpc.ts';
import { writeStatsLoaders, type StatsLoaders } from './overlay-loader.ts';
import { Counters } from './counters.ts';
import { Telegram, summaryText, type TelegramChat } from './telegram.ts';
import { createBackup, takeRestoreDone } from './backup.ts';
import { Actions, obsInventory, type ObsInventory } from './actions.ts';
import { Ffmpeg } from './ffmpeg.ts';
import { Whisper } from './whisper.ts';
import { Moments, SCOPE_CLIPS } from './moments.ts';

import { RemoteStore } from './remote-store.ts';
import { RemoteLan } from './server/remote.ts';

export interface AppOptions {
  chatTranslate?: typeof translateLocal;
  remotePort?: number;
  paths: Paths;
  logger: Logger;
  store: SecureStore;
  /** Шифрование ключей API в настройках (в main.ts — DPAPI; в тестах по умолчанию — тестовое). */
  protector?: Protector;
  port: number;
  fetchFn?: FetchFn;
  idBase?: string;
  helixBase?: string;
  eventsubUrl?: string;
  eventsubKeepaliveSec?: number;
  eventsubBackoff?: Backoff;
  /** Подмена транспорта скачивания (тесты). */
  downloadTransport?: Transport;
  klipyBase?: string;
  freesoundBase?: string;
  /** Папка программы (для обновлений; в тестах — временная). */
  appRoot?: string;
  /** Не проверять обновления автоматически (тесты). */
  noAutoUpdateCheck?: boolean;
  /** Адрес OBS WebSocket (тесты: мок-сервер). */
  obsHost?: string;
  obsPollMs?: number;
  /** Параметры Streamlabs Remote Control для тестов (мок-сервер / именованный канал / папка повторов). */
  streamlabsHost?: string;
  streamlabsPipePath?: string;
  streamlabsReplayDir?: string;
  /** Интервалы опроса статистики Twitch (тесты). */
  statsIntervals?: ConstructorParameters<typeof StreamStats>[0]['intervals'];
  /** Обрыв эфира короче этого — тот же стрим (тесты ставят 0). */
  statsResumeMs?: number;
  /** Задержка автоматического шаутаута после рейда (тесты). */
  shoutoutDelayMs?: number;
  /** Подмена запуска PowerShell для озвучки (тесты). */
  ttsRun?: RunFn;
  /** Голоса Piper: подмена загрузки и запуска piper.exe (тесты). */
  piperTransport?: Transport;
  piperRun?: RunFn;
  /** Адрес Telegram Bot API (тесты: мок-сервер). */
  telegramBase?: string;
  /** Google OAuth и YouTube Data API (тесты: мок-сервер), интервалы опроса чата YouTube. */
  googleOauthBase?: string;
  /** 2.3.0: скачивание ffmpeg и где искать ffmpeg кроме своей папки (тесты). */
  ffmpegTransport?: Transport;
  ffmpegPathDirs?: string[];
  whisperTransport?: Transport;
  momentSaveDelayMs?: number;
  momentReplayWaitMs?: number;
  youtubeApiBase?: string;
  youtubeSearchMs?: number;
  youtubePollMs?: number;
}

/**
 * Контейнер приложения: связывает БД, авторизацию, EventSub, очередь, overlay и панель.
 * Используется и в main.ts, и в интеграционных тестах.
 */
export class App extends EventEmitter {
  readonly remote: RemoteStore;
  readonly remoteLan: RemoteLan;
  readonly opts: AppOptions;
  readonly db: Db;
  readonly log: ScopedLogger;
  readonly auth: TwitchAuth;
  readonly helix: HelixClient;
  readonly translationInstaller: TranslationInstaller;
  readonly eventsub: EventSubClient;
  readonly queue: PlaybackQueue;
  readonly media: MediaLibrary;
  readonly router: RedemptionRouter;
  readonly hub: Hub;
  readonly finder: MediaFinder;
  readonly tts: TtsEngine;
  readonly piper: PiperInstaller;
  readonly updater: Updater;
  readonly stats: StreamStats;
  readonly counters: Counters;
  readonly telegram: Telegram;
  /** 2.1.0: общий чат (в памяти), вход в YouTube и опрос чата YouTube. */
  readonly chat: ChatBuffer;
  readonly youtubeAuth: YouTubeAuth;
  readonly youtube: YouTubeChat;
  private stopping = false;
  readonly actions: Actions;
  readonly ffmpeg: Ffmpeg;
  readonly whisper: Whisper;
  readonly moments: Moments;
  readonly kickChat: KickChat;
  readonly vkLiveChat: VkLiveChat;
  /** Файлы-загрузчики дока и overlay статистики (пусто, если записать не удалось). */
  statsLoaders: StatsLoaders = { dock: '', overlay: '', counter: '', chatDock: '', chatOverlay: '' };
  readonly startedAt = Date.now();
  port: number;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private subscribedSessions = new Set<string>();
  /** Файл-загрузчик overlay для «Локального файла» в OBS/Streamlabs (пусто, если записать не удалось). */
  loaderPath = '';
  /** Первичная синхронизация наград (для тестов и диагностики). */
  private readonly bootAt = Date.now();
  private seenNotifications = new Set<string>();
  private revocationTimer: NodeJS.Timeout | null = null;
  initialSync: Promise<unknown> = Promise.resolve();

  constructor(opts: AppOptions) {
    super();
    this.opts = opts;
    this.port = opts.port;
    this.log = opts.logger.child('app');
    this.db = new Db(opts.paths.dbFile);
    const dropped = this.db.dropStaleQueue();
    if (dropped) this.journal('warn', 'startup', `После перезапуска отменено незавершённых оповещений: ${dropped} (старые награды не воспроизводятся)`);

    this.auth = new TwitchAuth({
      store: opts.store, log: opts.logger.child('auth'), fetchFn: opts.fetchFn, idBase: opts.idBase,
      getClientId: () => this.db.getSettings().clientId,
      wantManage: () => this.db.getSettings().allowManageRewards,
      optionalScopes: () => [...STATS_SCOPES, ...CHAT_SCOPES, SCOPE_CLIPS],
    });
    this.helix = new HelixClient(this.auth, opts.logger.child('helix'), { fetchFn: opts.fetchFn, base: opts.helixBase });
    this.translationInstaller = new TranslationInstaller((message) => this.log.warn(message));
    this.media = new MediaLibrary(this.db, opts.paths.mediaDir);

    this.hub = new Hub(opts.logger.child('hub'), () => {
      const s = this.db.getSettings();
      return { position: s.overlayPosition, maxWidthPct: s.overlayMaxWidthPct, maxHeightPct: s.overlayMaxHeightPct, masterVolume: s.masterVolume, maxDurationMs: s.maxDurationMs, ttsVolume: s.ttsVolume, lang: effectiveLang(s.language) };
    }, () => [`http://127.0.0.1:${this.port}`, `http://localhost:${this.port}`]);

    this.finder = new MediaFinder({
      db: this.db, media: this.media, log: opts.logger.child('find'), journal: (l, t, m) => this.journal(l, t, m),
      fetchFn: opts.fetchFn, transport: opts.downloadTransport, klipyBase: opts.klipyBase, freesoundBase: opts.freesoundBase,
    });
    this.updater = new Updater({
      db: this.db, log: opts.logger.child('update'), journal: (l, t, m) => this.journal(l, t, m),
      appRoot: opts.appRoot ?? APP_ROOT, dataDir: opts.paths.dataDir, currentVersion: APP_VERSION, repo: UPDATE_REPO,
      fetchFn: opts.fetchFn, transport: opts.downloadTransport,
      onChange: (s) => this.hub.broadcastPanel({ type: 'update', update: s }),
    });
    this.piper = new PiperInstaller({ dir: path.join(opts.paths.dataDir, 'piper'), log: opts.logger.child('piper'), transport: opts.piperTransport });
    this.piper.on('status', (st: { busy: boolean; error: string; installed: boolean }) => {
      if (!st.busy && st.error) this.journal('error', 'tts', `Голоса Piper не установлены: ${st.error}`);
      else if (!st.busy && st.installed) this.journal('info', 'tts', 'Голоса Piper установлены: выберите голос Piper в разделе «Озвучка»');
      this.hub?.broadcastPanel({ type: 'invalidate', what: 'tts' });
    });
    this.tts = new TtsEngine({ dir: path.join(opts.paths.dataDir, 'tts'), log: opts.logger.child('tts'), run: opts.ttsRun, piper: this.piper, runPiper: opts.piperRun });
    this.queue = new PlaybackQueue(this.hub, () => this.db.getSettings(), opts.logger.child('queue'), (item) => this.prepareItem(item));
    // 2.2.0: действия в OBS и Streamlabs (через то же подключение, что у статистики).
    this.actions = new Actions({
      log: opts.logger.child('actions'), journal: (l, t, m) => this.journal(l, t, m),
      obs: () => this.stats.obs,
      appShort: () => STREAM_APPS[this.db.getSettings().streamApp].short,
      isLive: () => this.stats.isLive(),
      sendChat: (text, to) => this.sendChat(text, to),
      playMedia: (id, percent) => {
        const m = this.db.getMedia(id);
        return m ? this.router.testMedia(m, percent) : { ok: false, error: 'Файл удалён из медиатеки' };
      },
      load: () => this.db.getMeta('actions'), save: (json) => this.db.setMeta('actions', json),
    });
    this.router = new RedemptionRouter({
      db: this.db, media: this.media, queue: this.queue, log: opts.logger.child('router'),
      helix: () => (this.auth.state.status === 'ok' ? this.helix : null),
      broadcasterId: () => this.auth.user?.id || null,
      journal: (l, t, m) => this.journal(l, t, m),
      actions: this.actions,
    });

    this.stats = new StreamStats({
      log: opts.logger.child('stats'),
      helix: () => (this.auth.state.status === 'ok' ? this.helix : null),
      user: () => (this.auth.state.status === 'ok' && this.auth.user?.id ? this.auth.user : null),
      hasScope: (s) => this.auth.hasScope(s),
      useObs: () => true,
      streamApp: () => this.db.getSettings().streamApp,
      obsConfig: () => this.obsWsConfig(),
      streamlabsConfig: () => this.streamlabsConfig(),
      loadSession: () => this.db.getMeta('stats_session'),
      saveSession: (json) => this.db.setMeta('stats_session', json),
      store: {
        chatterVisits: (users, sessionId, now) => this.db.chatterVisits(users, sessionId, now),
        trackingSince: () => this.db.chattersTrackingSince(),
        saveSummary: (sum) => {
          this.db.saveStreamSummary(sum);
          // Итоги — в Telegram (если включено). Повторное сохранение того же стрима (после короткого обрыва) правит сообщение.
          void this.sendSummaryToTelegram(sum, false).catch(() => { /* ошибка уже в журнале */ });
        },
        summaries: (limit) => this.db.streamSummaries<StreamSummary>(limit),
      },
      resumeMs: opts.statsResumeMs,
      obsHost: opts.obsHost, streamlabsHost: opts.streamlabsHost, obsPollMs: opts.obsPollMs, intervals: opts.statsIntervals,
    });

    this.remote = new RemoteStore({ load: () => this.db.getMeta('remote'), save: json => this.db.setMeta('remote', json) });
    this.remoteLan = new RemoteLan(this);
    this.remote.on('change', () => this.pushRemote());
    this.counters = new Counters({ load: () => this.db.getMeta('counters'), save: (json) => this.db.setMeta('counters', json) });
    this.telegram = new Telegram({ fetchFn: opts.fetchFn, base: opts.telegramBase });

    this.chat = new ChatBuffer();
    const prot = () => this.opts.protector ?? new TestProtector();
    this.youtubeAuth = new YouTubeAuth({
      log: opts.logger.child('youtube'), fetchFn: opts.fetchFn, oauthBase: opts.googleOauthBase, apiBase: opts.youtubeApiBase,
      getClient: () => { const s = this.db.getSettings(); return { id: s.youtubeClientId, secret: s.youtubeClientSecret }; },
      // Вход в YouTube — в базе, зашифрован так же, как ключи API (DPAPI).
      loadTokens: async () => { const raw = this.db.getMeta('youtube_tokens'); return raw ? prot().unprotect(raw.slice(ENC_PREFIX.length)) : null; },
      saveTokens: async (json) => { this.db.setMeta('youtube_tokens', json ? ENC_PREFIX + await prot().protect(json) : ''); },
      spend: (n) => { this.spendYoutube(n); },
    });
    this.youtube = new YouTubeChat({
      auth: this.youtubeAuth, log: opts.logger.child('youtube'),
      enabled: () => this.db.getSettings().chatYoutube,
      wanted: () => this.hub.chatClientCount > 0 || this.db.getSettings().chatAutoTranslate,
      onMessage: (m) => { this.chat.add(m); },
      onDelete: (id) => this.chat.remove('youtube', [id]),
      onBan: (cid) => this.chat.removeUser('youtube', cid),
      units: { load: () => this.youtubeUnits(), add: (n) => this.spendYoutube(n) },
      searchMs: opts.youtubeSearchMs, minPollMs: opts.youtubePollMs,
    });

    // 2.3.0: моменты и шортсы.
    this.ffmpeg = new Ffmpeg({ dir: path.join(opts.paths.dataDir, 'ffmpeg'), log: opts.logger.child('ffmpeg'), transport: opts.ffmpegTransport, pathDirs: opts.ffmpegPathDirs });
    this.whisper = new Whisper({ dir: path.join(opts.paths.dataDir, 'whisper'), log: opts.logger.child('whisper'), transport: opts.whisperTransport });
    this.moments = new Moments({
      log: opts.logger.child('moments'), journal: (l, t, m) => { if (!this.stopping) this.journal(l, t, m); }, dataDir: opts.paths.dataDir,
      load: () => this.db.getMeta('moments'), save: (json) => this.db.setMeta('moments', json),
      isLive: () => this.stats.isLive(), stream: () => this.stats.sessionInfo(),
      obs: () => this.stats.obs,
      appShort: () => STREAM_APPS[this.db.getSettings().streamApp].short,
      marker: async (description) => {
        const user = this.auth.user;
        if (!user?.id || this.auth.state.status !== 'ok' || !this.auth.hasScope(SCOPE_MARKERS)) throw new Error('нет разрешения ставить метки');
        const m = await this.helix.createStreamMarker(user.id, description);
        this.stats.noteMarker(Number(m?.position_seconds) || 0);
        return Number(m?.position_seconds) || 0;
      },
      clip: () => this.createClip(),
      channel: () => (this.auth.state.status === 'ok' ? this.auth.user?.login ?? '' : ''),
      ffmpeg: this.ffmpeg, whisper: this.whisper, saveDelayMs: opts.momentSaveDelayMs, replayWaitMs: opts.momentReplayWaitMs,
    });

    const incomingChat = {
      onMessage: (m: ChatMessage) => { this.chat.add(m); },
      onState: () => this.pushChatStatus(),
    };
    this.kickChat = new KickChat({ ...incomingChat, channel: () => this.db.getSettings().kickChannel,
      enabled: () => { const s = this.db.getSettings(); return s.chatKick; } });
    this.vkLiveChat = new VkLiveChat({ ...incomingChat, channel: () => this.db.getSettings().vkChannel,
      enabled: () => { const s = this.db.getSettings(); return s.chatVk; } });

    this.eventsub = new EventSubClient({
      log: opts.logger.child('eventsub'), url: opts.eventsubUrl, keepaliveSeconds: opts.eventsubKeepaliveSec ?? 30, backoff: opts.eventsubBackoff,
      subscribe: (sessionId) => this.subscribe(sessionId),
    });

    this.wire();
  }

  /** Файл-загрузчик overlay: пишется при запуске и при смене языка (служебный текст на языке панели). */
  refreshLoader(): void {
    try { this.loaderPath = writeLoader(this.opts.paths.dataDir, this.port, this.lang); } catch (e) { this.log.warn('Не удалось записать файл-загрузчик overlay', e); }
    try { this.statsLoaders = writeStatsLoaders(this.opts.paths.dataDir, this.port, this.lang); } catch (e) { this.log.warn('Не удалось записать файлы-загрузчики статистики', e); }
  }

  /** Куда подключаться к OBS WebSocket: настройки бота, а пустые поля — из настроек самого OBS. */
  obsWsConfig(): ObsWsConfig & { fileFound: boolean } {
    const s = this.db.getSettings();
    const file = readObsWsConfig(s.obsConfigDir);
    return {
      port: s.obsWsPort || file?.port || 4455,
      password: s.obsWsPassword || (file?.authRequired === false ? '' : file?.password ?? ''),
      // Выключен ли сервер, знаем только из файла OBS; если порт задан вручную — просто пробуем.
      enabled: s.obsWsPort ? null : file ? file.enabled : null,
      fromFile: !s.obsWsPassword && !!file,
      fileFound: !!file,
    };
  }

  /** Настройки подключения к Streamlabs Desktop (Remote Control: локальный pipe или WebSocket). */
  streamlabsConfig(): StreamlabsConfig & { effectivePort: number; mode: 'pipe' | 'ws'; tokenSet: boolean } {
    const s = this.db.getSettings();
    const useWs = Boolean(s.streamlabsWsToken) || s.streamlabsWsPort > 0;
    return {
      port: s.streamlabsWsPort,
      token: s.streamlabsWsToken,
      pipePath: this.opts.streamlabsPipePath,
      replayDir: this.opts.streamlabsReplayDir,
      effectivePort: s.streamlabsWsPort || DEFAULT_SLOBS_PORT,
      mode: useWs ? 'ws' : 'pipe',
      tokenSet: Boolean(s.streamlabsWsToken),
    };
  }

  /** Перед показом: адреса онлайн-медиа и озвучка текста зрителя. */
  private async prepareItem(item: PlayItem): Promise<PlayItem> {
    const it = await this.finder.prepare(item);
    if (!it.ttsText || it.tts) return it;
    const s = this.db.getSettings();
    try {
      const voices = await this.tts.voices().catch(() => []);
      const voice = chooseVoice(voices, { lang: it.ttsLang ?? 'ru', alias: it.ttsAlias ?? null }, s);
      const name = await this.tts.synth(it.ttsText, voice, s.ttsRate);
      return { ...it, tts: { url: `/tts/${name}`, ms: wavDurationMs(path.join(this.opts.paths.dataDir, 'tts', name)) } };
    } catch (e) {
      // Без озвучки: если есть звук или видео — играем их, иначе оповещение не состоится.
      this.journal('warn', 'tts', `«${it.rewardTitle}»: ${(e as Error).message}`);
      if (!it.visual && !it.audio) throw e;
      return it;
    }
  }

  // ---------------- Награды только в эфире (1.7.0) ----------------
  private liveChain: Promise<void> = Promise.resolve();

  /** Поставить в очередь: эфир начался (true), закончился (false) или узнать у Twitch (null). */
  queueRewardsLive(live: boolean | null): Promise<void> {
    this.liveChain = this.liveChain.then(() => this.applyRewardsLive(live)).catch((e) => this.log.warn('Награды только в эфире: ошибка', e));
    return this.liveChain;
  }

  /**
   * Вне эфира — награды бота на паузе в Twitch, в эфире — доступны. Бот снимает с паузы только те награды,
   * которые сам поставил на паузу (список — meta rewards_paused_offline): ручную паузу стримера не трогает.
   */
  private async applyRewardsLive(live: boolean | null): Promise<void> {
    const user = this.auth.user;
    if (!user?.id || this.auth.state.status !== 'ok' || !this.auth.hasScope(SCOPE_MANAGE)) return;
    const s = this.db.getSettings();
    let mine: string[] = [];
    try { mine = JSON.parse(this.db.getMeta('rewards_paused_offline') ?? '[]') as string[]; } catch { mine = []; }
    if (!s.rewardsOnlyLive && !mine.length) return;
    if (live === null) {
      const st = await this.helix.getStream(user.id);
      live = !!st && st.type === 'live';
    }
    if (s.rewardsOnlyLive && !live) {
      let n = 0;
      for (const r of this.db.listRewards().filter((x) => x.manageable)) {
        let raw: { is_paused?: boolean } = {};
        try { raw = JSON.parse(r.raw || '{}'); } catch { /* */ }
        if (raw.is_paused || mine.includes(r.id)) continue;
        try { await this.updateOwnReward(r.id, { is_paused: true }); mine.push(r.id); n++; } catch (e) { this.log.warn(`Пауза награды «${r.title}» не удалась`, e); }
      }
      if (n) this.journal('info', 'reward', `Эфира нет — награды бота на паузе в Twitch (${n})`);
    } else if (mine.length) {
      let n = 0;
      const keep: string[] = [];
      for (const id of mine) {
        if (!this.db.getReward(id)?.manageable) continue;
        try { await this.updateOwnReward(id, { is_paused: false }); n++; } catch (e) { keep.push(id); this.log.warn(`Снятие паузы с награды ${id} не удалось`, e); }
      }
      mine = keep;
      if (n) this.journal('info', 'reward', live ? `Эфир начался — награды бота снова доступны (${n})` : `Награды бота сняты с паузы (${n})`);
    }
    this.db.setMeta('rewards_paused_offline', JSON.stringify(mine));
  }

  /** Шаутаут каналу (после рейда): карточка канала в чате стримера (1.7.0). */
  async shoutout(uid: string, name: string): Promise<void> {
    const user = this.auth.user;
    if (!user?.id || this.auth.state.status !== 'ok') throw new Error('Бот не вошёл в Twitch');
    if (!/^\d{1,20}$/.test(uid)) throw new Error('Неизвестный канал');
    if (!this.auth.hasScope(SCOPE_SHOUTOUTS)) throw new Error('Нет разрешения на шаутаут: «Настройки» → «Войти заново»');
    try {
      await this.helix.sendShoutout(user.id, uid);
    } catch (e) {
      if (e instanceof HelixError && e.status === 429) throw new Error('Twitch разрешает шаутаут не чаще раза в 2 минуты и одному каналу — раз в час. Попробуйте позже.');
      if (e instanceof HelixError && e.status === 400) throw new Error('Шаутаут работает только во время эфира');
      if (e instanceof HelixError && (e.status === 401 || e.status === 403)) throw new Error('Нет разрешения на шаутаут: «Настройки» → «Войти заново»');
      throw e;
    }
    this.stats.markShoutout(uid);
    this.journal('info', 'shoutout', `Шаутаут: ${name || uid}`);
  }

  /** Метка в записи трансляции из дока (1.7.0). */
  async createMarker(): Promise<{ position: number }> {
    const user = this.auth.user;
    if (!user?.id || this.auth.state.status !== 'ok') throw new Error('Бот не вошёл в Twitch');
    if (!this.auth.hasScope(SCOPE_MARKERS)) throw new Error('Нет разрешения ставить метки: «Настройки» → «Войти заново»');
    try {
      const m = await this.helix.createStreamMarker(user.id, 'Twitch Alert Bot');
      this.stats.noteMarker(Number(m?.position_seconds) || 0);
      return { position: Number(m?.position_seconds) || 0 };
    } catch (e) {
      if (e instanceof HelixError && (e.status === 404 || e.status === 400)) throw new Error('Метку можно поставить только во время эфира (и если на Twitch включено сохранение трансляций)');
      if (e instanceof HelixError && (e.status === 401 || e.status === 403)) throw new Error('Нет разрешения ставить метки: «Настройки» → «Войти заново»');
      throw e;
    }
  }

  /** Награда для озвучки (1.8.0): в Twitch — с вводом текста, в боте — включена, с озвучкой. */
  async createTtsReward(cost: number): Promise<{ id: string; title: string }> {
    const r = await this.createReward({
      title: tr('🗣 Скажи голосом', this.lang), cost, inputRequired: true, cooldownSec: 30,
      prompt: tr('Напишите текст — бот прочитает его вслух. Голос можно выбрать: [Павел] или [Ирина] в начале. Без мата, ссылок и оскорблений.', this.lang),
    });
    this.db.updateRewardConfig(r.id, { tts: 1, bot_enabled: 1 });
    this.hub.broadcastPanel({ type: 'invalidate', what: 'rewards' });
    return r;
  }

  /** Проверка голоса из панели: только озвучка, без награды. */
  testTts(text: string): { ok: true } | { ok: false; error: string } {
    const s = this.db.getSettings();
    const prep = ttsPrepare(tr('Тест', this.lang), text, { template: s.ttsTemplate, templateEn: s.ttsTemplateEn, viewerVoice: s.ttsViewerVoice, maxChars: s.ttsMaxChars, filter: s.ttsFilter, bannedWords: s.ttsBannedWords });
    if (!prep) return { ok: false, error: 'Нечего озвучивать' };
    const r = this.queue.enqueue({
      id: `test-${crypto.randomUUID()}`, redemptionId: null, rewardId: '', rewardTitle: tr('Проверка озвучки', this.lang), userName: tr('Тест', this.lang), userInput: text,
      visual: null, audio: null, volume: 1, durationMs: 0, delayMs: 0, caption: null, ttsText: prep.text, ttsLang: prep.lang, ttsAlias: prep.alias, source: 'test', createdAt: Date.now(),
    });
    return r.ok ? { ok: true } : { ok: false, error: r.reason };
  }

  // ---------------- 1.9.0: проверка текста, счётчики, Telegram, резервная копия ----------------

  /** Решение стримера по тексту, ждущему проверки (док или главная панели). */
  decideHeld(id: string, action: 'voice' | 'mute' | 'reject'): void {
    const item = this.queue.snapshot().held.find((x) => x.id === id);
    const r = this.queue.decide(id, action);
    if (!r.ok) throw new Error(r.reason);
    if (!item) return;
    const rejected = action === 'reject' || (action === 'mute' && !item.hasMedia);
    if (!rejected) {
      this.db.setRedemptionStatus(item.id, 'queued', action === 'mute' ? 'Без озвучки (решение стримера)' : '');
      this.hub.broadcastPanel({ type: 'invalidate', what: 'redemptions' });
    }
    this.journal('info', 'redemption', rejected ? `Текст от ${item.userName} отклонён` : action === 'voice' ? `Текст от ${item.userName} одобрен — будет озвучен` : `«${item.rewardTitle}» от ${item.userName} — без озвучки`);
  }

  /** Счётчики изменились — док, overlay и панель обновятся. */
  countersChanged(): void {
    this.hub.broadcastStats(this.statsPayload());
    this.hub.broadcastPanel({ type: 'invalidate', what: 'counters' });
  }

  /** Отправить итоги стрима в Telegram. force — по кнопке в панели. */
  async sendSummaryToTelegram(sum: StreamSummary, force: boolean): Promise<void> {
    const s = this.db.getSettings();
    if (!force && !s.telegramEnabled) return;
    if (!s.telegramToken || !s.telegramChatId) {
      if (force) throw new Error('Сначала вставьте токен бота и выберите чат');
      this.journal('warn', 'telegram', 'Итоги стрима не отправлены в Telegram: не указан токен бота или чат');
      return;
    }
    let sent: Record<string, { chat: string; msg: number }> = {};
    try { sent = JSON.parse(this.db.getMeta('telegram_sent') ?? '{}'); } catch { sent = {}; }
    const text = summaryText(sum, this.lang);
    try {
      const prev = sent[sum.id];
      if (prev && prev.chat === s.telegramChatId && !force) {
        await this.telegram.edit(s.telegramToken, s.telegramChatId, prev.msg, text);
      } else {
        const msg = await this.telegram.send(s.telegramToken, s.telegramChatId, text);
        sent[sum.id] = { chat: s.telegramChatId, msg };
        const keys = Object.keys(sent);
        for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete sent[k];
        this.db.setMeta('telegram_sent', JSON.stringify(sent));
      }
      this.journal('info', 'telegram', 'Итоги стрима отправлены в Telegram');
    } catch (e) {
      this.journal('warn', 'telegram', `Итоги стрима не отправлены в Telegram: ${(e as Error).message}`);
      throw e;
    }
  }

  /** Проверка из панели: тестовое сообщение (и итоги прошлого стрима, если есть). */
  async telegramTest(): Promise<{ withSummary: boolean }> {
    const s = this.db.getSettings();
    if (!s.telegramToken || !s.telegramChatId) throw new Error('Сначала вставьте токен бота и выберите чат');
    const last = this.stats.history(1)[0] as StreamSummary | undefined;
    const head = tr('✅ Twitch Alert Bot подключён: итоги будут приходить сюда после каждого стрима.', this.lang);
    await this.telegram.send(s.telegramToken, s.telegramChatId, last ? `${head}

${summaryText(last, this.lang)}` : head);
    return { withSummary: !!last };
  }

  async telegramChats(): Promise<TelegramChat[]> {
    const s = this.db.getSettings();
    if (!s.telegramToken) throw new Error('Сначала вставьте токен бота');
    return this.telegram.chats(s.telegramToken);
  }

  /** Резервная копия в data\backups. */
  createBackup(kind: 'backup' | 'before-restore' = 'backup') {
    const r = createBackup({ db: this.db.raw, dataDir: this.opts.paths.dataDir, mediaDir: this.opts.paths.mediaDir, version: APP_VERSION }, kind);
    this.journal('info', 'backup', kind === 'backup'
      ? `Резервная копия создана: ${r.name} (${(r.size / 1048576).toFixed(1)} МБ, медиафайлов: ${r.files})`
      : `Перед восстановлением сохранена копия текущих данных: ${r.name}`);
    return r;
  }

  /** Снимок статистики для дока и overlay (с оформлением overlay и языком). */
  statsPayload(): Record<string, unknown> {
    const s = this.db.getSettings();
    const v = this.stats.view();
    return {
      type: 'stats',
      lang: this.lang,
      // Док и overlay перезагружаются, если бот обновился (иначе в OBS осталась бы старая версия страницы).
      version: APP_VERSION,
      stats: { ...v, obs: { ...v.obs, message: v.obs.message ? tr(v.obs.message, this.lang) : '' } },
      // Очередь оповещений — для дока (что играет, кто ждёт, «Пропустить» / «Пауза»).
      queue: this.queue.snapshot(),
      tts: { enabled: s.ttsEnabled, review: s.ttsReview },
      // 2.0.0: палитра — док OBS оформлен так же, как панель.
      theme: s.panelTheme,
      // 1.9.0: счётчики (кнопки в доке, числа на экране стрима).
      counters: this.counters.all(),
      // 2.3.0: кнопка «Момент!» и сколько моментов за стрим.
      moments: this.momentsDock(),
      // 2.2.0: кнопки действий в OBS и что идёт сейчас.
      actions: {
        buttons: this.actions.all().filter((a) => a.button && a.enabled).map((a) => ({ id: a.id, name: a.name, color: a.color })),
        runs: this.actions.runsView(),
      },
      counterOverlay: { style: s.counterStyle, scale: s.counterScale },
      overlay: {
        fields: s.statsOverlayFields.split(',').filter(Boolean), layout: s.statsOverlayLayout, style: s.statsOverlayStyle,
        labels: s.statsOverlayLabels, scale: s.statsOverlayScale,
      },
    };
  }

  // ---------------- Моменты и шортсы (2.3.0) ----------------

  /** Видео моментов: связь с OBS — только пока идёт эфир (по данным Twitch или открытого дока). */
  syncMomentsObs(): void {
    if (this.stopping) return;
    this.stats.keepObs('moments', this.moments.needsObs() && this.stats.isLive());
  }

  /** Клип на Twitch (последние секунды эфира). */
  private async createClip(): Promise<{ id: string; url: string }> {
    const user = this.auth.user;
    if (!user?.id || this.auth.state.status !== 'ok') throw new Error('Бот не вошёл в Twitch');
    if (!this.auth.hasScope(SCOPE_CLIPS)) throw new Error('нет разрешения создавать клипы — «Настройки» → «Войти заново»');
    try {
      const r = await this.helix.request<{ data: Array<{ id: string; edit_url: string }> }>('POST', '/clips', { broadcaster_id: user.id });
      const id = r.data?.[0]?.id;
      if (!id) throw new Error('Twitch не вернул клип');
      return { id, url: `https://clips.twitch.tv/${id}` };
    } catch (e) {
      if (e instanceof HelixError && e.status === 404) throw new Error('клип можно сделать только во время эфира');
      if (e instanceof HelixError && (e.status === 401 || e.status === 403)) throw new Error('нет разрешения создавать клипы — «Настройки» → «Войти заново»');
      throw e;
    }
  }

  momentsView() {
    const list = this.moments.all();
    const cur = this.stats.sessionInfo();
    const hist = this.stats.history(60);
    const ids = [...new Set(list.map((m) => m.stream))];
    const streams = ids.map((id) => {
      if (cur && id === cur.id) return { id, startedAt: cur.startedAt, endedAt: null as number | null, live: true };
      const h = hist.find((x) => x.id === id);
      const mine = list.filter((m) => m.stream === id);
      return { id, startedAt: h?.startedAt ?? Math.min(...mine.map((m) => m.at)), endedAt: h?.endedAt ?? Math.max(...mine.map((m) => m.at)), live: false };
    });
    const ff = this.ffmpeg.status();
    const wh = this.whisper.status();
    return {
      cfg: this.moments.config(), list: list.slice(0, 300), shorts: this.moments.allShorts(), job: this.moments.job, streams,
      ffmpeg: { ...ff, step: ff.step ? tr(ff.step, this.lang) : '' },
      whisper: { ...wh, step: wh.step ? tr(wh.step, this.lang) : '' },
      app: this.db.getSettings().streamApp, obs: this.stats.obs.state, live: this.stats.isLive(),
      channel: this.auth.state.status === 'ok' ? this.auth.user?.login ?? '' : '',
      canClip: this.auth.hasScope(SCOPE_CLIPS), canMarker: this.auth.hasScope(SCOPE_MARKERS),
    };
  }

  /** Для дока: кнопка «Момент!» и моменты этого стрима. */
  private momentsDock() {
    const cur = this.stats.sessionInfo();
    const cfg = this.moments.config();
    const mine = cur ? this.moments.all().filter((m) => m.stream === cur.id) : [];
    return { button: cfg.manual, count: mine.length, last: mine.slice(0, 3).map((m) => ({ id: m.id, reason: m.reason, offset: m.offset, detail: m.detail, video: m.videoState })) };
  }

  // ---------------- Действия в OBS (2.2.0) ----------------

  private inventoryCache: { at: number; data: ObsInventory } | null = null;

  actionsView() {
    const s = this.db.getSettings();
    return {
      list: this.actions.all(), safety: this.actions.getSafety(), runs: this.actions.runsView(), history: this.actions.historyView(),
      obs: { app: s.streamApp, state: this.stats.obs.state, message: this.stats.obs.message ? tr(this.stats.obs.message, this.lang) : '', version: this.stats.obs.version },
    };
  }

  /** Сцены, источники и фильтры OBS / Streamlabs для выпадающих списков (кэш 5 с). */
  async obsInventory(): Promise<ObsInventory> {
    const isSl = this.db.getSettings().streamApp === 'streamlabs';
    if (this.stats.obs.state !== 'ok') throw new Error(isSl ? 'Нет связи со Streamlabs' : 'Нет связи с OBS');
    if (this.inventoryCache && Date.now() - this.inventoryCache.at < 5000) return this.inventoryCache.data;
    const data = await obsInventory(this.stats.obs);
    this.inventoryCache = { at: Date.now(), data };
    return data;
  }

  /** Подключиться к OBS, пока открыта страница «Действия» (чтобы выбрать сцены ещё до первого действия). */
  wantObsFor(ms: number): void {
    this.stats.keepObs('page', true);
    if (this.obsWantTimer) clearTimeout(this.obsWantTimer);
    this.obsWantTimer = setTimeout(() => { this.obsWantTimer = null; this.stats.keepObs('page', false); }, ms);
    this.obsWantTimer.unref();
  }
  private obsWantTimer: NodeJS.Timeout | null = null;

  // ---------------- Общий чат (2.1.0) ----------------

  /** Расход квоты YouTube API за сегодняшние «тихоокеанские» сутки. */
  youtubeUnits(): number {
    try { const j = JSON.parse(this.db.getMeta('youtube_quota') ?? '') as { day: string; units: number }; return j.day === quotaDay() ? Number(j.units) || 0 : 0; } catch { return 0; }
  }
  private spendYoutube(n: number): number {
    const units = this.youtubeUnits() + n;
    this.db.setMeta('youtube_quota', JSON.stringify({ day: quotaDay(), units }));
    return units;
  }

  /** Состояние площадок общего чата — для панели и дока. */
  chatStatus() {
    const s = this.db.getSettings();
    const ok = this.auth.state.status === 'ok';
    return {
      twitch: { enabled: s.chatTwitch, loggedIn: ok, login: this.auth.user?.login ?? '', read: ok && this.auth.hasScope(SCOPE_CHAT_READ), write: ok && this.auth.hasScope(SCOPE_CHAT_WRITE) },
      youtube: { enabled: s.chatYoutube, configured: !!(s.youtubeClientId && s.youtubeClientSecret), auth: this.youtubeAuth.state, chat: this.youtube.state },
      kick: { enabled: s.chatKick, channel: s.kickChannel, chat: this.kickChat.state },
      vk: { enabled: s.chatVk, channel: s.vkChannel, chat: this.vkLiveChat.state },
      overlay: s.chatOverlay,
    };
  }

  private chatView() {
    const s = this.db.getSettings();
    return { mode: s.chatOverlay, style: s.chatOverlayStyle, scale: s.chatOverlayScale, hideSec: s.chatOverlayHideSec };
  }

  /** Первое сообщение странице чата: лента (экрану — только то, что можно показать зрителям), оформление, состояние. */
  chatInit(kind: ChatKind, _preview = false): Record<string, unknown> {
    const view = this.chatView();
    const all = this.chat.list();
    return {
      type: 'chat-init', version: APP_VERSION, lang: this.lang, theme: this.db.getSettings().panelTheme, view,
      status: localize(this.chatStatus(), this.lang),
      messages: kind === 'dock' ? all : all.filter((m) => onScreen(m, view.mode, KNOWN_BOTS)),
    };
  }

  /** Оформление или язык изменились — страницы чата получают всё заново. */
  refreshChatPages(): void {
    this.hub.broadcastChat((kind, preview) => this.chatInit(kind, preview));
  }

  pushChatStatus(): void {
    const st = this.chatStatus();
    this.hub.broadcastChat(() => ({ type: 'chat-status', status: localize(st, this.lang) }));
    this.hub.broadcastPanel({ type: 'chat', chat: st });
  }

  /**
   * Сообщение стримера во все выбранные площадки. В Twitch не уходят ссылки на другие площадки:
   * правила Twitch для одновременной трансляции запрещают направлять зрителей смотреть в другом месте.
   */
  async sendChat(text: string, to: { twitch: boolean; youtube: boolean }): Promise<{ results: Array<{ platform: ChatPlatform; ok: boolean; error?: string }> }> {
    const t = String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!t) throw new Error('Пустое сообщение');
    if ([...t].length > 500) throw new Error('Сообщение длиннее 500 символов');
    if (!to.twitch && !to.youtube) throw new Error('Выберите, куда отправить сообщение');
    const results: Array<{ platform: ChatPlatform; ok: boolean; error?: string }> = [];
    if (to.twitch) {
      try {
        if (hasOtherPlatformLink(t)) throw new Error('В Twitch не отправлено: ссылки на другие площадки в чате Twitch запрещены правилами одновременной трансляции');
        const user = this.auth.user;
        if (this.auth.state.status !== 'ok' || !user?.id) throw new Error('Не выполнен вход в Twitch');
        if (!this.auth.hasScope(SCOPE_CHAT_WRITE)) throw new Error('Нет права писать в чат Twitch — войдите в Twitch заново');
        const r = await this.helix.sendChatMessage(user.id, t);
        if (!r.is_sent) throw new Error(`Twitch не принял сообщение: ${r.drop_reason?.message || r.drop_reason?.code || 'причина не указана'}`);
        results.push({ platform: 'twitch', ok: true });
      } catch (e) { results.push({ platform: 'twitch', ok: false, error: (e as Error).message }); }
    }
    if (to.youtube) {
      try {
        if (!this.db.getSettings().chatYoutube || this.youtubeAuth.state.status !== 'ok') throw new Error('Чат YouTube не подключён');
        await this.youtube.send(t);
        results.push({ platform: 'youtube', ok: true });
      } catch (e) { results.push({ platform: 'youtube', ok: false, error: (e as Error).message }); }
    }
    return { results };
  }

  /** Язык панели и служебных сообщений (из настроек; не выбран — русский). */
  get lang(): Lang { return effectiveLang(this.db.getSettings().language); }

  private translatePostRecent = new Map<string, number>();

  readonly incomingTranslations = new IncomingTranslations({
    target: m => {
      const s = this.db.getSettings();
      if (!s.chatAutoTranslate) return;
      const enabled = { twitch: s.chatTwitch, youtube: s.chatYoutube, kick: s.chatKick, vk: s.chatVk };
      if (!enabled[m.platform]) return;
      return this.lang;
    },
    isIgnored: m => {
      if (KNOWN_BOTS.has(m.user.toLowerCase())) return true;
      const s = this.db.getSettings();
      if (m.platform === 'twitch' && m.userId === this.auth.user?.id) return true;
      if (m.platform === 'youtube' && m.userId === this.youtubeAuth.channelId) return true;
      if ((m.platform === 'kick' || m.platform === 'vk') && m.user.toLowerCase() === (m.platform === 'kick' ? s.kickChannel : s.vkChannel).toLowerCase()) return true;
      return false;
    },
    exists: m => this.chat.list().includes(m),
    moderate: text => checkSafeTranslation(text, { extraWords: this.db.getSettings().ttsBannedWords, blockLinks: true }),
    translate: (text, from, to) => (this.opts.chatTranslate ?? translateLocal)(text, from, to),
    deliver: async (m, body, meta) => {
      if (meta.blocked) {
        const notice = meta.target === 'en' ? '[Translation hidden by filter]' : '[Перевод скрыт фильтром]';
        m.translation = notice;
        this.hub.broadcastChat(kind => kind === 'dock' ? { type: 'chat-translation', platform: m.platform, id: m.id, text: notice } : null);
        this.log.warn(`Chat translation blocked (${meta.reason ?? 'filter'}) for ${m.platform}:${m.user}`);
        return;
      }
      const dockLabel = meta.target === 'en' ? '[EN translation] ' : '[RU перевод] ';
      const dockText = dockLabel + body;
      m.translation = dockText;
      this.hub.broadcastChat(kind => kind === 'dock' ? { type: 'chat-translation', platform: m.platform, id: m.id, text: dockText } : null);
      if (m.platform === 'twitch' || m.platform === 'youtube') {
        const pubLabel = m.platform === 'twitch'
          ? (meta.target === 'en' ? `[EN · @${m.user}] ` : `[RU · @${m.user}] `)
          : dockLabel;
        const limit = m.platform === 'youtube' ? 200 : 500;
        const pubChars = [...(pubLabel + body)];
        const pubText = pubChars.length > limit ? pubChars.slice(0, limit - 1).join('') + '…' : pubChars.join('');
        const now = Date.now();
        for (const [k, ts] of this.translatePostRecent) if (now - ts >= 31_000) this.translatePostRecent.delete(k);
        const dupKey = `${m.platform}:${pubText}`;
        if (this.translatePostRecent.has(dupKey)) return;
        this.translatePostRecent.set(dupKey, now);
        const { results } = await this.sendChat(pubText, { twitch: m.platform === 'twitch', youtube: m.platform === 'youtube' });
        for (const result of results) if (!result.ok) this.log.warn(result.error || 'Chat translation delivery failed');
      }
    },
    onError: error => this.log.warn('Chat translation failed', error),
  });

  private draftTranslations = 0;
  async translateChatDraft(text: unknown) {
    if (this.draftTranslations >= 2) throw new Error(this.lang === 'en' ? 'Translator busy. Try again shortly.' : 'Переводчик занят. Попробуйте чуть позже.');
    this.draftTranslations++;
    try { return await translateDraft(text, this.opts.chatTranslate ?? translateLocal, this.lang); }
    finally { this.draftTranslations--; }
  }

  private wire(): void {
    this.chat.on('add', (m: ChatMessage) => { void this.incomingTranslations.receive(m); });
    this.hub.panelTransform = (msg) => localize(msg, this.lang);
    this.hub.onOverlayResult = (oid, itemId, result, msg) => this.queue.report(oid, itemId, result, msg);
    this.hub.onOverlayConnected = () => { this.queue.overlayConnected(); this.pushStatus(); };
    this.hub.onOverlayDisconnected = (id) => { this.queue.overlayDisconnected(id); this.pushStatus(); };
    this.hub.onOverlayFallback = (itemId, message) => {
      const cur = this.queue.snapshot().current;
      const title = cur && cur.id === itemId ? cur.rewardTitle : 'оповещение';
      this.journal('warn', 'online', `«${title}»: онлайн-медиа не загрузилось в ${STREAM_APPS[this.db.getSettings().streamApp].short} (${message || 'ошибка'}) — сыграл запасной звук`);
    };
    this.hub.onMediaProbe = (mediaId, ok, durationMs, message) => {
      const m = this.db.getMedia(mediaId);
      if (!m) return;
      // Предпросмотр в браузере панели снимает только свою же ошибку: ошибку из OBS/Streamlabs (другой движок, меньше кодеков) он не отменяет.
      const ownError = m.status === 'broken' && (m.status_msg.startsWith('Браузер не может') || m.status_msg.includes('Браузер панели тоже'));
      if (ok) this.db.updateMediaStatus(mediaId, ownError ? 'ok' : m.status, ownError ? '' : m.status_msg, durationMs);
      else if (m.status === 'warning' && isCodecMessage(m.status_msg)) {
        // Кодек уже назван при загрузке — сохраняем причину, но перекодировать в панели не выйдет.
        const reason = m.status_msg.replace(/ Нажмите «Перекодировать».*$/, '');
        this.db.updateMediaStatus(mediaId, 'broken', `${reason} Браузер панели тоже не может его прочитать — перекодируйте файл бесплатной программой HandBrake в MP4 (H.264 + AAC) и загрузите заново.`);
      } else this.db.updateMediaStatus(mediaId, 'broken', `Браузер не может воспроизвести файл: ${message}`);
      this.hub.broadcastPanel({ type: 'invalidate', what: 'media' });
    };

    this.hub.getChatInit = (kind, preview) => this.chatInit(kind, preview);
    this.hub.onChatClients = () => { this.youtube.kick(); this.pushChatStatus(); };
    this.chat.on('add', (m: ChatMessage) => {
      const mode = this.db.getSettings().chatOverlay;
      this.hub.broadcastChat((kind) => (kind === 'dock' || onScreen(m, mode, KNOWN_BOTS) ? { type: 'chat-msg', msg: m } : null));
    });
    this.chat.on('remove', (platform: ChatPlatform, ids: string[]) => this.hub.broadcastChat(() => ({ type: 'chat-del', platform, ids })));
    this.chat.on('clear', (platform: ChatPlatform | null) => this.hub.broadcastChat(() => ({ type: 'chat-clear', platform })));
    this.youtubeAuth.on('state', () => this.pushChatStatus());
    this.youtubeAuth.on('logged_in', () => { this.youtube.reset(); this.youtube.kick(); this.journal('info', 'chat', `Чат YouTube: вход выполнен (${this.youtubeAuth.state.status === 'ok' ? this.youtubeAuth.state.channel : ''})`); });
    this.youtubeAuth.on('logged_out', () => { this.youtube.reset(); this.youtube.kick(); });
    this.youtube.on('state', () => this.pushChatStatus());
    this.chat.on('add', (m: ChatMessage) => {
      if (m.platform !== 'twitch' && m.platform !== 'youtube') return;
      this.actions.onChat(m);
      this.moments.onChat(m);
    });
    this.moments.on('change', () => {
      this.syncMomentsObs();
      this.hub.broadcastPanel({ type: 'moments', moments: this.momentsView() });
      if (this.hub.statsClientCount > 0) this.hub.broadcastStats(this.statsPayload());
    });
    this.ffmpeg.on('status', (st: { installed: boolean; busy: boolean; error: string }) => {
      if (!st.busy && st.error) this.journal('error', 'moment', `ffmpeg не установлен: ${st.error}`);
      if (!st.busy && st.installed) void this.moments.fillThumbs();
      this.hub.broadcastPanel({ type: 'moments', moments: this.momentsView() });
    });
    this.whisper.on('status', (st: { installed: boolean; busy: boolean; error: string }) => {
      if (!st.busy && st.error) this.journal('error', 'moment', `Распознавание речи не установлено: ${st.error}`);
      else if (!st.busy && st.installed) this.journal('info', 'moment', 'Распознавание речи установлено — субтитры в редакторе шортса');
      this.hub.broadcastPanel({ type: 'moments', moments: this.momentsView() });
    });
    // Эфир начался в OBS (или бот подключился посреди эфира) — включить буфер повтора для видео моментов.
    this.stats.obs.on('stream', (on: boolean) => { if (on) void this.moments.ensureReplay(); });
    this.stats.obs.on('state', (st: string) => { if (st === 'ok' && this.stats.isLive()) void this.moments.ensureReplay(); });

    this.actions.on('change', () => {
      if (this.stopping) return;
      this.stats.keepObs('actions', this.actions.needsObs());
      this.hub.broadcastPanel({ type: 'actions', actions: this.actionsView() });
      if (this.hub.statsClientCount > 0) this.hub.broadcastStats(this.statsPayload());
    });
    this.stats.obs.on('state', () => { if (this.stopping) return; this.inventoryCache = null; this.hub.broadcastPanel({ type: 'actions', actions: this.actionsView() }); });

    this.hub.getStatsPayload = () => this.statsPayload();
    this.hub.onStatsClients = (n) => this.stats.setClients(n);
    this.stats.on('update', () => { if (this.stopping) return; this.syncMomentsObs(); this.hub.broadcastStats(this.statsPayload()); });
    this.stats.obs.on('state', (st: string, msg: string) => {
      if (st === 'auth_failed') {
        const isSl = this.db.getSettings().streamApp === 'streamlabs';
        this.journal('warn', 'obs', isSl
          ? `${msg}. Проверьте токен в «OBS / Streamlabs» → «Подключение к Streamlabs».`
          : `${msg}. Проверьте пароль в «OBS / Streamlabs» → «Подключение к OBS».`);
      }
    });

    this.queue.on('change', (snap) => {
      this.hub.broadcastPanel({ type: 'queue', queue: snap });
      if (this.hub.statsClientCount > 0) this.hub.broadcastStats(this.statsPayload());
    });
    this.router.on('redemption', () => this.hub.broadcastPanel({ type: 'invalidate', what: 'redemptions' }));

    this.auth.on('state', () => { this.pushStatus(); this.stats.authChanged(); this.pushChatStatus(); });
    this.auth.on('logged_in', () => {
      this.syncRewards().then(() => this.queueRewardsLive(null)).catch((e) => this.log.warn('Синхронизация наград не удалась', e));
      this.eventsub.restart();
    });
    this.auth.on('logged_out', (reason: 'expired' | 'manual') => {
      void this.eventsub.stop();
      if (reason === 'expired') this.journal('error', 'auth', 'Требуется повторный вход в Twitch: события наград не принимаются');
      else this.journal('info', 'auth', 'Выполнен выход из Twitch');
    });

    this.eventsub.on('status', () => this.pushStatus());
    this.eventsub.on('notification', (msg) => {
      const mid = msg.metadata?.message_id;
      if (mid) {
        if (this.seenNotifications.has(mid)) return;
        this.seenNotifications.add(mid);
        if (this.seenNotifications.size > 1000) this.seenNotifications.delete(this.seenNotifications.values().next().value as string);
      }
      const st = msg.metadata?.subscription_type;
      if (st === 'stream.online' || st === 'stream.offline') this.queueRewardsLive(st === 'stream.online');
      if (st === 'stream.online' || st === 'stream.offline') setTimeout(() => this.syncMomentsObs(), 0);
      if (st === 'channel.raid' && this.db.getSettings().autoShoutout) {
        const ev = (msg.payload.event ?? {}) as { from_broadcaster_user_id?: string; from_broadcaster_user_name?: string };
        // Через несколько секунд: рейдеры успевают зайти и увидеть карточку.
        if (ev.from_broadcaster_user_id) setTimeout(() => {
          this.shoutout(String(ev.from_broadcaster_user_id), String(ev.from_broadcaster_user_name ?? ''))
            .catch((e) => this.journal('warn', 'shoutout', `Шаутаут ${ev.from_broadcaster_user_name ?? ''}: ${(e as Error).message}`));
        }, this.opts.shoutoutDelayMs ?? 5000).unref();
      }
      if (st === 'channel.raid' || st === 'channel.subscription.gift') this.moments.onEvent(st, (msg.payload.event ?? {}) as Record<string, unknown>);
      if (STATS_EVENT_TYPES.has(st)) { this.stats.handleNotification(msg); return; }
      if (CHAT_EVENT_TYPES.has(st)) {
        if (this.db.getSettings().chatTwitch || st !== 'channel.chat.message') applyTwitchChatEvent(this.chat, st, (msg.payload.event ?? {}) as Record<string, unknown>);
        return;
      }
      if (msg.metadata?.subscription_type === 'channel.channel_points_custom_reward_redemption.add') {
        const ev = (msg.payload.event ?? {}) as { id?: string; user_name?: string; user_login?: string; reward?: { title?: string } };
        // Повторная доставка того же погашения в ленту не попадает.
        if (ev.id && !this.db.hasRedemption(ev.id)) {
          this.stats.noteRedemption(String(ev.user_name || ev.user_login || ''), String(ev.reward?.title ?? ''));
          if (this.db.getSettings().mode !== 'observe') this.moments.onRedemption(String((ev.reward as { id?: string } | undefined)?.id ?? ''), String(ev.reward?.title ?? ''), String(ev.user_name || ev.user_login || ''));
        }
      }
      this.router.handleNotification(msg);
    });
    this.eventsub.on('revocation', (msg) => {
      const sub = msg.payload.subscription;
      const reasons: Record<string, string> = {
        authorization_revoked: 'доступ приложения отозван в настройках Twitch',
        user_removed: 'пользователь удалён или заблокирован',
        version_removed: 'версия подписки больше не поддерживается Twitch',
      };
      this.journal('error', 'eventsub', `Twitch отменил подписку на награды: ${reasons[sub?.status] ?? sub?.status}. Переподключаюсь.`);
      if (sub?.status === 'authorization_revoked') { this.auth.validate().catch(() => {}); return; }
      // Пробуем создать подписку заново на новой сессии.
      if (this.revocationTimer) return; // перезапуск уже запланирован
      this.revocationTimer = setTimeout(() => { this.revocationTimer = null; this.eventsub.restart(); }, 5000);
      this.revocationTimer.unref();
    });
    this.eventsub.on('disconnected', () => this.journal('warn', 'eventsub', 'Соединение с Twitch EventSub потеряно, переподключаюсь…'));
    this.eventsub.on('session', ({ gapStartedAt }: { gapStartedAt: number | null }) => {
      this.journal('info', 'eventsub', gapStartedAt ? 'Соединение с Twitch EventSub восстановлено' : 'Подключено к Twitch EventSub');
      if (gapStartedAt) void this.queueRewardsLive(null);
      if (gapStartedAt) this.router.recoverGap(gapStartedAt, Date.now()).catch((e) => this.log.warn('Восстановление пропущенных событий не удалось', e));
    });
    this.eventsub.on('fatal', (e: Error) => this.journal('error', 'eventsub', `Подписка на события невозможна: ${e.message}`));
  }

  /** Создание подписки на погашения на новой сессии EventSub (без дубликатов). */
  private async subscribe(sessionId: string): Promise<void> {
    if (this.subscribedSessions.has(sessionId)) return;
    const user = this.auth.user;
    if (!user?.id) throw Object.assign(new Error('Не выполнен вход в Twitch'), { needsLogin: true });
    try {
      await this.helix.createEventSubSubscription(REDEMPTION_TYPE, REDEMPTION_VERSION, { broadcaster_user_id: user.id }, sessionId);
    } catch (e) {
      if (e instanceof HelixError && e.status === 409) { this.subscribedSessions.add(sessionId); return; } // уже существует
      throw e;
    }
    this.subscribedSessions.add(sessionId);
    if (this.subscribedSessions.size > 20) this.subscribedSessions = new Set([sessionId]);
    // Подписки статистики — без ожидания и без влияния на награды: нет права — просто пропускаем.
    void this.subscribeStats(sessionId, user.id);
    // Чистим «мёртвые» websocket-подписки прошлых сессий (best effort, не блокирует).
    this.cleanupSubscriptions(sessionId).catch(() => {});
  }

  private async subscribeStats(sessionId: string, uid: string): Promise<void> {
    for (const e of [...STATS_EVENTS, ...CHAT_EVENTS]) {
      if (e.scope && !this.auth.hasScope(e.scope)) continue;
      try { await this.helix.createEventSubSubscription(e.type, e.version, e.condition(uid), sessionId); } catch (err) {
        if (!(err instanceof HelixError && err.status === 409)) this.log.info(`Статистика: подписка ${e.type} не создана: ${(err as Error).message}`);
      }
    }
  }

  private async cleanupSubscriptions(currentSession: string): Promise<void> {
    const subs = await this.helix.getEventSubSubscriptions();
    for (const s of subs) {
      if (s.transport.method === 'websocket' && (s.type === REDEMPTION_TYPE || STATS_EVENT_TYPES.has(s.type) || CHAT_EVENT_TYPES.has(s.type)) && s.transport.session_id !== currentSession && s.status !== 'enabled') {
        await this.helix.deleteEventSubSubscription(s.id).catch(() => {});
      }
    }
  }

  /**
   * Ключи Klipy и Freesound: в базе — зашифрованы, в памяти — открыты. При запуске расшифровываем,
   * а ключи, сохранённые открытым текстом версиями до 1.4.1, шифруем.
   */
  async loadSecrets(): Promise<void> {
    const prot = this.opts.protector ?? new TestProtector();
    for (const k of SECRET_SETTINGS) {
      const raw = this.db.rawSetting(k);
      if (typeof raw !== 'string' || !raw) continue;
      if (raw.startsWith(ENC_PREFIX)) {
        try { this.db.setSecretPlain(k, await prot.unprotect(raw.slice(ENC_PREFIX.length))); } catch (e) {
          this.log.warn(`Ключ ${k} не расшифровывается`, e);
          if (k === 'obsWsPassword') this.journal('warn', 'settings', 'Не удалось расшифровать пароль OBS WebSocket (например, база перенесена с другого компьютера) — введите его заново в «OBS / Streamlabs» → «Подключение к OBS».');
          else if (k === 'streamlabsWsToken') this.journal('warn', 'settings', 'Не удалось расшифровать токен Streamlabs (например, база перенесена с другого компьютера) — введите его заново в «OBS / Streamlabs» → «Подключение к Streamlabs».');
          else if (k === 'telegramToken') this.journal('warn', 'settings', 'Не удалось расшифровать токен бота Telegram (например, база перенесена с другого компьютера) — вставьте его заново в «Стрим» → «Telegram».');
          else if (k === 'youtubeClientSecret') this.journal('warn', 'settings', 'Не удалось расшифровать Client secret Google (например, база перенесена с другого компьютера) — вставьте его заново в «Чат» → «Площадки».');
          else this.journal('warn', 'settings', `Не удалось расшифровать ключ ${k === 'klipyApiKey' ? 'Klipy' : 'Freesound'} (например, база перенесена с другого компьютера) — вставьте его заново в «Настройки» → «Ключи сервисов».`);
        }
      } else {
        try { await this.saveSecret(k, raw); } catch (e) { this.log.warn(`Ключ ${k} не удалось зашифровать — остаётся как был`, e); }
      }
    }
    this.finder.registerKeys();
  }

  /** Сохранение ключа API: в базу — зашифрованным. Пустая строка — удалить ключ. */
  async saveSecret(key: (typeof SECRET_SETTINGS)[number], plain: string): Promise<void> {
    if (!plain) { this.db.updateSettings({ [key]: '' }); this.db.setSecretPlain(key, ''); return; }
    const enc = await (this.opts.protector ?? new TestProtector()).protect(plain);
    this.db.setSecretPlain(key, plain);
    this.db.updateSettings({ [key]: ENC_PREFIX + enc });
  }

  remoteView() {
    const v = this.remote.view();
    const st = this.remoteLan.status();
    return { ...v, devices: v.devices.map((d) => ({ ...d, online: d.lastSeenAt > Date.now() - 45000 })), listener: st, port: st.port || this.remoteLan.wantedPort(), ips: this.remoteLan.ips };
  }

  pushRemote(): void { this.hub.broadcastPanel({ type: 'remote', remote: this.remoteView() }); }

  /** Настройки пульта из панели: wifiOn, bindIp. Включение и выключение сервера применяются сразу. */
  async setRemoteConfig(b: Record<string, unknown>) {
    if (b.bindIp !== undefined && b.bindIp !== 'auto') await this.remoteLan.refreshAddresses();
    if (b.bindIp !== undefined && b.bindIp !== 'auto' && !this.remoteLan.ips.some(x => x.ip === b.bindIp)) throw new Error('Этого сетевого адреса нет на компьютере');
    this.remote.setConfig({ wifiOn: b.wifiOn, bindIp: b.bindIp });
    await this.remoteLan.apply();
    return this.remoteView();
  }

  /**
   * Новая ссылка для телефона: ключ показывается ТОЛЬКО в этом ответе (в базе — его хеш). Ссылка владельца заменяет прежнюю.
   * Ключ стоит в части адреса после «#»: браузер не отправляет её серверу, она не попадает ни в журналы, ни в Referer.
   */
  async remoteLink(role: 'owner', name?: string, ip?: string) {
    if (!this.remote.wifiOn) throw new Error('Сначала включите «Пульт по Wi-Fi»');
    const st = this.remoteLan.status();
    if (!st.running) throw new Error(st.error || 'Пульт по Wi-Fi не запущен');
    if (ip !== undefined && ip !== st.host) throw new Error('Этого сетевого адреса нет на компьютере');
    const pick = st.host;
    if (!pick) throw new Error('Не найден адрес компьютера в домашней сети. Проверьте, что компьютер подключён к роутеру.');
    const { device, token, replaced } = this.remote.createDevice(role, name);
    this.journal('info', 'remote', replaced.length ? 'Создана ссылка пульта для стримера (прежняя ссылка отключена)' : 'Создана ссылка пульта для стримера');
    return { id: device.id, role, name: device.name, ip: pick, port: st.port, url: `http://${pick}:${st.port}/r#t=${token}` };
  }

  async start(): Promise<void> {
    await this.remoteLan.apply();
    await this.loadSecrets();
    this.refreshLoader();
    await this.auth.init();
    await this.youtubeAuth.init();
    this.youtube.kick();
    this.kickChat.start();
    this.vkLiveChat.start();
    if (this.auth.state.status === 'ok') {
      this.initialSync = this.syncRewards().then(() => this.queueRewardsLive(null)).catch((e) => this.log.warn('Синхронизация наград при старте не удалась', e));
      void this.initialSync.then(() => this.router.reconcileStale(this.bootAt)).catch((e) => this.log.warn('Сверка погашений при старте не удалась', e));
      this.eventsub.start();
    }
    try {
      // Разбор кодеков у старых файлов — один раз после обновления (до 1.3.0 кодеки не проверялись).
      const deep = this.db.getMeta('codec_scan') !== '1';
      const r = this.media.verifyAll(deep);
      if (deep) { this.db.setMeta('codec_scan', '1'); if (r.warnings) this.log.info(`Проверка кодеков: предупреждений — ${r.warnings}`); }
    } catch (e) { this.log.warn('Проверка медиафайлов не удалась', e); }
    const s = this.db.getSettings();
    this.db.cleanup(s.historyRetentionDays);
    this.tts.cleanup();
    this.cleanupTimer = setInterval(() => { try { this.db.cleanup(this.db.getSettings().historyRetentionDays); } catch { /* */ } this.tts.cleanup(); this.moments.cleanup(); }, 6 * 3600_000);
    this.moments.cleanup();
    this.syncMomentsObs();

    this.cleanupTimer.unref();
    const restored = takeRestoreDone(this.opts.paths.dataDir);
    if (restored) this.journal('info', 'backup', `Данные восстановлены из резервной копии от ${new Date(restored.createdAt).toLocaleString('ru-RU')} (версия ${restored.version}, медиафайлов: ${restored.mediaFiles}). Прежние данные сохранены в папке restore-previous.`);
    this.stats.keepObs('actions', this.actions.needsObs());
    this.journal('info', 'startup', `Бот запущен (версия ${APP_VERSION})`);
    if (!this.opts.noAutoUpdateCheck) this.updater.startAuto(() => this.db.getSettings().autoUpdateCheck);
  }

  /** Загрузка списка наград из Twitch. Награды других приложений помечаются как «не управляемые». */
  async syncRewards(): Promise<{ total: number; manageable: number }> {
    const user = this.auth.user;
    if (!user?.id) throw new Error('Не выполнен вход в Twitch');
    let all: HelixReward[];
    try {
      all = await this.helix.getCustomRewards(user.id, false);
    } catch (e) {
      if (e instanceof HelixError && e.status === 403) throw new Error('Twitch: баллы канала доступны только компаньонам и партнёрам');
      throw e;
    }
    const own = new Set((await this.helix.getCustomRewards(user.id, true).catch(() => [] as HelixReward[])).map((r) => r.id));
    for (const r of all) {
      this.db.upsertTwitchReward({ id: r.id, title: r.title, cost: r.cost, prompt: r.prompt, manageable: own.has(r.id), is_enabled: r.is_enabled && !r.is_paused, background_color: r.background_color, raw: r });
    }
    this.db.markRewardsDeletedExcept(all.map((r) => r.id).concat(this.db.listRewards().filter((r) => r.id.startsWith('local-')).map((r) => r.id)));
    this.hub.broadcastPanel({ type: 'invalidate', what: 'rewards' });
    this.log.info(`Награды синхронизированы: всего ${all.length}, созданных ботом ${own.size}`);
    return { total: all.length, manageable: own.size };
  }

  /**
   * Создание копии награды (например, от Sound Alerts) как собственной награды бота.
   * Копия создаётся НА ПАУЗЕ и с изменённым названием (Twitch требует уникальности), чтобы не мешать действующей.
   */
  async cloneReward(rewardId: string, title?: string): Promise<{ id: string; title: string }> {
    const user = this.auth.user;
    if (!user?.id) throw new Error('Не выполнен вход в Twitch');
    if (!this.auth.hasScope(SCOPE_MANAGE)) throw new Error('Нет права управлять наградами. Включите его в настройках и войдите в Twitch заново.');
    const src = this.db.getReward(rewardId);
    if (!src) throw new Error('Награда не найдена');
    const raw = JSON.parse(src.raw || '{}') as Partial<HelixReward>;
    const newTitle = (title?.trim() || `${src.title} ★`).slice(0, 45);
    const body: Record<string, unknown> = {
      title: newTitle, cost: src.cost, prompt: raw.prompt ?? src.prompt, is_enabled: true,
      is_user_input_required: raw.is_user_input_required ?? false,
      should_redemptions_skip_request_queue: raw.should_redemptions_skip_request_queue ?? false,
    };
    if (raw.background_color) body.background_color = raw.background_color;
    if (raw.max_per_stream_setting?.is_enabled) { body.is_max_per_stream_enabled = true; body.max_per_stream = raw.max_per_stream_setting.max_per_stream; }
    if (raw.max_per_user_per_stream_setting?.is_enabled) { body.is_max_per_user_per_stream_enabled = true; body.max_per_user_per_stream = raw.max_per_user_per_stream_setting.max_per_user_per_stream; }
    if (raw.global_cooldown_setting?.is_enabled) { body.is_global_cooldown_enabled = true; body.global_cooldown_seconds = raw.global_cooldown_setting.global_cooldown_seconds; }
    const created = await this.helix.createCustomReward(user.id, body);
    // Ставим на паузу сразу после создания: зрители не смогут её активировать до переключения.
    const paused = await this.helix.updateCustomReward(user.id, created.id, { is_paused: true }).catch(() => created);
    this.db.upsertTwitchReward({ id: created.id, title: created.title, cost: created.cost, prompt: created.prompt, manageable: true, is_enabled: paused.is_enabled && !paused.is_paused, background_color: created.background_color, raw: paused });
    // Переносим настройки медиа из исходной награды; включена в боте (на Twitch она на паузе).
    this.db.updateRewardConfig(created.id, {
      bot_enabled: 1, media_id: src.media_id, sound_id: src.sound_id, video_id: src.video_id, play_mode: src.play_mode, chroma_key: src.chroma_key, tts: src.tts, volume: src.volume, duration_ms: src.duration_ms, delay_ms: src.delay_ms,
      cooldown_sec: src.cooldown_sec, show_caption: src.show_caption, created_by_bot: 1,
    });
    this.journal('info', 'migration', `Создана копия награды «${src.title}» → «${created.title}» (на паузе)`);
    this.hub.broadcastPanel({ type: 'invalidate', what: 'rewards' });
    return { id: created.id, title: created.title };
  }

  /** Создание новой награды бота в Twitch. */
  async createReward(opts: { title: string; cost: number; cooldownSec?: number; prompt?: string; paused?: boolean; inputRequired?: boolean }): Promise<{ id: string; title: string }> {
    const user = this.auth.user;
    if (!user?.id) throw new Error('Не выполнен вход в Twitch');
    if (!this.auth.hasScope(SCOPE_MANAGE)) throw new Error('Нет права управлять наградами. Включите его в настройках и войдите в Twitch заново.');
    const title = String(opts.title ?? '').trim();
    if (!title || title.length > 45) throw new Error('Название награды: от 1 до 45 символов');
    const cost = Number(opts.cost);
    if (!Number.isInteger(cost) || cost < 1) throw new Error('Стоимость должна быть целым числом от 1');
    const body: Record<string, unknown> = { title, cost, prompt: opts.prompt ?? '', is_enabled: true, background_color: '#7838F8' };
    if (opts.inputRequired) body.is_user_input_required = true;
    const cd = Number(opts.cooldownSec ?? 0);
    if (cd > 0) { body.is_global_cooldown_enabled = true; body.global_cooldown_seconds = Math.round(cd); }
    const created = await this.helix.createCustomReward(user.id, body);
    const final = opts.paused ? await this.helix.updateCustomReward(user.id, created.id, { is_paused: true }).catch(() => created) : created;
    this.db.upsertTwitchReward({ id: final.id, title: final.title, cost: final.cost, prompt: final.prompt, manageable: true, is_enabled: final.is_enabled && !final.is_paused, background_color: final.background_color, raw: final });
    this.db.updateRewardConfig(final.id, { created_by_bot: 1 });
    this.journal('info', 'reward', `Создана награда «${final.title}» (${final.cost} баллов)`);
    this.hub.broadcastPanel({ type: 'invalidate', what: 'rewards' });
    return { id: final.id, title: final.title };
  }

  /** Изменение собственной награды бота в Twitch (название, стоимость, пауза, вкл/выкл). */
  async updateOwnReward(rewardId: string, patch: { title?: string; cost?: number; is_paused?: boolean; is_enabled?: boolean; is_user_input_required?: boolean }): Promise<void> {
    const user = this.auth.user;
    if (!user?.id) throw new Error('Не выполнен вход в Twitch');
    const r = this.db.getReward(rewardId);
    if (!r) throw new Error('Награда не найдена');
    if (!r.manageable) throw new Error('Эту награду создало другое приложение (например, Sound Alerts) — Twitch запрещает её изменять. Измените её на сайте Twitch или в Sound Alerts.');
    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) { const t = String(patch.title).trim(); if (!t || t.length > 45) throw new Error('Название: от 1 до 45 символов'); body.title = t; }
    if (patch.cost !== undefined) { const c = Number(patch.cost); if (!Number.isInteger(c) || c < 1) throw new Error('Стоимость должна быть целым числом от 1'); body.cost = c; }
    if (patch.is_paused !== undefined) body.is_paused = Boolean(patch.is_paused);
    if (patch.is_enabled !== undefined) body.is_enabled = Boolean(patch.is_enabled);
    if (patch.is_user_input_required !== undefined) body.is_user_input_required = Boolean(patch.is_user_input_required);
    const upd = await this.helix.updateCustomReward(user.id, rewardId, body);
    this.db.upsertTwitchReward({ id: upd.id, title: upd.title, cost: upd.cost, prompt: upd.prompt, manageable: true, is_enabled: upd.is_enabled && !upd.is_paused, background_color: upd.background_color, raw: upd });
    this.hub.broadcastPanel({ type: 'invalidate', what: 'rewards' });
  }

  journal(level: 'info' | 'warn' | 'error', type: string, message: string): void {
    const ev = this.db.addEvent(level, type, message);
    this.log[level](`[${type}] ${message}`);
    this.hub?.broadcastPanel({ type: 'event', event: ev });
  }

  statusSummary() {
    const es = this.eventsub.status;
    const overlays = this.hub.overlayList();
    return {
      version: APP_VERSION,
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      port: this.port,
      auth: this.auth.state,
      eventsub: es,
      overlays,
      mode: this.db.getSettings().mode,
      queueLength: this.queue.length,
    };
  }

  pushStatus(): void {
    this.hub.broadcastPanel({ type: 'status', status: this.statusSummary() });
  }

  /** Резервная копия сцен выбранной программы для стрима (OBS Studio или Streamlabs Desktop). */
  backupScenes(): string {
    const s = this.db.getSettings();
    const { dir, count } = copySceneFiles(s, this.opts.paths.backupDir);
    this.journal('info', 'obs', `Резервная копия сцен ${STREAM_APPS[s.streamApp].name} (${count} файлов): ${dir}`);
    return dir;
  }

  async stop(): Promise<void> {
    this.incomingTranslations.invalidate();
    this.translationInstaller.stop();
    stopLocalTranslator();
    this.stopping = true;
    this.moments.stop();
    this.ffmpeg.removeAllListeners('status');
    this.whisper.removeAllListeners('status');
    await this.remoteLan.close();
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    if (this.obsWantTimer) clearTimeout(this.obsWantTimer);
    // Действия в OBS: вернуть всё как было, пока связь с OBS ещё есть.
    if (this.actions.busy) await this.actions.stopAll().catch((e) => this.log.warn('Действия: возврат при остановке не удался', e));
    this.updater.stop();
    this.stats.stop();
    this.youtube.stop();
    this.kickChat.stop();
    this.vkLiveChat.stop();
    this.youtubeAuth.cancelLogin();
    if (this.revocationTimer) clearTimeout(this.revocationTimer);
    await this.eventsub.stop();
    const left = this.queue.dispose();
    await this.router.cancelLeftover(left.filter((i) => i.redemptionId).map((i) => ({ redemptionId: i.redemptionId!, rewardId: i.rewardId })), 3000)
      .catch((e) => this.log.warn('Возврат баллов при остановке не удался', e));
    this.auth.dispose();
    for (const item of left) if (item.redemptionId) this.db.setRedemptionStatus(item.redemptionId, 'dropped', 'Отменено: бот остановлен');
    await this.hub.close();
    this.db.close();
  }
}
