import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { App } from '../src/app.ts';
import { ChatBot, formatUptime, normalizeAliases, normalizeTrigger, roleAllowed } from '../src/chat-bot.ts';
import type { ChatMessage } from '../src/chat.ts';
import { makePaths } from '../src/config.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import { standardTwitch, quietLogger, tmpDir, json } from './helpers.ts';

const CLIENT = 'abcdefghijklmnopqrstuvwxyz0123';
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

function msg(text: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm-' + Math.random().toString(36).slice(2),
    platform: 'twitch',
    userId: 'u1',
    user: 'Viewer',
    badges: [],
    color: '',
    text,
    parts: [{ t: text }],
    kind: 'msg',
    ts: Date.now(),
    ...extra,
  };
}

test('ChatBot triggers, aliases, roles, cooldowns, variables, and persistence', async () => {
  let saved = '';
  let now = 100_000;
  let live = true;
  const sent: Array<{ text: string; to: { twitch: boolean; youtube: boolean }; color?: string }> = [];
  const bot = new ChatBot({
    log: quietLogger().child('chatbot'),
    journal: () => {},
    sendChat: async (text, to, color) => { sent.push({ text, to, color }); },
    load: () => saved || null,
    save: (j) => { saved = j; },
    isLive: () => live,
    streamInfo: () => ({ channel: 'demo', title: 'Playing GTA VI', game: 'GTA VI', startedAt: now - 83 * 60_000 }),
    isBotUser: (m) => m.userId === 'bot-id',
    lang: () => 'ru',
    now: () => now,
  });

  assert.equal(normalizeTrigger('TG'), '!tg');
  assert.equal(normalizeTrigger('!тг'), '!тг');
  assert.equal(normalizeTrigger('bad name!'), '');
  assert.deepEqual(normalizeAliases('!тг, тг, !tg, !телега', '!tg'), ['!тг', '!телега']);
  assert.equal(roleAllowed([], 'sub'), false);
  assert.equal(roleAllowed(['subscriber'], 'sub'), true);
  assert.equal(roleAllowed(['moderator'], 'vip'), true);
  assert.equal(roleAllowed(['broadcaster'], 'broadcaster'), true);
  assert.equal(formatUptime(now - 83 * 60_000, now, 'ru'), '1 ч 23 мин');
  assert.equal(formatUptime(now - 83 * 60_000, now, 'en'), '1h 23m');

  const cmd = bot.upsertCommand({ name: '!hug', aliases: ['!обнять'], response: '{user} обнимает {target}! (всего {count}, эфир {uptime})', cooldownSec: 5 });
  assert.equal(cmd.name, '!hug');
  assert.deepEqual(cmd.aliases, ['!обнять']);
  assert.throws(() => bot.upsertCommand({ name: '!обнять', response: 'дубль' }), /уже занята/);

  // Works via Russian alias and increments {count}
  bot.onChat(msg('!обнять @Alice', { user: 'Bob' }));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, 'Bob обнимает Alice! (всего 1, эфир 1 ч 23 мин)');

  // Cooldown blocks viewer repeat within 5s, broadcaster bypasses cooldown
  now += 2000;
  bot.onChat(msg('!hug @Cat', { user: 'Bob' }));
  assert.equal(sent.length, 1);
  bot.onChat(msg('!hug @Cat', { user: 'Streamer', badges: ['broadcaster'] }));
  assert.equal(sent.length, 2);

  // Bot account and KNOWN_BOTS are ignored
  now += 10_000;
  bot.onChat(msg('!hug @Cat', { user: 'Nightbot', userId: 'nb' }));
  bot.onChat(msg('!hug @Cat', { user: 'MyBot', userId: 'bot-id' }));
  assert.equal(sent.length, 2);

  // Role restriction
  bot.upsertCommand({ name: '!modonly', response: 'secret {game}', role: 'mod', cooldownSec: 0 });
  bot.onChat(msg('!modonly', { user: 'Viewer', badges: [] }));
  assert.equal(sent.length, 2);
  bot.onChat(msg('!modonly', { user: 'Mod', badges: ['moderator'] }));
  assert.equal(sent.length, 3);
  assert.equal(sent[2].text, 'secret GTA VI');

  // Persists across reload
  const reloaded = new ChatBot({
    log: quietLogger().child('chatbot'), journal: () => {}, sendChat: async () => {},
    load: () => saved, save: () => {}, isLive: () => false,
    streamInfo: () => ({ channel: 'demo', title: '', game: '', startedAt: null }),
    isBotUser: () => false, lang: () => 'ru',
  });
  assert.equal(reloaded.state().commands.length, 2);
  assert.equal(reloaded.state().commands[0].count, 2);
});

