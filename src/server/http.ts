import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import type { App } from '../app.ts';
import { PUBLIC_DIR, validateSettingsPatch, publicSettings, cleanModules, SUPPORT_LINKS, SECRET_SETTINGS, APP_VERSION } from '../config.ts';
import { FindError, KLIPY_TYPES, type KlipyType } from '../find.ts';
import { HelixError } from '../twitch/helix.ts';
import { MAX_UPLOAD_BYTES, isRemote, mediaFlags } from '../media.ts';
import { localize, tr } from '../i18n.ts';
import { getAutostart, setAutostart } from '../autostart.ts';
import { STREAM_APPS, resolveExe, launchDenied } from '../stream-app.ts';
import { BACKUP_NAME, backupDir, listBackups, prepareRestore, cancelPendingRestore } from '../backup.ts';
import crypto from 'node:crypto';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
};

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type Handler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, body: unknown) => Promise<unknown> | unknown;
interface Route { method: string; pattern: RegExp; keys: string[]; handler: Handler; raw?: boolean }

export interface ServerHooks { onShutdown: () => void; /** Перезапуск (лаунчер запускает бота снова по коду выхода 4). */ onRestart?: () => void }

export function createServer(app: App, hooks: ServerHooks): http.Server {
  const routes: Route[] = [];
  const add = (method: string, p: string, handler: Handler, raw = false) => {
    const keys: string[] = [];
    const pattern = new RegExp('^' + p.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, pattern, keys, handler, raw });
  };

  // ---------------- API ----------------
  add('GET', '/api/health', () => {
    const s = app.statusSummary();
    return {
      ok: true, version: s.version, uptimeSec: s.uptimeSec,
      twitch: s.auth.status, eventsub: s.eventsub.state, overlays: s.overlays.length, obsOverlays: s.overlays.filter((o) => o.isObs).length, mode: s.mode,
      streamApp: app.db.getSettings().streamApp, streamlabsOverlays: s.overlays.filter((o) => o.app === 'streamlabs').length,
      viaFileOverlays: s.overlays.filter((o) => o.isObs && o.viaFile).length,
      language: app.lang,
    };
  });

  add('GET', '/api/state', async () => ({
    status: app.statusSummary(),
    settings: publicSettings(app.db.getSettings()),
    find: app.finder.status(),
    update: app.updater.status(),
    links: SUPPORT_LINKS,
    changelog: app.updater.localChangelog(),
    queue: app.queue.snapshot(),
    rewards: app.db.listRewards(),
    media: (() => {
      const catIdx = new Map(app.db.catalogMedia().map((m, i) => [m.id, i + 1]));
      return app.db.listMedia().map((m) => ({ ...m, ...mediaFlags(m), catalogIndex: catIdx.get(m.id) ?? 0, usedBy: app.db.mediaUsage(m.id).map((r) => r.title) }));
    })(),
    redemptions: app.db.recentRedemptions(50),
    events: app.db.recentEvents(100),
    autostart: await getAutostart().catch(() => false),
    overlayUrl: `http://127.0.0.1:${app.port}/overlay`,
    overlayLoader: app.loaderPath,
    chat: app.chatStatus(),
    actions: app.actionsView(),
    moments: app.momentsView(),
  }));

  // Статистика стрима: снимок и всё для настройки дока и overlay.
  add('GET', '/api/stats/history', () => ({ summaries: app.stats.history(60), top: app.db.redemptionTop(10), retentionDays: app.db.getSettings().historyRetentionDays }));
  add('POST', '/api/stats/shoutout', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as { uid?: string; name?: string };
    try { await app.shoutout(String(b.uid ?? ''), String(b.name ?? '').slice(0, 50)); return { ok: true }; } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/stats/marker', async () => {
    try { return await app.createMarker(); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/stats/history/:id/delete', (_q, _r, p) => {
    const deleted = app.db.deleteStreamSummary(p.id);
    app.stats.historyChanged();
    return { deleted };
  });
  add('GET', '/api/stats', () => {
    const cfg = app.obsWsConfig();
    const sl = app.streamlabsConfig();
    const s = app.db.getSettings();
    return {
      ...app.statsPayload(),
      setup: {
        dockLoader: app.statsLoaders.dock, overlayLoader: app.statsLoaders.overlay, counterLoader: app.statsLoaders.counter,
        chatDockLoader: app.statsLoaders.chatDock, chatOverlayLoader: app.statsLoaders.chatOverlay,
        chatDockUrl: `http://127.0.0.1:${app.port}/chat/dock`, chatOverlayUrl: `http://127.0.0.1:${app.port}/chat/overlay`,
        dockUrl: `http://127.0.0.1:${app.port}/stats/dock`, overlayUrl: `http://127.0.0.1:${app.port}/stats/overlay`, counterUrl: `http://127.0.0.1:${app.port}/stats/counter`,
        streamApp: s.streamApp,
        obs: { fileFound: cfg.fileFound, enabled: cfg.enabled, port: cfg.port, passwordFromFile: cfg.fromFile, passwordSet: !!s.obsWsPassword, portManual: s.obsWsPort },
        streamlabs: { port: sl.effectivePort, portManual: s.streamlabsWsPort, tokenSet: sl.tokenSet, mode: sl.mode },
        clients: app.hub.statsClientCount,
        sources: { ...app.hub.statsSources(), ...app.hub.chatSources() },
      },
    };
  });

  // 2.1.0: общий чат.
  add('GET', '/api/chat', () => ({ chat: app.chatStatus() }));
  // 3.0.0: смайлы 7TV/BTTV/FFZ, досье зрителя, личные заметки и быстрая модерация.
  add('GET', '/api/chat/emotes', async () => await app.getChatEmotesList());
  add('POST', '/api/chat/emotes/refresh', async () => app.refreshChatEmotes());
  add('GET', '/api/chat/viewer', (req) => {
    const url = new URL(req.url ?? '/', 'http://x');
    return {
      viewer: app.viewerDossier({
        platform: url.searchParams.get('platform') ?? undefined,
        userId: url.searchParams.get('userId') ?? undefined,
        login: url.searchParams.get('login') ?? undefined,
        user: url.searchParams.get('user') ?? undefined,
      }),
    };
  });
  add('PUT', '/api/chat/viewer/note', (_q, _r, _p, body) => {
    const b = (body ?? {}) as { platform?: string; userKey?: string; userName?: string; note?: string };
    try { return app.setViewerNote(b); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/chat/mod/action', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as { action?: string; userId?: string; login?: string; user?: string; messageId?: string; durationSec?: number; reason?: string };
    try { return await app.chatModAction(b); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('GET', '/api/chat/translator', () => app.translationInstaller.status());
  add('POST', '/api/chat/translator/install', () => app.translationInstaller.start());
  add('POST', '/api/chat/translate', async (_q, _r, _p, body) => {
    try { return await app.translateChatDraft((body as { text?: unknown } | null)?.text); }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/chat/send', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as { text?: unknown; twitch?: unknown; youtube?: unknown };
    try { return await app.sendChat(String(b.text ?? ''), { twitch: b.twitch === true, youtube: b.youtube === true }); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  // 3.0.0: отдельный аккаунт бота Twitch и проверка сообщения о начале стрима.
  add('POST', '/api/chat/bot/login', async () => app.botAuth.startLogin());
  add('POST', '/api/chat/bot/cancel', () => { app.botAuth.cancelLogin(); return { ok: true }; });
  add('POST', '/api/chat/bot/logout', async () => { await app.botAuth.logout(); app.journal('info', 'chat', 'Аккаунт бота Twitch отключён'); return { ok: true }; });
  add('POST', '/api/chat/announce/test', async () => {
    try {
      const r = await app.sendStreamAnnounce({ test: true });
      if (!r.ok) throw new HttpError(400, r.error || 'Не удалось отправить сообщение в чат');
      return r;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, (e as Error).message);
    }
  });
  // 3.0.0: свои текстовые команды и таймеры чата.
  add('GET', '/api/chatbot', () => ({ chatbot: app.chatBot.state() }));
  add('POST', '/api/chatbot/enabled', (_q, _r, _p, body) => {
    const b = (body ?? {}) as { enabled?: unknown };
    app.chatBot.setEnabled(b.enabled === true);
    return { chatbot: app.chatBot.state() };
  });
  add('POST', '/api/chatbot/command', (_q, _r, _p, body) => {
    try { const command = app.chatBot.upsertCommand(body); return { command, chatbot: app.chatBot.state() }; }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('PUT', '/api/chatbot/command/:id', (_q, _r, params, body) => {
    try { const command = app.chatBot.upsertCommand(body, params.id); return { command, chatbot: app.chatBot.state() }; }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('DELETE', '/api/chatbot/command/:id', (_q, _r, params) => {
    if (!app.chatBot.deleteCommand(params.id)) throw new HttpError(404, 'Команда не найдена');
    return { ok: true, chatbot: app.chatBot.state() };
  });
  add('POST', '/api/chatbot/command/:id/test', async (_q, _r, params) => {
    try { return await app.chatBot.testCommand(params.id); }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/chatbot/timer', (_q, _r, _p, body) => {
    try { const timer = app.chatBot.upsertTimer(body); return { timer, chatbot: app.chatBot.state() }; }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('PUT', '/api/chatbot/timer/:id', (_q, _r, params, body) => {
    try { const timer = app.chatBot.upsertTimer(body, params.id); return { timer, chatbot: app.chatBot.state() }; }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('DELETE', '/api/chatbot/timer/:id', (_q, _r, params) => {
    if (!app.chatBot.deleteTimer(params.id)) throw new HttpError(404, 'Таймер не найден');
    return { ok: true, chatbot: app.chatBot.state() };
  });
  add('POST', '/api/chatbot/timer/:id/test', async (_q, _r, params) => {
    try { return await app.chatBot.testTimer(params.id); }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('GET', '/api/chatbot/export', () => app.chatBot.exportConfig());
  add('POST', '/api/chatbot/import', (_q, _r, _p, body) => {
    try {
      const b = (body ?? {}) as { data?: unknown; mode?: unknown };
      const mode = b.mode === 'replace' ? 'replace' : 'merge';
      const imported = app.chatBot.importConfig(b.data ?? b, mode);
      return { imported, chatbot: app.chatBot.state() };
    } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  // 3.0.0: автомодерация чата Twitch.
  add('GET', '/api/moderation', () => ({ moderation: app.chatModView() }));
  add('PUT', '/api/moderation/settings', (_q, _r, _p, body) => {
    app.chatMod.update(body);
    return { moderation: app.chatModView() };
  });
  add('POST', '/api/moderation/test', (_q, _r, _p, body) => {
    const b = (body ?? {}) as { text?: unknown };
    return { result: app.chatMod.testText(String(b.text ?? '')) };
  });
  add('POST', '/api/moderation/log/clear', () => {
    app.chatMod.clearLog();
    return { moderation: app.chatModView() };
  });
  add('POST', '/api/youtube/login', async () => {
    try { return await app.youtubeAuth.startLogin(); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/youtube/cancel', () => { app.youtubeAuth.cancelLogin(); return { ok: true }; });
  add('POST', '/api/youtube/logout', async () => { await app.youtubeAuth.logout(); app.journal('info', 'chat', 'Выполнен выход из YouTube'); return { ok: true }; });

  add('POST', '/api/auth/login', async () => app.auth.startLogin());
  add('POST', '/api/auth/cancel', () => { app.auth.cancelLogin(); return { ok: true }; });
  add('POST', '/api/auth/logout', async () => { await app.auth.logout(); return { ok: true }; });
  add('POST', '/api/eventsub/reconnect', () => { if (app.auth.state.status !== 'ok') throw new HttpError(400, 'Сначала войдите в Twitch'); app.eventsub.restart(); return { ok: true }; });

  add('GET', '/api/eventsub/subscriptions', async () => {
    if (app.auth.state.status !== 'ok') throw new HttpError(400, 'Сначала войдите в Twitch');
    const subs = await app.helix.getEventSubSubscriptions();
    return {
      currentSession: app.eventsub.status.sessionId,
      subscriptions: subs.map((s) => ({ type: s.type, version: s.version, status: s.status, method: s.transport.method, currentSession: s.transport.session_id === app.eventsub.status.sessionId, created_at: s.created_at })),
    };
  });
  add('POST', '/api/settings', async (_q, _r, _p, body) => {
    const { ok, error } = validateSettingsPatch((body ?? {}) as Record<string, unknown>);
    if (error) throw new HttpError(400, error);
    const before = app.db.getSettings();
    // Ключи API — в базу зашифрованными (DPAPI), остальные настройки — как есть.
    const rest: Record<string, unknown> = { ...ok };
    if (ok.modules) rest.modules = cleanModules({ ...before.modules, ...ok.modules });
    for (const k of SECRET_SETTINGS) {
      if (ok[k] === undefined) continue;
      await app.saveSecret(k, String(ok[k]));
      delete rest[k];
    }
    const after = app.db.updateSettings(rest);
    app.hub.pushView();
    let note = '';
    if (ok.clientId !== undefined && ok.clientId !== before.clientId) {
      await app.auth.logout().catch(() => {});
      await app.auth.init();
      note = 'Client ID сохранён. Теперь нажмите «Войти через Twitch».';
    }
    if (ok.allowManageRewards !== undefined && ok.allowManageRewards !== before.allowManageRewards && app.auth.state.status === 'ok') note = 'Права изменены — войдите в Twitch заново, чтобы применить.';
    if (ok.port !== undefined && ok.port !== before.port) note = 'Новый порт начнёт работать после перезапуска бота. Не забудьте изменить адрес в Browser Source (OBS или Streamlabs).';
    if (ok.language !== undefined && ok.language !== before.language) {
      note = ok.language === 'en' ? 'Язык панели: английский' : 'Язык панели: русский';
      app.refreshLoader();
      // Язык для меню лаунчера в трее (он читает runtime.json до первого ответа /api/health).
      try {
        const rt = JSON.parse(fs.readFileSync(app.opts.paths.runtimeFile, 'utf8')) as Record<string, unknown>;
        fs.writeFileSync(app.opts.paths.runtimeFile, JSON.stringify({ ...rt, language: app.lang }));
      } catch { /* бот запущен без runtime.json (тесты) */ }
      app.hub.broadcastPanel({ type: 'invalidate', what: 'language' }); // другие открытые панели тоже переключатся
    }
    if (ok.mode !== undefined) app.journal('info', 'settings', after.mode === 'observe' ? 'Включён режим наблюдения: оповещения не воспроизводятся' : 'Включён активный режим: оповещения воспроизводятся');
    if (ok.obsWsPassword !== undefined) {
      note = ok.obsWsPassword ? 'Пароль OBS WebSocket сохранён.' : 'Пароль OBS WebSocket удалён — бот возьмёт его из настроек OBS.';
      app.journal('info', 'settings', note);
    }
    if (ok.streamlabsWsToken !== undefined) {
      note = ok.streamlabsWsToken ? 'Токен Streamlabs сохранён.' : 'Токен Streamlabs удалён — бот будет подключаться по локальному каналу.';
      app.journal('info', 'settings', note);
    }
    if (ok.obsWsPassword !== undefined || ok.obsWsPort !== undefined || ok.streamlabsWsToken !== undefined || ok.streamlabsWsPort !== undefined || ok.streamApp !== undefined || ok.obsConfigDir !== undefined) app.stats.syncObs(true);
    // «Награды только в эфире» включили или выключили — применить сразу.
    if (ok.rewardsOnlyLive !== undefined) void app.queueRewardsLive(null);
    if ((ok.ttsEnabled !== undefined || ok.ttsReview !== undefined || ok.counterStyle !== undefined || ok.counterScale !== undefined || ok.panelTheme !== undefined || ok.modules !== undefined) && app.hub.statsClientCount > 0) app.hub.broadcastStats(app.statsPayload());
    if (ok.chatEmotes7tv !== undefined || ok.chatEmotesBttv !== undefined || ok.chatEmotesFfz !== undefined || ok.chatFontSize !== undefined || ok.chatDockHoverPause !== undefined || ok.chatDockHighlight !== undefined || ok.chatDockHighlightWords !== undefined || ok.chatDockHighlightSound !== undefined || ok.modules !== undefined) app.pushChatStatus();
    if (ok.telegramToken !== undefined) {
      note = ok.telegramToken ? 'Токен бота Telegram сохранён.' : 'Токен бота Telegram удалён.';
      app.journal('info', 'settings', note); // сам токен в журнал не пишется
    }
    if (Object.keys(ok).some((k) => k.startsWith('statsOverlay')) || ok.language !== undefined) app.hub.broadcastStats(app.statsPayload());
    // Общий чат: Client ID / secret Google сменились — прежний вход недействителен; оформление — страницам чата.
    if ((ok.youtubeClientId !== undefined && ok.youtubeClientId !== before.youtubeClientId) || (ok.youtubeClientSecret !== undefined && ok.youtubeClientSecret !== before.youtubeClientSecret)) {
      await app.youtubeAuth.clientChanged();
      if (ok.youtubeClientSecret !== undefined) app.journal('info', 'settings', ok.youtubeClientSecret ? 'Client secret Google сохранён.' : 'Client secret Google удалён.');
    }
    if (ok.chatAutoTranslate !== undefined || ok.language !== undefined || ok.chatTwitch !== undefined || ok.chatYoutube !== undefined || ok.chatKick !== undefined || ok.chatVk !== undefined || ok.kickChannel !== undefined || ok.vkChannel !== undefined) app.incomingTranslations.invalidate();
    if (ok.chatAutoTranslate !== undefined || ok.chatYoutube !== undefined || ok.chatTwitch !== undefined) { app.youtube.kick(); app.pushChatStatus(); }
    for (const [platform, flag, channel, reader] of [
      ['kick', 'chatKick', 'kickChannel', app.kickChat], ['vk', 'chatVk', 'vkChannel', app.vkLiveChat],
    ] as const) {
      if (ok[flag] === undefined && ok[channel] === undefined) continue;
      if ((ok[channel] !== undefined && ok[channel] !== before[channel]) || ok[flag] === false) app.chat.clear(platform);
      reader.kick();
      app.pushChatStatus();
    }
    if (Object.keys(ok).some((k) => k.startsWith('chatOverlay')) || ok.language !== undefined || ok.panelTheme !== undefined) app.refreshChatPages();
    if (ok.chatOverlay === 'all' && before.chatOverlay !== 'all') app.journal('warn', 'chat', 'Включён общий чат на экране стрима: при одновременной трансляции на Twitch и другие площадки это нарушает правила Twitch');
    if (ok.klipyApiKey !== undefined || ok.freesoundApiKey !== undefined) {
      app.finder.registerKeys();
      const which = [ok.klipyApiKey !== undefined ? 'Klipy' : '', ok.freesoundApiKey !== undefined ? 'Freesound' : ''].filter(Boolean).join(' и ');
      note = (ok.klipyApiKey || ok.freesoundApiKey) ? `Ключ ${which} сохранён.` : `Ключ ${which} удалён.`;
      app.journal('info', 'settings', note); // сам ключ в журнал не пишется
    }
    app.pushStatus();
    return { settings: publicSettings(after), note, find: app.finder.status() };
  });

  add('GET', '/api/modules', () => ({ modules: app.db.getSettings().modules, busy: app.modulesBusy() }));

  add('POST', '/api/rewards/sync', async () => {
    if (app.auth.state.status !== 'ok') throw new HttpError(400, 'Сначала войдите в Twitch');
    return app.syncRewards();
  });
  add('POST', '/api/rewards/create', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as { confirm?: boolean; title?: string; cost?: number; cooldownSec?: number; prompt?: string; paused?: boolean };
    if (b.confirm !== true) throw new HttpError(400, 'Требуется подтверждение');
    try { return await app.createReward({ title: String(b.title ?? ''), cost: Number(b.cost), cooldownSec: b.cooldownSec, prompt: b.prompt, paused: b.paused }); }
    catch (e) { if (e instanceof HelixError) throw e; throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/rewards/local', (_q, _r, _p, body) => {
    const b = (body ?? {}) as { title?: string };
    const title = String(b.title ?? '').trim().slice(0, 45) || 'Тестовая награда';
    const id = `local-${Date.now().toString(36)}`;
    app.db.insertLocalReward(id, title, 0);
    return { id };
  });
  add('POST', '/api/rewards/create-meme', async (_q, _r, _p, body) => {
    const cost = Number((body as { cost?: number } | null)?.cost ?? 500);
    if (!Number.isInteger(cost) || cost < 1 || cost > 10_000_000) throw new HttpError(400, 'Стоимость должна быть целым числом от 1');
    try { return await app.createMemeReward(cost); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/rewards/:id', async (_q, _r, p, body) => {
    const r = app.db.getReward(p.id);
    if (!r) throw new HttpError(404, 'Награда не найдена');
    const b = (body ?? {}) as Record<string, unknown>;
    const cfg: Record<string, number | string | null> = {};
    const int = (k: string, min: number, max: number) => {
      if (b[k] === undefined) return;
      const v = Number(b[k]);
      if (!Number.isFinite(v) || v < min || v > max) throw new HttpError(400, `Неверное значение ${k}: допустимо от ${min} до ${max}`);
      cfg[k] = Math.round(v);
    };
    int('volume', 0, 100); int('duration_ms', 0, 3600000); int('delay_ms', 0, 60000); int('cooldown_sec', 0, 86400);
    for (const k of ['bot_enabled', 'show_caption', 'chroma_key', 'tts']) if (b[k] !== undefined) cfg[k] = b[k] ? 1 : 0;
    if (b.play_mode !== undefined) {
      if (b.play_mode !== 'video' && b.play_mode !== 'audio') throw new HttpError(400, 'Неверный режим воспроизведения');
      cfg.play_mode = b.play_mode;
    }
    if (b.meme_mode !== undefined) {
      if (!['off', 'catalog', 'klipy', 'both'].includes(String(b.meme_mode))) throw new HttpError(400, 'Неверный режим выбора мема');
      cfg.meme_mode = String(b.meme_mode);
    }
    if (b.meme_klipy_type !== undefined) {
      if (!['clips_or_gifs', 'clips', 'gifs', 'stickers'].includes(String(b.meme_klipy_type))) throw new HttpError(400, 'Неверный формат мемов Klipy');
      cfg.meme_klipy_type = String(b.meme_klipy_type);
    }
    if (b.meme_review !== undefined) cfg.meme_review = b.meme_review ? 1 : 0;
    for (const k of ['media_id', 'sound_id', 'video_id']) {
      if (b[k] === undefined) continue;
      if (b[k] === null || b[k] === '') { cfg[k] = null; continue; }
      const m = app.db.getMedia(String(b[k]));
      if (!m) throw new HttpError(400, 'Выбранный файл не найден');
      if (k === 'sound_id' && m.kind !== 'audio') throw new HttpError(400, 'Дополнительный звук должен быть аудиофайлом');
      if (k === 'video_id' && m.kind === 'audio') throw new HttpError(400, 'В поле «Видео» выберите видео, GIF или картинку');
      cfg[k] = m.id;
    }
    const updated = app.db.updateRewardConfig(p.id, cfg);
    // Озвучка или выбор мема: награде бота включаем в Twitch «Требовать ввод текста», чтобы зритель мог написать текст.
    if ((cfg.tts === 1 || (typeof cfg.meme_mode === 'string' && cfg.meme_mode !== 'off')) && r.manageable) {
      let raw: { is_user_input_required?: boolean } = {};
      try { raw = JSON.parse(r.raw || '{}'); } catch { /* */ }
      if (!raw.is_user_input_required) {
        await app.updateOwnReward(r.id, { is_user_input_required: true }).catch((e) => app.journal('warn', 'reward', `«${r.title}»: не удалось включить ввод текста в Twitch: ${(e as Error).message}`));
      }
    }
    if (cfg.bot_enabled === 1 && !r.bot_enabled && !r.manageable && !r.id.startsWith('local-') && app.db.getSettings().mode === 'active') {
      app.journal('warn', 'migration', `Награда «${r.title}» включена в боте. Если Sound Alerts всё ещё обрабатывает её — оповещение прозвучит дважды. Уберите источник Sound Alerts из OBS (или Streamlabs).`);
    }
    return updated;
  });
  add('GET', '/api/tts/voices', async () => ({
    available: app.tts.available,
    voices: (await app.tts.voices()).map((v) => (v.id.startsWith('piper:') ? { ...v, name: `${tr(v.name.replace(/ \(Piper\)$/, ''), app.lang)} (Piper)` } : v)),
  }));
  /** Состояние Piper на языке панели. */
  const piperStatus = () => { const st = app.piper.status(); return { ...st, step: tr(st.step, app.lang), error: tr(st.error, app.lang), voices: st.voices.map((v) => tr(v, app.lang)) }; };
  add('GET', '/api/tts/piper', () => piperStatus());
  add('POST', '/api/tts/piper/install', () => { app.piper.install(); return piperStatus(); });
  add('POST', '/api/tts/piper/remove', () => {
    try { app.piper.remove(); } catch (e) { throw new HttpError(400, (e as Error).message); }
    const s = app.db.getSettings();
    // Выбранный голос Piper больше не существует — вернуть голоса Windows.
    if (s.ttsVoice.startsWith('piper:')) app.db.updateSettings({ ttsVoice: '' });
    return piperStatus();
  });
  add('POST', '/api/tts/reward', async (_q, _r, _p, body) => {
    const cost = Number((body as { cost?: number } | null)?.cost ?? 300);
    if (!Number.isInteger(cost) || cost < 1 || cost > 10_000_000) throw new HttpError(400, 'Стоимость должна быть целым числом от 1');
    try { return await app.createTtsReward(cost); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/tts/test', (_q, _r, _p, body) => {
    const text = String((body as { text?: string } | null)?.text ?? '').slice(0, 500);
    const r = app.testTts(text);
    if (!r.ok) throw new HttpError(400, r.error);
    return r;
  });
  add('POST', '/api/rewards/:id/test', (_q, _r, p) => {
    const r = app.router.test(p.id);
    if (!r.ok) throw new HttpError(400, r.error ?? 'Ошибка теста');
    return r;
  });
  add('POST', '/api/rewards/:id/simulate', (_q, _r, p, body) => {
    const r = app.db.getReward(p.id);
    if (!r) throw new HttpError(404, 'Награда не найдена');
    const user = String((body as { user?: string } | null)?.user ?? 'test_viewer').slice(0, 25);
    const input = String((body as { input?: string } | null)?.input ?? '').slice(0, 500);
    const id = `sim-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const result = app.router.handleNotification({
      metadata: { message_id: id, message_type: 'notification', message_timestamp: new Date().toISOString(), subscription_type: 'channel.channel_points_custom_reward_redemption.add', subscription_version: '1' },
      payload: { event: { id, broadcaster_user_id: app.auth.user?.id ?? '', user_id: '0', user_login: user, user_name: user, user_input: input, status: 'fulfilled', reward: { id: r.id, title: r.title, cost: r.cost, prompt: r.prompt }, redeemed_at: new Date().toISOString() } },
    });
    return { result };
  });
  add('POST', '/api/rewards/:id/clone', async (_q, _r, p, body) => {
    const b = (body ?? {}) as { confirm?: boolean; title?: string };
    if (b.confirm !== true) throw new HttpError(400, 'Требуется подтверждение');
    return app.cloneReward(p.id, b.title);
  });
  add('GET', '/api/rewards/:id/redemptions', async (req, _r, p) => {
    const user = app.auth.user;
    if (app.auth.state.status !== 'ok' || !user) throw new HttpError(400, 'Сначала войдите в Twitch');
    const status = new URL(req.url ?? '/', 'http://x').searchParams.get('status') ?? 'UNFULFILLED';
    if (!['UNFULFILLED', 'FULFILLED', 'CANCELED'].includes(status)) throw new HttpError(400, 'Неверный статус');
    const list = await app.helix.getRedemptions(user.id, p.id, status as 'UNFULFILLED', 20);
    return { redemptions: list.map((r) => ({ id: r.id, user: r.user_name, status: r.status, redeemed_at: r.redeemed_at })) };
  });
  add('POST', '/api/rewards/:id/twitch', async (_q, _r, p, body) => {
    await app.updateOwnReward(p.id, (body ?? {}) as Record<string, never>);
    return { ok: true };
  });

  add('PUT', '/api/media', async (req) => {
    const nameHeader = String(req.headers['x-file-name'] ?? '');
    let name = '';
    try { name = decodeURIComponent(nameHeader); } catch { throw new HttpError(400, 'Неверное имя файла'); }
    const data = await readBody(req, MAX_UPLOAD_BYTES);
    try {
      const row = app.media.add(name, data);
      app.journal('info', 'media', `Добавлен файл «${row.name}»${row.status === 'warning' ? ` (предупреждение: ${row.status_msg})` : ''}`);
      return row;
    } catch (e) { throw new HttpError(400, (e as Error).message); }
  }, true);
  add('POST', '/api/media/verify', () => app.media.verifyAll(true));
  add('POST', '/api/media/:id/delete', (_q, _r, p, body) => {
    const b = (body ?? {}) as { confirm?: boolean; force?: boolean };
    if (b.confirm !== true) throw new HttpError(400, 'Требуется подтверждение удаления');
    const m = app.db.getMedia(p.id);
    const r = app.media.remove(p.id, b.force === true);
    if (!r.ok) throw new HttpError(400, r.error ?? 'Не удалось удалить');
    if (b.force) app.db.raw.prepare('UPDATE rewards SET media_id = NULL WHERE media_id = ?').run(p.id), app.db.raw.prepare('UPDATE rewards SET sound_id = NULL WHERE sound_id = ?').run(p.id), app.db.raw.prepare('UPDATE rewards SET video_id = NULL WHERE video_id = ?').run(p.id);
    app.journal('info', 'media', `Удалён файл «${m?.name}»`);
    return r;
  });
  // Файл перекодирован в браузере панели (WebM): длительность, при желании — замена исходного файла у наград.
  add('POST', '/api/media/:id/transcoded', (_q, _r, p, body) => {
    const b = (body ?? {}) as { from?: string; durationMs?: number; replace?: boolean; confirm?: boolean };
    const row = app.db.getMedia(p.id);
    const from = app.db.getMedia(String(b.from ?? ''));
    if (!row || !from) throw new HttpError(404, 'Файл не найден');
    if (row.id === from.id || isRemote(row) || isRemote(from)) throw new HttpError(400, 'Неверный файл');
    const durationMs = Number(b.durationMs);
    if (Number.isFinite(durationMs) && durationMs > 0 && durationMs < 24 * 3600_000) app.db.updateMediaStatus(row.id, row.status, row.status_msg, durationMs);
    let rewards = 0;
    if (b.replace) {
      if (b.confirm !== true) throw new HttpError(400, 'Требуется подтверждение замены');
      for (const col of ['media_id', 'video_id', 'sound_id']) {
        rewards += Number(app.db.raw.prepare(`UPDATE rewards SET ${col} = ? WHERE ${col} = ?`).run(row.id, from.id).changes);
      }
      app.media.remove(from.id, true);
      app.db.renameMedia(row.id, from.name.replace(/\.[a-z0-9]{2,5}$/i, '') + '.webm');
    }
    app.journal('info', 'media', `«${from.name}» перекодирован в WebM${b.replace ? `: исходный файл заменён${rewards ? `, наград переключено: ${rewards}` : ''}` : ` — новый файл «${row.name}»`}`);
    app.hub.broadcastPanel({ type: 'invalidate', what: 'rewards' });
    return { ok: true, rewards };
  });
  add('POST', '/api/media/:id/rename', (_q, _r, p, body) => {
    const name = String((body as { name?: string } | null)?.name ?? '').trim().slice(0, 120);
    if (!name) throw new HttpError(400, 'Пустое имя');
    app.db.renameMedia(p.id, name);
    return { ok: true };
  });
  add('POST', '/api/media/:id/test', (_q, _r, p) => {
    const m = app.db.getMedia(p.id);
    if (!m) throw new HttpError(404, 'Файл не найден');
    const r = app.router.testMedia(m);
    if (!r.ok) throw new HttpError(400, r.error ?? 'Ошибка');
    return r;
  });

  // ---------------- Обновления ----------------
  add('GET', '/api/update', () => app.updater.status());
  add('POST', '/api/update/check', () => app.updater.check());
  add('POST', '/api/update/seen', () => { app.updater.markSeen(); return { ok: true }; });
  add('POST', '/api/update/install', (_q, _r, _p, body) => {
    if ((body as { confirm?: boolean } | null)?.confirm !== true) throw new HttpError(400, 'Требуется подтверждение');
    const st = app.updater.status();
    if (!st.canInstall) throw new HttpError(400, st.reason || (st.available ? 'Обновление уже устанавливается' : 'Новой версии нет'));
    // Установка идёт в фоне; ход и ошибки приходят в панель через WebSocket.
    app.updater.install().catch(() => {});
    return { started: true };
  });

  // ---------------- Найти медиа ----------------
  const findErr = (e: unknown): never => {
    if (e instanceof FindError) throw new HttpError(e.status, e.message);
    throw e;
  };
  const klipyType = (v: unknown): KlipyType => {
    const t = String(v ?? 'clips') as KlipyType;
    if (!KLIPY_TYPES.includes(t)) throw new HttpError(400, 'Неизвестный раздел Klipy');
    return t;
  };
  add('GET', '/api/find/klipy', async (req) => {
    const q = new URL(req.url ?? '/', 'http://x').searchParams;
    return app.finder.searchKlipy(klipyType(q.get('type')), q.get('q') ?? '', Number(q.get('page') ?? 1)).catch(findErr);
  });
  add('POST', '/api/find/klipy/add', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as { type?: string; slug?: string };
    const row = await app.finder.addKlipy(klipyType(b.type), String(b.slug ?? '')).catch(findErr);
    app.hub.broadcastPanel({ type: 'invalidate', what: 'media' });
    return row;
  });
  add('GET', '/api/find/freesound', async (req) => {
    const q = new URL(req.url ?? '/', 'http://x').searchParams;
    return app.finder.searchFreesound(q.get('q') ?? '', Number(q.get('page') ?? 1), q.get('commercial') !== '0').catch(findErr);
  });
  add('POST', '/api/find/freesound/add', async (_q, _r, _p, body) => {
    const row = await app.finder.addFreesound(Number((body as { id?: unknown } | null)?.id)).catch(findErr);
    app.hub.broadcastPanel({ type: 'invalidate', what: 'media' });
    return row;
  });
  add('POST', '/api/find/url', async (_q, _r, _p, body) => {
    const row = await app.finder.importUrl(String((body as { url?: unknown } | null)?.url ?? '')).catch(findErr);
    app.hub.broadcastPanel({ type: 'invalidate', what: 'media' });
    return row;
  });
  /** Предпросмотр онлайн-медиа из медиатеки: свежий адрес файла на сервере Klipy. */
  add('GET', '/api/media/:id/online', async (_q, _r, p) => {
    const m = app.db.getMedia(p.id);
    if (!m || m.source !== 'klipy') throw new HttpError(404, 'Онлайн-медиа не найдено');
    return app.finder.resolveRemote(m.remote_ref, 10_000).catch(findErr);
  });
  add('POST', '/api/media/:id/catalog', (_q, _r, p, body) => {
    const m = app.db.getMedia(p.id);
    if (!m) throw new HttpError(404, 'Файл не найден');
    const inCatalog = Boolean((body as { inCatalog?: unknown } | null)?.inCatalog);
    app.db.setMediaCatalog(p.id, inCatalog);
    app.hub.broadcastPanel({ type: 'invalidate', what: 'media' });
    return { ok: true, id: p.id, in_catalog: inCatalog ? 1 : 0 };
  });

  add('POST', '/api/test', () => {
    const r = app.router.testBuiltin();
    if (!r.ok) throw new HttpError(400, r.error ?? 'Ошибка теста');
    return r;
  });
  add('GET', '/api/remote', async () => { await app.remoteLan.refreshAddresses(); return app.remoteView(); });
  add('PUT', '/api/remote', async (_q, _r, _p, body) => {
    try { return await app.setRemoteConfig((body ?? {}) as Record<string, unknown>); }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/remote/link', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as Record<string, unknown>;
    if (b.role !== undefined && b.role !== 'owner') throw new HttpError(400, 'Неизвестная роль');
    try { return await app.remoteLink('owner', typeof b.name === 'string' ? b.name : undefined, typeof b.ip === 'string' ? b.ip : undefined); }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/remote/devices/:id/revoke', (_q, _r, p) => {
    if (!app.remote.revokeDevice(p.id)) throw new HttpError(404, 'Устройство не найдено');
    return app.remoteView();
  });
  add('POST', '/api/queue/skip', () => ({ skipped: app.queue.skip() }));
  add('POST', '/api/queue/replay', () => {
    const r = app.queue.replayLast();
    if (!r.ok) throw new HttpError(400, r.reason);
    return { ok: true };
  });
  add('POST', '/api/queue/clear', () => ({ cleared: app.queue.clear() }));
  add('POST', '/api/queue/pause', () => { app.queue.setPaused(true); return { ok: true }; });
  add('POST', '/api/queue/resume', () => { app.queue.setPaused(false); return { ok: true }; });
  add('POST', '/api/queue/remove/:id', (_q, _r, p) => ({ removed: app.queue.remove(p.id) }));
  // 1.9.0: текст зрителя, ждущий проверки: озвучить, показать без озвучки, отклонить (баллы возвращаются).
  add('POST', '/api/queue/held/:id/:action', (_q, _r, p) => {
    if (!['voice', 'mute', 'reject'].includes(p.action)) throw new HttpError(400, 'Неизвестное действие');
    try { app.decideHeld(p.id, p.action as 'voice' | 'mute' | 'reject'); } catch (e) { throw new HttpError(400, (e as Error).message); }
    return { ok: true };
  });

  // ---------------- Счётчики (1.9.0) ----------------
  add('GET', '/api/counters', () => ({ counters: app.counters.all() }));
  add('POST', '/api/counters', (_q, _r, _p, body) => {
    try { const c = app.counters.add(String((body as { name?: string } | null)?.name ?? '')); app.countersChanged(); return c; } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/counters/:id', (_q, _r, p, body) => {
    try { const c = app.counters.update(p.id, (body ?? {}) as Record<string, unknown>); app.countersChanged(); return c; } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/counters/:id/delete', (_q, _r, p) => {
    const removed = app.counters.remove(p.id);
    app.countersChanged();
    return { removed };
  });

  // ---------------- Моменты и шортсы (2.3.0) ----------------
  add('GET', '/api/moments', () => app.momentsView());
  add('GET', '/api/moments/replay', async () => app.moments.replayStatus());
  add('POST', '/api/moments/mark', () => { try { return app.moments.mark('manual', '', ''); } catch (e) { throw new HttpError(400, (e as Error).message); } });
  add('POST', '/api/moments/config', (_q, _r, _p, body) => { try { return app.moments.setConfig(body); } catch (e) { throw new HttpError(400, (e as Error).message); } });
  add('POST', '/api/moments/:id/delete', (_q, _r, p, body) => ({ removed: app.moments.remove(p.id, Boolean((body as { file?: unknown } | null)?.file)) }));
  add('POST', '/api/moments/:id/preview', async (_q, _r, p, body) => {
    try { return { url: await app.moments.preview(p.id, body) }; } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/moments/:id/short', (_q, _r, p, body) => { try { app.moments.make(p.id, body); return { ok: true }; } catch (e) { throw new HttpError(400, (e as Error).message); } });
  add('POST', '/api/shorts/:id/delete', (_q, _r, p) => ({ removed: app.moments.removeShort(p.id) }));
  add('POST', '/api/moments/:id/transcribe', async (_q, _r, p, body) => {
    try { return { subs: await app.moments.transcribe(p.id, body) }; } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/whisper/install', () => { app.whisper.install(); return app.whisper.status(); });
  add('POST', '/api/whisper/remove', () => { try { app.whisper.remove(); return app.whisper.status(); } catch (e) { throw new HttpError(400, (e as Error).message); } });
  add('POST', '/api/ffmpeg/install', () => { app.ffmpeg.install(); return app.ffmpeg.status(); });
  add('POST', '/api/ffmpeg/remove', () => { try { app.ffmpeg.remove(); return app.ffmpeg.status(); } catch (e) { throw new HttpError(400, (e as Error).message); } });

  // ---------------- Действия в OBS (2.2.0) ----------------
  const bad = (e: unknown) => new HttpError(400, (e as Error).message);
  add('GET', '/api/actions', () => app.actionsView());
  // Сцены, источники и фильтры OBS. Пока открыта страница «Действия», бот держит связь с OBS.
  add('GET', '/api/actions/obs', async () => {
    app.wantObsFor(120_000);
    try { return { ok: true, inventory: await app.obsInventory() }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  add('POST', '/api/actions', (_q, _r, _p, body) => { try { return app.actions.create(body); } catch (e) { throw bad(e); } });
  add('POST', '/api/actions/:id', (_q, _r, p, body) => { try { return app.actions.update(p.id, body); } catch (e) { throw bad(e); } });
  add('POST', '/api/actions/:id/delete', (_q, _r, p) => ({ removed: app.actions.remove(p.id) }));
  add('POST', '/api/actions/:id/run', (_q, _r, p, body) => {
    const test = Boolean((body as { test?: unknown } | null)?.test);
    const r = app.actions.trigger(p.id, { source: test ? 'test' : 'button', by: test ? 'тест' : 'кнопка' });
    if (!r.ok) throw new HttpError(400, r.error);
    return r;
  });
  add('POST', '/api/action-runs/stop-all', async () => ({ stopped: await app.actions.stopAll() }));
  add('POST', '/api/action-runs/:id/stop', (_q, _r, p) => ({ stopped: app.actions.stop(p.id) }));
  add('POST', '/api/action-safety', (_q, _r, _p, body) => { try { return app.actions.setSafety(body); } catch (e) { throw bad(e); } });
  add('POST', '/api/rewards/:id/action', (_q, _r, p, body) => {
    const b = (body ?? {}) as { actionId?: unknown; when?: unknown };
    if (!app.db.getReward(p.id)) throw new HttpError(404, 'Награда не найдена');
    const id = b.actionId ? String(b.actionId) : null;
    try { app.actions.setRewardAction(p.id, id, b.when === 'now' ? 'now' : b.when === 'after' ? 'after' : undefined); } catch (e) { throw bad(e); }
    return { ok: true };
  });

  // ---------------- Итоги в Telegram (1.9.0) ----------------
  add('POST', '/api/telegram/test', async () => {
    try { return await app.telegramTest(); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/telegram/chats', async () => {
    try { return { chats: await app.telegramChats() }; } catch (e) { throw new HttpError(400, (e as Error).message); }
  });

  // ---------------- Резервная копия (1.9.0) ----------------
  add('GET', '/api/backup/list', () => ({ backups: listBackups(app.opts.paths.dataDir) }));
  add('POST', '/api/backup/create', () => {
    try { return app.createBackup('backup'); } catch (e) { throw new HttpError(400, `Резервная копия не создана: ${(e as Error).message}`); }
  });
  add('GET', '/api/backup/download/:name', (req, res, p) => {
    if (!BACKUP_NAME.test(p.name)) throw new HttpError(404, 'Файл не найден');
    const file = path.join(backupDir(app.opts.paths.dataDir), p.name);
    if (!fs.existsSync(file)) throw new HttpError(404, 'Файл не найден');
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': fs.statSync(file).size, 'Content-Disposition': `attachment; filename="${p.name}"`, 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
  let restoring = false;
  add('PUT', '/api/backup/restore', async (req) => {
    if (restoring) throw new HttpError(409, 'Восстановление уже идёт');
    restoring = true;
    const dir = backupDir(app.opts.paths.dataDir);
    fs.mkdirSync(dir, { recursive: true });
    const upload = path.join(dir, `upload-${crypto.randomBytes(6).toString('hex')}.zip`);
    try {
      await receiveToFile(req, upload, 4 * 1024 ** 3);
      let info;
      try { info = prepareRestore(upload, app.opts.paths.dataDir, APP_VERSION); } catch (e) { throw new HttpError(400, (e as Error).message); }
      // Текущие данные — в копию «перед восстановлением»: можно вернуть, если выбрали не тот файл.
      try { app.createBackup('before-restore'); } catch (e) {
        cancelPendingRestore(app.opts.paths.dataDir);
        throw new HttpError(400, `Не удалось сохранить текущие данные перед восстановлением: ${(e as Error).message}`);
      }
      app.journal('info', 'backup', `Восстановление из копии от ${new Date(info.createdAt).toLocaleString('ru-RU')}: бот перезапускается`);
      if (hooks.onRestart) setTimeout(() => hooks.onRestart!(), 500);
      return { ok: true, restarting: !!hooks.onRestart, ...info };
    } finally {
      restoring = false;
      fs.rmSync(upload, { force: true });
    }
  }, true);

  add('POST', '/api/autostart', async (_q, _r, _p, body) => {
    const enabled = Boolean((body as { enabled?: boolean } | null)?.enabled);
    try { await setAutostart(enabled); } catch (e) { throw new HttpError(400, (e as Error).message); }
    return { autostart: await getAutostart() };
  });
  add('POST', '/api/obs/backup', () => {
    try { return { dir: app.backupScenes() }; } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('POST', '/api/obs/launch', () => launchObs(app));
  // ---------------- События Twitch (3.0.0) ----------------
  add('GET', '/api/stream-alerts', () => app.streamAlertsView());
  add('PUT', '/api/stream-alerts', (_q, _r, _p, body) => {
    app.streamAlerts.updateConfig(body);
    app.hub.broadcastPanel({ type: 'invalidate', what: 'stream-alerts' });
    return app.streamAlertsView();
  });
  add('POST', '/api/stream-alerts/test', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as { kind?: unknown; sendChat?: unknown };
    const kind = String(b.kind ?? '') as import('../stream-alerts.ts').StreamAlertKind;
    const r = await app.streamAlerts.test(kind, { sendChat: Boolean(b.sendChat) });
    if (!r.ok) throw new HttpError(400, r.reason);
    return r;
  });
  // ---------------- Центр данных канала Twitch (3.0.0) ----------------
  add('GET', '/api/twitch/channel', async (req) => {
    const u = new URL(req.url ?? '/', 'http://x');
    return app.twitchChannelView(u.searchParams.get('refresh') === '1');
  });
  add('POST', '/api/twitch/channel/replay', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as { id?: unknown; kind?: unknown; userName?: unknown; tier?: unknown; gifterName?: unknown; count?: unknown; sendChat?: unknown };
    const id = Number(b.id) || 0;
    const r = id > 0
      ? await app.replayTwitchEvent(id, Boolean(b.sendChat))
      : await app.replayTwitchPerson({
          kind: String(b.kind ?? ''),
          userName: String(b.userName ?? ''),
          tier: b.tier === undefined ? undefined : String(b.tier),
          gifterName: b.gifterName === undefined ? undefined : String(b.gifterName),
          count: b.count === undefined ? undefined : Number(b.count),
          sendChat: Boolean(b.sendChat),
        });
    if (!r.ok) throw new HttpError(400, r.reason);
    return r;
  });
  // ---------------- Встроенная «Студия» (OBS Studio + Streamlabs Desktop) ----------------
  let studioKeepTimer: NodeJS.Timeout | null = null;
  const touchStudioObs = () => {
    app.stats.keepObs('studio', true);
    if (studioKeepTimer) clearTimeout(studioKeepTimer);
    studioKeepTimer = setTimeout(() => { studioKeepTimer = null; app.stats.keepObs('studio', false); }, 15_000);
    studioKeepTimer.unref();
  };
  add('GET', '/api/obs/studio', async () => { touchStudioObs(); return await app.studio.getState(); });
  add('GET', '/api/obs/studio/meters', () => { touchStudioObs(); return app.studio.getMeters(); });
  add('GET', '/api/obs/studio/preview', async (_q, res) => {
    touchStudioObs();
    const buf = await app.studio.getPreviewJpeg();
    if (!buf) { res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
    res.end(buf);
  }, true);
  add('POST', '/api/obs/studio/scene', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as { scene?: unknown };
    try { return await app.studio.setScene(String(b.scene ?? '')); } catch (e) { throw bad(e); }
  });
  add('POST', '/api/obs/studio/source', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as { scene?: unknown; itemId?: unknown; enabled?: unknown };
    try { return await app.studio.setSourceEnabled(String(b.scene ?? ''), Number(b.itemId), Boolean(b.enabled)); } catch (e) { throw bad(e); }
  });
  add('POST', '/api/obs/studio/mixer', async (_q, _r, _p, body) => {
    const b = (body ?? {}) as { input?: unknown; muted?: unknown; volume?: unknown };
    const input = String(b.input ?? '');
    try {
      let res: Record<string, unknown> = { ok: true };
      if (typeof b.muted === 'boolean') res = { ...res, ...(await app.studio.setInputMute(input, b.muted)) };
      if (typeof b.volume === 'number') res = { ...res, ...(await app.studio.setInputVolume(input, b.volume)) };
      return res;
    } catch (e) { throw bad(e); }
  });
  add('POST', '/api/obs/studio/stream', async (_q, _r, _p, body) => {
    const action = String((body as { action?: unknown } | null)?.action ?? '');
    try { return await app.studio.controlStream(action as 'start' | 'stop'); } catch (e) { throw bad(e); }
  });
  add('POST', '/api/obs/studio/record', async (_q, _r, _p, body) => {
    const action = String((body as { action?: unknown } | null)?.action ?? '');
    try { return await app.studio.controlRecord(action as 'start' | 'stop' | 'togglePause'); } catch (e) { throw bad(e); }
  });
  add('POST', '/api/obs/studio/replay', async (_q, _r, _p, body) => {
    const action = String((body as { action?: unknown } | null)?.action ?? '');
    try { return await app.studio.controlReplay(action as 'start' | 'stop' | 'save'); } catch (e) { throw bad(e); }
  });
  add('POST', '/api/obs/studio/virtualcam', async (_q, _r, _p, body) => {
    const action = String((body as { action?: unknown } | null)?.action ?? '');
    try { return await app.studio.controlVirtualCam(action as 'start' | 'stop'); } catch (e) { throw bad(e); }
  });
  add('POST', '/api/open-folder', (_q, _r, _p, body) => {
    const which = String((body as { which?: string } | null)?.which ?? '');
    const dirs: Record<string, string> = { logs: app.opts.paths.logDir, media: app.opts.paths.mediaDir, backups: app.opts.paths.backupDir, data: app.opts.paths.dataDir, botbackups: backupDir(app.opts.paths.dataDir), shorts: app.moments.dirShorts };
    if (which === 'botbackups' || which === 'shorts') fs.mkdirSync(dirs[which], { recursive: true });
    const dir = dirs[which];
    if (!dir) throw new HttpError(400, 'Неизвестная папка');
    spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  });
  add('GET', '/api/logs', () => {
    const file = path.join(app.opts.paths.logDir, `bot-${new Date().toISOString().slice(0, 10)}.log`);
    if (!fs.existsSync(file)) return { lines: [] };
    const text = fs.readFileSync(file, 'utf8');
    return { lines: text.split('\n').filter(Boolean).slice(-300) };
  });
  add('POST', '/api/shutdown', () => { setTimeout(() => hooks.onShutdown(), 100); return { ok: true }; });

  // ---------------- Сервер ----------------
  const server = http.createServer(async (req, res) => {
    try {
      setSecurityHeaders(res, app.port);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (!checkHost(req, app.port)) throw new HttpError(403, 'Доступ запрещён: неверный заголовок Host');
      const method = req.method ?? 'GET';

      if (url.pathname.startsWith('/api/')) {
        // Запросы, которые браузер отправил по команде чужого сайта (картинка, скрипт, форма), — даже GET:
        // иначе сайт мог бы, не видя ответа, тратить лимиты ключей Klipy/Freesound и дёргать Twitch API.
        const site = String(req.headers['sec-fetch-site'] ?? '');
        if (site === 'cross-site' || site === 'same-site') throw new HttpError(403, 'Запрос с чужого сайта отклонён');
        if (method !== 'GET' && method !== 'HEAD') checkCsrf(req, app.port);
        const route = routes.find((r) => r.method === method && r.pattern.test(url.pathname));
        if (!route) throw new HttpError(404, 'Нет такого метода API');
        const m = url.pathname.match(route.pattern)!;
        const params: Record<string, string> = {};
        route.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        let body: unknown = null;
        if (!route.raw && method !== 'GET') {
          const raw = await readBody(req, 1024 * 1024);
          if (raw.length) { try { body = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'Неверный JSON'); } }
        }
        const result = await route.handler(req, res, params, body);
        // Сообщения сервера — на языке панели (внутри бота они хранятся по-русски).
        if (!res.headersSent) sendJson(res, 200, localize(result ?? { ok: true }, app.lang));
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Метод не поддерживается');
      if (url.pathname === '/' ) { res.writeHead(302, { Location: '/panel/' }); res.end(); return; }
      if (url.pathname === '/overlay' || url.pathname === '/overlay/') return serveStatic(res, path.join(PUBLIC_DIR, 'overlay'), 'index.html', req);
      if (url.pathname.startsWith('/overlay/')) return serveStatic(res, path.join(PUBLIC_DIR, 'overlay'), url.pathname.slice('/overlay/'.length), req);
      if (url.pathname === '/stats/dock' || url.pathname === '/stats/overlay' || url.pathname === '/stats/counter') return serveStatic(res, path.join(PUBLIC_DIR, 'stats'), url.pathname.slice('/stats/'.length) + '.html', req);
      if (url.pathname.startsWith('/stats/')) return serveStatic(res, path.join(PUBLIC_DIR, 'stats'), url.pathname.slice('/stats/'.length), req);
      if (url.pathname === '/chat/dock' || url.pathname === '/chat/overlay') return serveStatic(res, path.join(PUBLIC_DIR, 'chat'), url.pathname.slice('/chat/'.length) + '.html', req);
      if (url.pathname.startsWith('/chat/')) return serveStatic(res, path.join(PUBLIC_DIR, 'chat'), url.pathname.slice('/chat/'.length), req);
      if (url.pathname === '/panel') { res.writeHead(302, { Location: '/panel/' }); res.end(); return; }
      if (url.pathname.startsWith('/panel/')) return serveStatic(res, path.join(PUBLIC_DIR, 'panel'), url.pathname.slice('/panel/'.length) || 'index.html', req);
      if (url.pathname.startsWith('/media/')) return serveMedia(app, req, res, url.pathname.slice('/media/'.length));
      if (url.pathname.startsWith('/tts/')) return serveTts(app, res, url.pathname.slice('/tts/'.length));
      if (url.pathname.startsWith('/moments/') || url.pathname.startsWith('/shorts/')) return serveMoment(app, req, res, url.pathname);
      if (url.pathname === '/favicon.ico') return serveStatic(res, path.join(PUBLIC_DIR, 'panel'), 'icon.svg', req);
      throw new HttpError(404, 'Страница не найдена');
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e instanceof HelixError ? 502 : 500;
      const message = (e as Error).message || 'Внутренняя ошибка';
      if (status >= 500) app.log.error(`HTTP ${req.method} ${req.url}: ${(e as Error).message}`);
      if (!res.headersSent) sendJson(res, status, { error: tr(message, app.lang) });
      else res.end();
    }
  });
  server.on('upgrade', (req, socket, head) => {
    if (!checkHost(req, app.port)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
    app.hub.handleUpgrade(req, socket, head);
  });
  server.keepAliveTimeout = 5000;
  server.requestTimeout = 10 * 60_000; // загрузка больших файлов
  return server;
}

function checkHost(req: IncomingMessage, port: number): boolean {
  const host = String(req.headers.host ?? '').toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

/** Защита от CSRF: изменяющие запросы только со своей страницы и со специальным заголовком. */
function checkCsrf(req: IncomingMessage, port: number): void {
  if (req.headers['x-tab-request'] !== '1') throw new HttpError(403, 'Запрос отклонён (защита от подделки запросов)');
  const origin = req.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) throw new HttpError(403, 'Запрос с чужого сайта отклонён');
}

function setSecurityHeaders(res: ServerResponse, port: number): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob: https://static-cdn.jtvnw.net https://cdn.7tv.app/emote/ https://cdn.betterttv.net/emote/ https://cdn.frankerfacez.com/emote/ https://images.live.vkvideo.ru/smile/ https://files.kick.com/emotes/ https://*.klipy.com https://cdn.freesound.org",
    // Онлайн-мемы Klipy по правилам сервиса загружаются напрямую с его серверов; превью звуков — с Freesound.
    "media-src 'self' blob: https://*.klipy.com https://cdn.freesound.org", `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}`, "object-src 'none'", "base-uri 'none'", "frame-ancestors 'self'", "form-action 'none'",
  ].join('; '));
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > limit) { reject(new HttpError(413, `Слишком большой файл (максимум ${Math.round(limit / 1024 / 1024)} МБ)`)); req.resume(); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, `Слишком большой файл (максимум ${Math.round(limit / 1024 / 1024)} МБ)`)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Приём большого файла (резервная копия) сразу на диск, без чтения в память. */
function receiveToFile(req: IncomingMessage, file: string, limit: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    const tooBig = () => new HttpError(413, `Слишком большой файл (максимум ${Math.round(limit / 1024 ** 3)} ГБ)`);
    if (declared > limit) { reject(tooBig()); req.resume(); return; }
    const out = fs.createWriteStream(file);
    let size = 0;
    let failed = false;
    const fail = (e: Error) => { if (failed) return; failed = true; out.destroy(); req.destroy(); reject(e); };
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) fail(tooBig()); });
    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => { if (!failed) { if (size === 0) reject(new HttpError(400, 'Пустой файл')); else resolve(); } });
    req.pipe(out);
  });
}

/** Безопасная выдача статических файлов: только внутри root, без «..», без скрытых файлов. */
export function resolveSafe(root: string, rel: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(rel); } catch { return null; }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').some((seg) => seg === '..' || seg.startsWith('.'))) return null;
  const rootAbs = path.resolve(root);
  const full = path.resolve(rootAbs, decoded);
  if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) return null;
  return full;
}

export function serveStatic(res: ServerResponse, root: string, rel: string, req: IncomingMessage): void {
  const full = resolveSafe(root, rel);
  if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) throw new HttpError(404, 'Файл не найден');
  const type = MIME[path.extname(full).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(full).pipe(res);
}

/** Выдача медиа по ID из базы (имя файла задаёт бот), с поддержкой Range для видео. */
function serveMedia(app: App, req: IncomingMessage, res: ServerResponse, idRaw: string): void {
  const id = decodeURIComponent(idRaw);
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'Файл не найден');
  const row = app.db.getMedia(id);
  if (!row) throw new HttpError(404, 'Файл не найден');
  const file = app.media.filePath(row);
  if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Файл отсутствует на диске');
  sendRanged(req, res, file, row.mime);
}

/**
 * 2.3.0: видео и кадр момента, шортсы, кадр-превью. Только файлы, которые записаны у бота
 * (путь к видео сохранил OBS по команде бота; имена шортсов задаёт бот) — по пути из адреса ничего не открывается.
 */
function serveMoment(app: App, req: IncomingMessage, res: ServerResponse, pathname: string): void {
  let m: RegExpExecArray | null;
  const VIDEO_MIME: Record<string, string> = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.flv': 'video/x-flv', '.ts': 'video/mp2t' };
  if ((m = /^\/moments\/([0-9a-f]{8})\/video$/.exec(pathname))) {
    const mo = app.moments.get(m[1]);
    if (!mo || mo.videoState !== 'ok' || !mo.video || !fs.existsSync(mo.video)) throw new HttpError(404, 'Файл не найден');
    return sendRanged(req, res, mo.video, VIDEO_MIME[path.extname(mo.video).toLowerCase()] ?? 'application/octet-stream');
  }
  if ((m = /^\/moments\/([0-9a-f]{8})\/thumb\.jpg$/.exec(pathname))) {
    const f = app.moments.thumbPath(m[1]);
    if (!app.moments.get(m[1]) || !fs.existsSync(f)) throw new HttpError(404, 'Файл не найден');
    return sendRanged(req, res, f, 'image/jpeg');
  }
  if ((m = /^\/shorts\/preview\/([0-9a-f]{8})\.jpg$/.exec(pathname))) {
    const f = path.join(app.moments.dirShorts, `preview-${m[1]}.jpg`);
    if (!fs.existsSync(f)) throw new HttpError(404, 'Файл не найден');
    return sendRanged(req, res, f, 'image/jpeg');
  }
  if ((m = /^\/shorts\/([0-9a-f]{8})\.mp4$/.exec(pathname))) {
    const s = app.moments.getShort(m[1]);
    const f = s ? path.join(app.moments.dirShorts, s.file) : '';
    if (!s || !fs.existsSync(f)) throw new HttpError(404, 'Файл не найден');
    return sendRanged(req, res, f, 'video/mp4');
  }
  throw new HttpError(404, 'Файл не найден');
}

/** Файл с поддержкой Range (перемотка видео). */
function sendRanged(req: IncomingMessage, res: ServerResponse, file: string, mime: string): void {
  const size = fs.statSync(file).size;
  const headers: Record<string, string | number> = { 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
    let start = m[1] ? Number(m[1]) : size - Number(m[2]);
    let end = m[1] ? (m[2] ? Number(m[2]) : size - 1) : size - 1;
    if (!m[1] && !m[2]) { start = 0; end = size - 1; }
    if (start < 0 || start >= size || end < start) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
    end = Math.min(end, size - 1);
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}

/** Готовая озвучка (data\tts\<16 hex>.wav). */
function serveTts(app: App, res: ServerResponse, name: string): void {
  if (!/^[a-f0-9]{16}\.wav$/.test(name)) throw new HttpError(404, 'Файл не найден');
  const file = path.join(app.opts.paths.dataDir, 'tts', name);
  if (!fs.existsSync(file)) throw new HttpError(404, 'Файл не найден');
  const data = fs.readFileSync(file);
  res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
  res.end(data);
}

/** Запуск выбранной программы для стрима (OBS Studio или Streamlabs Desktop), если она ещё не запущена. */
function launchObs(app: App): Promise<{ ok: boolean; already?: boolean; app: string }> {
  const s = app.db.getSettings();
  const info = STREAM_APPS[s.streamApp];
  const exe = resolveExe(s);
  const denied = exe ? launchDenied(exe, s.streamApp) : '';
  if (denied) return Promise.reject(new HttpError(400, denied));
  return new Promise((resolve, reject) => {
    execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true }, (_e, out) => {
      const lower = String(out).toLowerCase();
      if (info.processNames.some((n) => lower.includes(`"${n.toLowerCase()}"`))) return resolve({ ok: true, already: true, app: info.name });
      if (!exe) {
        return reject(new HttpError(400, s.streamApp === 'streamlabs'
          ? 'Streamlabs Desktop не найден. Укажите путь к «Streamlabs OBS.exe» или «Streamlabs Desktop.exe» в «Настройки → Программа для стрима».'
          : 'OBS не найден по указанному пути. Проверьте путь в «Настройки → Программа для стрима».'));
      }
      try {
        spawn(exe, [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' }).unref();
        resolve({ ok: true, app: info.name });
      } catch (e) { reject(new HttpError(500, `Не удалось запустить ${info.name}: ${(e as Error).message}`)); }
    });
  });
}

