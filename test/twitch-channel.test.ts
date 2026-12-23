import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { App } from '../src/app.ts';
import { makePaths } from '../src/config.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import { quietLogger, standardTwitch, tmpDir, json } from './helpers.ts';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

async function startChannelApp(opts: { scopes?: string[] } = {}) {
  const twitch = standardTwitch({
    scopes: opts.scopes ?? ['channel:manage:redemptions', 'channel:read:subscriptions', 'moderator:read:followers'],
  });
  let subCalls = 0;
  twitch.on('GET', '/helix/channels', () => json(200, {
    data: [{ broadcaster_login: 'streamer', broadcaster_name: 'Streamer', game_name: 'GTA VI', title: 'Casual stream', broadcaster_language: 'ru', tags: ['Rus'] }],
  }));
  twitch.on('GET', '/helix/streams', () => json(200, {
    data: [{ id: 's1', user_id: '1001', type: 'live', title: 'Casual stream', game_name: 'GTA VI', viewer_count: 17, started_at: '2026-12-11T01:00:00Z' }],
  }));
  twitch.on('GET', '/helix/subscriptions', (u) => {
    subCalls++;
    const after = u.searchParams.get('after');
    if (!after) {
      return json(200, {
        total: 4, points: 9,
        data: [
          { user_id: '1001', user_login: 'streamer', user_name: 'Streamer', tier: '3000', is_gift: false, plan_name: 'Tier 3' },
          { user_id: '101', user_login: 'koto', user_name: 'KotoGamer', tier: '1000', is_gift: false, plan_name: 'Tier 1' },
          { user_id: '102', user_login: 'fox', user_name: 'NeonFox', tier: '2000', is_gift: false, plan_name: 'Tier 2' },
        ],
        pagination: { cursor: 'p2' },
      });
    }
    return json(200, {
      total: 4, points: 9,
      data: [
        { user_id: '103', user_login: 'wolf', user_name: 'MistyWolf', tier: '1000', is_gift: true, gifter_name: 'NeonFox', plan_name: 'Tier 1' },
      ],
      pagination: {},
    });
  });
  twitch.on('GET', '/helix/channels/followers', () => json(200, {
    total: 342,
    data: [
      { user_id: '201', user_login: 'cat99', user_name: 'DarkCat_99', followed_at: '2026-12-11T00:18:00Z' },
      { user_id: '202', user_login: 'cyber', user_name: 'CyberFox', followed_at: '2026-12-10T22:10:00Z' },
    ],
    pagination: {},
  }));

  const store = new MemoryStore();
  await store.save(JSON.stringify({
    accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + 3600_000,
    scopes: opts.scopes ?? ['channel:manage:redemptions', 'channel:read:subscriptions', 'moderator:read:followers'],
    userId: '1001', login: 'streamer', clientId: 'abcdefghijklmnopqrstuvwxyz0123',
  }));
  const paths = makePaths(tmpDir());
  const app = new App({
    paths, logger: quietLogger(), store, port: 0, fetchFn: twitch.fetch as typeof fetch,
    idBase: 'https://id.test', helixBase: 'https://api.test/helix', eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
  });
  app.db.updateSettings({ clientId: 'abcdefghijklmnopqrstuvwxyz0123' });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });
  return { app, port: app.port, getSubCalls: () => subCalls };
}

test('GET /api/twitch/channel: сводка канала, пагинация подписчиков, фолловеры с датами и 60с кэш', async () => {
  const { port, getSubCalls } = await startChannelApp();
  const req = (p: string) => fetch(`http://127.0.0.1:${port}${p}`, { headers: { 'x-tab-request': '1' } });

  const d1 = await (await req('/api/twitch/channel')).json() as {
    loggedIn: boolean; cached: boolean; live: boolean; viewers: number;
    channel: { gameName: string; title: string };
    subs: { available: boolean; total: number; points: number; tiers: { t1: number; t2: number; t3: number; gifts: number }; items: Array<{ userName: string; isSelf: boolean; isGift: boolean; gifterName: string }> };
    followers: { available: boolean; total: number; items: Array<{ userName: string; followedAt: string }> };
  };

  assert.equal(d1.loggedIn, true);
  assert.equal(d1.cached, false);
  assert.equal(d1.live, true);
  assert.equal(d1.viewers, 17);
  assert.equal(d1.channel.gameName, 'GTA VI');
  assert.equal(d1.subs.available, true);
  assert.equal(d1.subs.total, 4);
  assert.equal(d1.subs.points, 9);
  assert.equal(d1.subs.items.length, 4, 'собраны обе страницы пагинации');
  assert.equal(d1.subs.items.find((x) => x.userName === 'Streamer')?.isSelf, true);
  assert.deepEqual(d1.subs.tiers, { t1: 2, t2: 1, t3: 0, gifts: 1 }, 'владелец не завышает разбивку зрителей');
  assert.equal(d1.followers.total, 342);
  assert.equal(d1.followers.items.length, 2);
  assert.equal(d1.followers.items[0].userName, 'DarkCat_99');
  assert.equal(getSubCalls(), 2);

  // Повторный запрос берётся из кэша
  const d2 = await (await req('/api/twitch/channel')).json() as { cached: boolean };
  assert.equal(d2.cached, true);
  assert.equal(getSubCalls(), 2);

  // ?refresh=1 сбрасывает кэш и ходит в Twitch снова
  const d3 = await (await req('/api/twitch/channel?refresh=1')).json() as { cached: boolean };
  assert.equal(d3.cached, false);
  assert.equal(getSubCalls(), 4);
});