test('ChatBot timers fire only while live, after intervalMin and minLines, and import/export works', async () => {
  let saved = '';
  let now = 1_000_000;
  let live = false;
  const sent: Array<{ text: string; color?: string }> = [];
  const bot = new ChatBot({
    log: quietLogger().child('chatbot'), journal: () => {},
    sendChat: async (text, _to, color) => { sent.push({ text, color }); },
    load: () => saved || null, save: (j) => { saved = j; },
    isLive: () => live,
    streamInfo: () => ({ channel: 'demo', title: 'Stream', game: 'Game', startedAt: now }),
    isBotUser: () => false, lang: () => 'ru', now: () => now,
  });

  const imported = bot.importConfig({
    commands: [{ name: '!tg', aliases: ['!тг'], response: 'Telegram link', cooldownSec: 5 }],
    timers: [{ name: 'Соцсети', message: 'Подписывайтесь! ({game})', intervalMin: 30, minLines: 3, announceColor: 'blue' }],
  });
  assert.deepEqual(imported, { commands: 1, timers: 1 });
  assert.equal(bot.exportConfig().commands.length, 1);
  assert.equal(bot.exportConfig().timers.length, 1);

  // Offline: timer does not fire
  now += 40 * 60_000;
  await bot.tickTimers();
  assert.equal(sent.length, 0);

  // Goes live: initializes baseline
  live = true;
  await bot.tickTimers();
  assert.equal(sent.length, 0);

  // Only 2 viewer messages + 1 command -> not enough lines (minLines = 3)
  bot.onChat(msg('привет 1'));
  bot.onChat(msg('привет 2'));
  bot.onChat(msg('!tg'));
  now += 31 * 60_000;
  await bot.tickTimers();
  assert.equal(sent.length, 1, 'only the !tg command replied, timer waited for 3rd non-command message');

  // 3rd non-command message -> timer fires!
  bot.onChat(msg('привет 3'));
  await bot.tickTimers();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].text, 'Подписывайтесь! (Game)');
  assert.equal(sent[1].color, 'blue');

  // Immediately next tick -> does not double-fire
  await bot.tickTimers();
  assert.equal(sent.length, 2);
});

test('HTTP API /api/chatbot CRUD, import/export, test button and YouTube link in custom command', async () => {
  const sentMessages: Array<Record<string, unknown>> = [];
  const twitch = standardTwitch();
  const baseFetch = twitch.fetch;
  const customFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/oauth2/validate')) {
      return json(200, { client_id: CLIENT, login: 'streamer', user_id: '1001', scopes: ['channel:manage:redemptions', 'user:read:chat', 'user:write:chat'], expires_in: 3600 });
    }
    if (url.includes('/helix/chat/messages')) {
      sentMessages.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return json(200, { data: [{ message_id: 'm1', is_sent: true, drop_reason: null }] });
    }
    return baseFetch(input, init);
  };
  const store = new MemoryStore();
  store.value = JSON.stringify({
    accessToken: 'owner-tok', refreshToken: 'r', expiresAt: Date.now() + 3600_000,
    scopes: ['channel:manage:redemptions', 'user:read:chat', 'user:write:chat'], userId: '1001', login: 'streamer', clientId: CLIENT,
  });
  const app = new App({
    paths: makePaths(tmpDir()), logger: quietLogger(), store, port: 0, fetchFn: customFetch,
    idBase: 'https://id.test', helixBase: 'https://api.test/helix', eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
  });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  app.db.updateSettings({ clientId: CLIENT });
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });

  const req = (method: string, p: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: await r.json() as Record<string, any> }));

  // Create command containing streamer's YouTube channel link and test it
  const created = await req('POST', '/api/chatbot/command', { name: '!yt', aliases: ['!ютуб'], response: 'YouTube: https://youtube.com/@demo', cooldownSec: 5 });
  assert.equal(created.status, 200);
  const id = created.body.command.id as string;
  const tested = await req('POST', `/api/chatbot/command/${id}/test`, {});
  assert.equal(tested.status, 200);
  assert.equal(sentMessages.at(-1)?.message, 'YouTube: https://youtube.com/@demo');

  // Timer create + export + delete
  const tmr = await req('POST', '/api/chatbot/timer', { name: 'Promo', message: 'Check links!', intervalMin: 30, minLines: 10 });
  assert.equal(tmr.status, 200);
  const exp = await req('GET', '/api/chatbot/export');
  assert.equal(exp.status, 200);
  assert.equal(exp.body.commands.length, 1);
  assert.equal(exp.body.timers.length, 1);

  const del = await req('DELETE', `/api/chatbot/command/${id}`);
  assert.equal(del.status, 200);
  assert.equal(del.body.chatbot.commands.length, 0);
});
