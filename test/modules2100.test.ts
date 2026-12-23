import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { App } from '../src/app.ts';
import { MODULE_KEYS, cleanModules, defaultModules, makePaths, validateSettingsPatch } from '../src/config.ts';
import { Db } from '../src/db.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import { quietLogger, standardTwitch, tmpDir } from './helpers.ts';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

async function startApp() {
  const twitch = standardTwitch();
  const app = new App({
    paths: makePaths(tmpDir()), logger: quietLogger(), store: new MemoryStore(), port: 0, fetchFn: twitch.fetch as typeof fetch,
    idBase: 'https://id.test', helixBase: 'https://api.test/helix', eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
  });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });
  return { app, port: app.port };
}

const panel = (port: number, method: string, p: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test('modules: ровно 9 публичных модулей, строгая валидация и очистка чужих ключей', () => {
  assert.deepEqual([...MODULE_KEYS].sort(), ['actions', 'chatBot', 'counters', 'moments', 'multichat', 'phone', 'streamAlerts', 'telegram', 'tts']);
  assert.deepEqual(validateSettingsPatch({ modules: { chatBot: false, phone: false } }), {
    ok: { modules: { chatBot: false, phone: false } }, error: null,
  });
  assert.match(validateSettingsPatch({ modules: { chatBot: 'нет' } }).error ?? '', /true или false/);
  assert.deepEqual(cleanModules({ tts: false, games: false, coins: false, bogus: true }), { ...defaultModules(), tts: false });

  const db = new Db(path.join(tmpDir(), 'm.sqlite'));
  cleanup.push(() => db.close());
  assert.equal(db.getSettings().modules.chatBot, true);
  assert.equal(db.getSettings().modules.streamAlerts, true);
  db.updateSettings({ modules: { ...db.getSettings().modules, chatBot: false } });
  assert.equal(db.getSettings().modules.chatBot, false);
  assert.equal(db.getSettings().modules.tts, true);
});

test('GET /api/modules и POST /api/settings слияние модулей и modulesBusy()', async () => {
  const { app, port } = await startApp();
  const g0 = await (await panel(port, 'GET', '/api/modules')).json() as { modules: Record<string, boolean>; busy: Record<string, { reason: string }> };
  assert.equal(Object.keys(g0.modules).length, 9);
  assert.deepEqual(g0.busy, {});

  assert.equal((await panel(port, 'POST', '/api/settings', { modules: { chatBot: false } })).status, 200);
  assert.equal((await panel(port, 'POST', '/api/settings', { modules: { moments: false } })).status, 200);
  const g1 = await (await panel(port, 'GET', '/api/modules')).json() as { modules: Record<string, boolean> };
  assert.equal(g1.modules.chatBot, false, 'прежнее выключенное сохраняется при следующем изменении');
  assert.equal(g1.modules.moments, false);
  assert.equal(g1.modules.tts, true);

  // Когда модуль streamAlerts выключен — событие Twitch пропускается
  await panel(port, 'POST', '/api/settings', { modules: { streamAlerts: false } });
  assert.equal(app.moduleOn('streamAlerts'), false);
});