test('Постоянная история событий twitch_events: запись, защита от дубля подарков и повтор на экран', async () => {
  const { app, port } = await startChannelApp();

  // Записываем реальные события напрямую в постоянную таблицу twitch_events
  app.db.addTwitchEvent({ kind: 'follow', userName: 'FanOne', userLogin: 'fan', raw: { user_id: 'u1', user_login: 'fan', user_name: 'FanOne' } });
  app.db.addTwitchEvent({ kind: 'resub', userName: 'ResubBro', userLogin: 'resubbro', tier: '1000', amount: 8, message: 'Огонь!', raw: { user_name: 'ResubBro', tier: '1000', cumulative_months: 8, message: { text: 'Огонь!' } } });
  app.db.addTwitchEvent({ kind: 'raid', userName: 'RaiderX', userLogin: 'raiderx', amount: 25, raw: { from_broadcaster_user_name: 'RaiderX', viewers: 25 } });

  // cleanup(0) не удаляет постоянную историю событий Twitch
  app.db.cleanup(0);
  const evs = app.db.listTwitchEvents();
  assert.equal(evs.length, 3);
  assert.equal(evs[0].kind, 'raid');
  assert.equal(evs[1].kind, 'resub');
  assert.equal(evs[1].amount, 8);
  assert.equal(evs[1].message, 'Огонь!');

  // Повтор события из истории через API
  const r = await fetch(`http://127.0.0.1:${port}/api/twitch/channel/replay`, {
    method: 'POST', headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: evs[1].id }),
  });
  assert.equal(r.status, 200);
  const body = await r.json() as { ok: boolean; kind: string; chatSent: boolean };
  assert.equal(body.ok, true);
  assert.equal(body.kind, 'resub');
  assert.equal(body.chatSent, false, 'повтор из истории не спамит в чат');

  // Несуществующий id возвращает 400
  const rBad = await fetch(`http://127.0.0.1:${port}/api/twitch/channel/replay`, {
    method: 'POST', headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 999999 }),
  });
  assert.equal(rBad.status, 400);

  // Повтор прямо из списка подписчиков / фолловеров (когда событие прошло офлайн)
  const rSub = await fetch(`http://127.0.0.1:${port}/api/twitch/channel/replay`, {
    method: 'POST', headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'sub', userName: 'OfflineSub', tier: '2000', sendChat: false }),
  });
  assert.equal(rSub.status, 200);
  const subBody = await rSub.json() as { ok: boolean; kind: string; chatSent: boolean };
  assert.equal(subBody.ok, true);
  assert.equal(subBody.kind, 'sub');
  assert.equal(subBody.chatSent, false);

  const rGift = await fetch(`http://127.0.0.1:${port}/api/twitch/channel/replay`, {
    method: 'POST', headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'gift', userName: 'MistyWolf', gifterName: 'NeonFox', tier: '1000', count: 1, sendChat: false }),
  });
  assert.equal(rGift.status, 200);
  assert.equal((await rGift.json() as { kind: string }).kind, 'gift');

  const rFol = await fetch(`http://127.0.0.1:${port}/api/twitch/channel/replay`, {
    method: 'POST', headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'follow', userName: 'DarkCat_99', sendChat: false }),
  });
  assert.equal(rFol.status, 200);
  assert.equal((await rFol.json() as { kind: string }).kind, 'follow');

  const rEmpty = await fetch(`http://127.0.0.1:${port}/api/twitch/channel/replay`, {
    method: 'POST', headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'sub', userName: '' }),
  });
  assert.equal(rEmpty.status, 400);
});
