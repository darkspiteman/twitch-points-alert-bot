import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { App } from '../src/app.ts';
import { makePaths } from '../src/config.ts';
import { Db } from '../src/db.ts';
import { MediaLibrary } from '../src/media.ts';
import { PlaybackQueue, type OverlayTransport, type PlayItem } from '../src/queue.ts';
import { StreamAlerts } from '../src/stream-alerts.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import { quietLogger, standardTwitch, tmpDir } from './helpers.ts';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

/** Минимальный валидный WebM-заголовок (EBML + webm + VP9) для тестов импорта. */
function fakeWebm(): Buffer {
  return Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.from('webm\x00V_VP9\x00padding-bytes-for-sniff-check'),
  ]);
}

function makeHarness(opts: { live?: boolean; channelDir?: string } = {}) {
  const dir = tmpDir();
  const paths = makePaths(dir);
  const db = new Db(paths.dbFile);
  const media = new MediaLibrary(db, paths.mediaDir);
  const played: PlayItem[] = [];
  const transport: OverlayTransport = {
    overlayIds: () => ['ov-1'],
    play: (_ids, item) => { played.push(item); },
    stop: () => {},
  };
  const queue = new PlaybackQueue(
    transport,
    () => ({ maxQueueLength: 20, delayBeforeMs: 0, gapBetweenMs: 0, maxItemAgeSec: 120, maxDurationMs: 60_000, defaultImageDurationMs: 5000 }),
    quietLogger().child('queue'),
  );
  const chats: Array<{ text: string; announce?: boolean; announceColor?: string }> = [];
  const journal: Array<{ level: string; type: string; msg: string }> = [];
  let live = opts.live ?? true;
  const alerts = new StreamAlerts({
    db,
    media,
    queue,
    log: quietLogger().child('stream-alerts'),
    journal: (level, type, msg) => journal.push({ level, type, msg }),
    sendChat: async (text, o) => { chats.push({ text, announce: o.announce, announceColor: o.announceColor }); },
    isLive: () => live,
    lang: () => 'ru',
  });
  cleanup.push(() => { queue.dispose(); db.close(); });
  return { db, media, queue, alerts, played, chats, journal, setLive: (v: boolean) => { live = v; } };
}

test('События Twitch: все 6 типов ставятся в очередь с alertMeta и отправляют поздравления в чат', async () => {
  const h = makeHarness();

  const r1 = await h.alerts.handleEvent('channel.follow', { user_id: 'u1', user_login: 'cat', user_name: 'CatFan' });
  assert.equal(r1.ok, true);
  assert.equal(r1.chatSent, true);
  assert.equal(h.chats.length, 1);
  assert.match(h.chats[0].text, /CatFan/);
  assert.equal(h.chats[0].announce, false);

  const r2 = await h.alerts.handleEvent('channel.subscribe', { user_name: 'SubHero', tier: '2000', is_gift: false });
  assert.equal(r2.ok, true);
  assert.match(h.chats[1].text, /SubHero/);
  assert.match(h.chats[1].text, /Уровень 2/);
  assert.equal(h.chats[1].announce, true);

  const r3 = await h.alerts.handleEvent('channel.subscription.message', {
    user_name: 'OldFriend', tier: '1000', cumulative_months: 12, streak_months: 6, message: { text: 'С годовщиной!' },
  });
  assert.equal(r3.ok, true);
  assert.match(h.chats[2].text, /12/);

  const r4 = await h.alerts.handleEvent('channel.subscription.gift', { user_name: 'Santa', total: 5, cumulative_total: 10, tier: '1000', is_anonymous: false });
  assert.equal(r4.ok, true);
  assert.match(h.chats[3].text, /Santa/);
  assert.match(h.chats[3].text, /5/);

  const r5 = await h.alerts.handleEvent('channel.raid', { from_broadcaster_user_name: 'BossRaider', viewers: 33 });
  assert.equal(r5.ok, true);
  assert.match(h.chats[4].text, /BossRaider/);
  assert.match(h.chats[4].text, /33/);

  const r6 = await h.alerts.handleEvent('channel.cheer', { user_name: 'BitKing', bits: 500, message: 'На кофе!', is_anonymous: false });
  assert.equal(r6.ok, true);
  assert.match(h.chats[5].text, /BitKing/);
  assert.match(h.chats[5].text, /500/);

  // Первый элемент уже начал играть на overlay, остальные 5 в очереди.
  assert.equal(h.played.length, 1);
  assert.equal(h.played[0].alertMeta?.kind, 'follow');
  assert.equal(h.played[0].alertMeta?.user, 'CatFan');
  assert.equal(h.played[0].alertMeta?.jingle, 'follow');
  assert.equal(h.queue.length, 5);
});

test('Защита от дублей: дочерняя подарочная подписка (is_gift: true) и повторный фоллоу пропускаются', async () => {
  const h = makeHarness();

  // Дочерняя подписка из подарка не должна создавать второй алерт
  const giftChild = await h.alerts.handleEvent('channel.subscribe', { user_name: 'LuckyOne', tier: '1000', is_gift: true });
  assert.equal(giftChild.ok, false);
  assert.equal(h.chats.length, 0);

  // Повторный фоллоу тем же пользователем в рамках одного эфира пропускается
  const f1 = await h.alerts.handleEvent('channel.follow', { user_id: 'u42', user_login: 'troll', user_name: 'Troll' });
  const f2 = await h.alerts.handleEvent('channel.follow', { user_id: 'u42', user_login: 'troll', user_name: 'Troll' });
  assert.equal(f1.ok, true);
  assert.equal(f2.ok, false);

  // После старта нового эфира память сбрасывается
  h.alerts.onStreamOnline();
  const f3 = await h.alerts.handleEvent('channel.follow', { user_id: 'u42', user_login: 'troll', user_name: 'Troll' });
  assert.equal(f3.ok, true);
});

test('Пороги рейда/битсов, режим «Только в эфире» и выключатель модуля', async () => {
  const h = makeHarness({ live: false });
  const cfg = h.alerts.getConfig();
  cfg.onlyLive = true;
  cfg.events.raid.minAmount = 10;
  cfg.events.cheer.minAmount = 100;
  h.alerts.updateConfig(cfg);

  // Офлайн — реальное событие пропускается, а тест работает
  const off = await h.alerts.handleEvent('channel.follow', { user_id: 'u1', user_name: 'OfflineFan' });
  assert.equal(off.ok, false);
  const tRes = await h.alerts.test('follow');
  assert.equal(tRes.ok, true);
  assert.equal(tRes.chatSent, false, 'тест без sendChat не спамит в чат');

  // В эфире проверяем пороги
  h.setLive(true);
  const smallRaid = await h.alerts.handleEvent('channel.raid', { from_broadcaster_user_name: 'Mini', viewers: 3 });
  assert.equal(smallRaid.ok, false);
  const bigRaid = await h.alerts.handleEvent('channel.raid', { from_broadcaster_user_name: 'Mega', viewers: 15 });
  assert.equal(bigRaid.ok, true);

  const smallBits = await h.alerts.handleEvent('channel.cheer', { user_name: 'Tiny', bits: 50, message: 'hi' });
  assert.equal(smallBits.ok, false);

  // Выключаем модуль целиком
  h.db.updateSettings({ modules: { ...h.db.getSettings().modules, streamAlerts: false } });
  const muted = await h.alerts.handleEvent('channel.follow', { user_id: 'u99', user_name: 'Blocked' });
  assert.equal(muted.ok, false);
});

test('HTTP API /api/stream-alerts: чтение, сохранение и проверка события', async () => {
  const twitch = standardTwitch();
  const app = new App({
    paths: makePaths(tmpDir()), logger: quietLogger(), store: new MemoryStore(), port: 0,
    fetchFn: twitch.fetch as typeof fetch, idBase: 'https://id.test', helixBase: 'https://api.test/helix',
    eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
  });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });

  const req = (method: string, p: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${app.port}${p}`, {
      method, headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const g1 = await (await req('GET', '/api/stream-alerts')).json() as { config: { style: string } };
  assert.equal(g1.config.style, 'neon');

  const p1 = await (await req('PUT', '/api/stream-alerts', { ...g1.config, style: 'clean' })).json() as { config: { style: string } };
  assert.equal(p1.config.style, 'clean');

  const t1 = await (await req('POST', '/api/stream-alerts/test', { kind: 'raid', sendChat: false })).json() as { ok: boolean; kind: string };
  assert.equal(t1.ok, true);
  assert.equal(t1.kind, 'raid');
});
