import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { App, SCOPE_BOT_ANNOUNCE } from '../src/app.ts';
import type { ChatMessage } from '../src/chat.ts';
import { checkModeratedText, formatStreamAnnounce } from '../src/chat-moderation.ts';
import { makePaths } from '../src/config.ts';
import { localize } from '../src/i18n.ts';
import { LocalTranslatorPool } from '../src/local-translate.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import { VkLiveChat } from '../src/vk-live-chat.ts';
import { standardTwitch, quietLogger, tmpDir, json } from './helpers.ts';

const CLIENT = 'abcdefghijklmnopqrstuvwxyz0123';
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

function tokenJson(opts: { userId: string; login: string; accessToken: string; scopes: string[] }) {
  return JSON.stringify({
    accessToken: opts.accessToken, refreshToken: 'ref-' + opts.userId, expiresAt: Date.now() + 3600_000,
    scopes: opts.scopes, userId: opts.userId, login: opts.login, clientId: CLIENT,
  });
}

test('moderation filter blocks Twitch Hateful Conduct slurs, banned words and links without false positives', () => {
  const mustBlock = [
    'ты пидор', 'пидорас', 'ПИДАРАС', 'педик', 'гомики', 'ниггер', 'нигеры', 'черномазый',
    'чурка', 'хачи', 'жиды', 'хохлы', 'кацапы', 'москали', 'русня', 'узкоглазый',
    'nigger', 'n1gga', 'faggot', 'fag', 'retard', 'tranny', 'kike', 'chink', 'spic',
  ];
  for (const s of mustBlock) {
    assert.deepEqual(checkModeratedText(s), { ok: false, reason: 'slur' }, `should block: ${s}`);
  }
  const safe = [
    'хачапури с сыром', 'жидкость', 'жидкий', 'Нигерия', 'хохлома', 'Москва',
    'русский', 'педаль', 'педиатр', 'гомеопатия', 'figure', 'spicy', 'kick', 'тюрбан',
  ];
  for (const s of safe) {
    assert.deepEqual(checkModeratedText(s), { ok: true }, `false positive: ${s}`);
  }
  assert.deepEqual(checkModeratedText('заходи на https://example.com'), { ok: false, reason: 'link' });
  assert.deepEqual(checkModeratedText('мой канал youtube.com/test'), { ok: false, reason: 'link' });
  assert.deepEqual(checkModeratedText('секретное стопслово тут', { extraWords: 'стопслово, другое' }), { ok: false, reason: 'banned_word' });
  assert.deepEqual(checkModeratedText('обычный текст', { extraWords: 'стопслово' }), { ok: true });
});

test('formatStreamAnnounce fills placeholders and trims cleanly', () => {
  assert.equal(formatStreamAnnounce('{channel} начал стрим: {title} ({game})', { channel: 'streamer', title: 'GTA VI', game: 'Grand Theft Auto VI' }),
    'streamer начал стрим: GTA VI (Grand Theft Auto VI)');
  assert.equal(formatStreamAnnounce('{channel} начал стрим: {title}', { channel: 'streamer', title: '', game: '' }),
    'streamer начал стрим');
});

test('separate bot Twitch account sends automated messages as bot while manual replies stay as streamer', async (t) => {
  const sentMessages: Array<{ auth: string; body: Record<string, unknown> }> = [];
  const sentAnnouncements: Array<{ auth: string; query: string; body: Record<string, unknown> }> = [];
  const twitch = standardTwitch();
  const baseFetch = twitch.fetch;
  const customFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const auth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '');
    if (url.includes('/oauth2/validate')) {
      const tok = auth.replace(/^OAuth\s+/i, '');
      if (tok === 'bot-tok') return json(200, { client_id: CLIENT, login: 'helperbot', user_id: '2002', scopes: ['user:write:chat', SCOPE_BOT_ANNOUNCE], expires_in: 3600 });
      return json(200, { client_id: CLIENT, login: 'streamer', user_id: '1001', scopes: ['channel:manage:redemptions', 'user:read:chat', 'user:write:chat'], expires_in: 3600 });
    }
    if (url.includes('/helix/chat/messages')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sentMessages.push({ auth, body });
      return json(200, { data: [{ message_id: 'm1', is_sent: true, drop_reason: null }] });
    }
    if (url.includes('/helix/chat/announcements')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sentAnnouncements.push({ auth, query: new URL(url).search, body });
      return new Response(null, { status: 204 });
    }
    if (url.includes('/helix/streams')) {
      return json(200, { data: [{ id: 'stream-42', user_id: '1001', type: 'live', title: 'Охота за платиной', game_name: 'GTA VI', viewer_count: 10, started_at: new Date().toISOString() }] });
    }
    return baseFetch(input, init);
  };

  const store = new MemoryStore();
  store.value = tokenJson({ userId: '1001', login: 'streamer', accessToken: 'owner-tok', scopes: ['channel:manage:redemptions', 'user:read:chat', 'user:write:chat'] });
  const botTokStr = tokenJson({ userId: '2002', login: 'helperbot', accessToken: 'bot-tok', scopes: ['user:write:chat', SCOPE_BOT_ANNOUNCE] });

  const app = new App({
    paths: makePaths(tmpDir()), logger: quietLogger(), store, port: 0,
    fetchFn: customFetch, idBase: 'https://id.test', helixBase: 'https://api.test/helix',
    eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
    chatTranslate: async (text) => text.includes('bad') ? 'ты пидор' : 'Привет чат',
  });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });
  app.db.updateSettings({ clientId: CLIENT, streamOnlineAnnounce: true, streamOnlineMessage: '{channel} начал стрим: {title} [{game}]', streamOnlineAnnounceColor: 'purple' });
  app.db.setMeta('twitch_bot_tokens', 'enc:' + Buffer.from('test:' + botTokStr, 'utf8').toString('base64'));
  await app.start();

  assert.equal(app.chatStatus().bot.loggedIn, true);
  assert.equal(app.chatStatus().bot.login, 'helperbot');
  assert.equal(app.chatStatus().bot.sameAsStreamer, false);

  // Manual reply -> sent as streamer
  await app.sendChat('Привет от стримера', { twitch: true, youtube: false });
  assert.equal(sentMessages.at(-1)?.auth, 'Bearer owner-tok');
  assert.equal(sentMessages.at(-1)?.body.sender_id, '1001');

  // Automated bot reply -> sent as bot
  await app.sendChat('Ответ бота', { twitch: true, youtube: false }, 'bot');
  assert.equal(sentMessages.at(-1)?.auth, 'Bearer bot-tok');
  assert.equal(sentMessages.at(-1)?.body.sender_id, '2002');
  assert.equal(sentMessages.at(-1)?.body.broadcaster_id, '1001');

  // Stream announcement via colored /announce as bot
  const a1 = await app.sendStreamAnnounce();
  assert.equal(a1.ok, true);
  assert.equal(a1.text, 'streamer начал стрим: Охота за платиной [GTA VI]');
  assert.equal(sentAnnouncements.length, 1);
  assert.equal(sentAnnouncements[0].auth, 'Bearer bot-tok');
  assert.match(sentAnnouncements[0].query, /broadcaster_id=1001/);
  assert.match(sentAnnouncements[0].query, /moderator_id=2002/);
  assert.equal(sentAnnouncements[0].body.color, 'purple');

  // Moderated auto-translation: blocked output never posts to Twitch chat, safe output posts as bot with @nick; bot's own messages ignored
  app.db.updateSettings({ chatAutoTranslate: true, chatAutoTranslatePostToChat: true, chatAutoTranslateUserCooldownSec: 0, language: 'ru' });
  const blockedMsg: ChatMessage = { id: 'm-bad', platform: 'twitch', userId: 'u1', user: 'Troll', badges: [], color: '', text: 'hello nice bad stream', parts: [{ t: 'hello nice bad stream' }], kind: 'msg', ts: Date.now() };
  app.chat.add(blockedMsg);
  await new Promise((r) => setImmediate(r));
  assert.equal(blockedMsg.translation, '[Перевод скрыт фильтром]');
  assert.equal(sentMessages.length, 2, 'blocked translation must not be sent to Twitch chat');

  const botEcho: ChatMessage = { id: 'm-bot', platform: 'twitch', userId: '2002', user: 'helperbot', badges: ['moderator'], color: '', text: 'Hello everyone here', parts: [{ t: 'Hello everyone here' }], kind: 'msg', ts: Date.now() };
  app.chat.add(botEcho);
  await new Promise((r) => setImmediate(r));
  assert.equal(botEcho.translation, undefined, 'bot account messages must not be translated');

  const okMsg: ChatMessage = { id: 'm-ok', platform: 'twitch', userId: 'u2', user: 'Alice', badges: [], color: '', text: 'Hello everyone here', parts: [{ t: 'Hello everyone here' }], kind: 'msg', ts: Date.now() };
  app.chat.add(okMsg);
  await new Promise((r) => setImmediate(r));
  assert.equal(okMsg.translation, '[RU перевод] Привет чат');
  assert.equal(sentMessages.length, 3);
  assert.equal(sentMessages.at(-1)?.auth, 'Bearer bot-tok');
  assert.equal(sentMessages.at(-1)?.body.message, '[RU · @Alice] Привет чат');

  // Test HTTP endpoint /api/chat/announce/test
  const res = await fetch(`http://127.0.0.1:${app.port}/api/chat/announce/test`, {
    method: 'POST', headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(res.status, 200);
  assert.equal(sentAnnouncements.length, 2);

  // Logout bot account -> automated messages fall back to streamer
  const outRes = await fetch(`http://127.0.0.1:${app.port}/api/chat/bot/logout`, {
    method: 'POST', headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(outRes.status, 200);
  await app.sendChat('Фоллбэк стримера', { twitch: true, youtube: false }, 'bot');
  assert.equal(sentMessages.at(-1)?.auth, 'Bearer owner-tok');
  assert.equal(sentMessages.at(-1)?.body.sender_id, '1001');
});

test('Block B: Kick/VK detail errors localize to English; VkLiveChat ignores NaN IDs without advancing cursor; remote wakes chatWanted', async (t) => {
  const app = new App({ paths: makePaths(tmpDir()), logger: quietLogger(), store: new MemoryStore(), port: 0, noAutoUpdateCheck: true });
  t.after(() => app.stop());
  app.db.updateSettings({ chatKick: true, kickChannel: 'bad channel!', chatVk: true, vkChannel: 'bad channel!' });
  app.kickChat.start();
  app.vkLiveChat.start();
  app.kickChat.kick();
  app.vkLiveChat.kick();
  const en = localize(app.chatStatus(), 'en');
  assert.equal(en.kick.chat.detail, 'Invalid Kick channel name');
  assert.equal(en.vk.chat.detail, 'Invalid VK channel name');

  // VkLiveChat NaN ID handling
  const received: string[] = [];
  let page = 0;
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });
  globalThis.fetch = (async () => {
    page++;
    if (page === 1) return json(200, { data: [{ id: 10, data: [] }] });
    return json(200, { data: [
      { id: 'bad', data: [{ type: 'text', content: JSON.stringify(['bad']) }], author: { id: 1, displayName: 'Bad' } },
      { id: 12, data: [{ type: 'text', content: JSON.stringify(['second']) }], author: { id: 2, displayName: 'Bob' } },
      { id: 11, data: [{ type: 'text', content: JSON.stringify(['first']) }], author: { id: 3, displayName: 'Ann' } },
    ] });
  }) as typeof fetch;

  const vk = new VkLiveChat({ channel: () => 'demo', enabled: () => true, onMessage: (m) => received.push(m.text), onState: () => {} });
  t.after(() => vk.stop());
  vk.start();
  await new Promise((r) => setTimeout(r, 30));
  await (vk as unknown as { poll: (c: string) => Promise<void> }).poll('demo');
  assert.deepEqual(received, ['first', 'second']);
});

test('LocalTranslatorPool reuses one persistent worker process and shuts down cleanly', async (t) => {
  const dir = tmpDir();
  const fakePy = path.join(dir, 'python-3.14.10', 'python.exe');
  fs.mkdirSync(path.dirname(fakePy), { recursive: true });
  fs.writeFileSync(fakePy, 'stub');
  const workerScript = path.join(dir, 'stub-worker.mjs');
  fs.writeFileSync(workerScript, `
    import readline from 'node:readline';
    let count = 0;
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      count++;
      process.stdout.write(JSON.stringify({ id: req.id, text: req.pair + ':' + count + ':' + req.text }) + String.fromCharCode(10));
    });
  `);
  let spawns = 0;
  const { spawn } = await import('node:child_process');
  const pool = new LocalTranslatorPool({
    idleMs: 60_000,
    requestMs: 5000,
    workerScript,
    spawnFn: ((_exe: string, args: readonly string[], options: Record<string, unknown>) => {
      spawns++;
      return spawn(process.execPath, [args[1]], options);
    }) as unknown as typeof spawn,
  });
  t.after(() => pool.stop());
  const r1 = await pool.translate('Привет', 'ru', 'en', dir);
  const r2 = await pool.translate('Hello', 'en', 'ru', dir);
  assert.equal(r1, 'ru_en:1:Привет');
  assert.equal(r2, 'en_ru:2:Hello');
  assert.equal(spawns, 1, 'should reuse a single persistent worker process');
  pool.stop();
  const r3 = await pool.translate('Снова', 'ru', 'en', dir);
  assert.equal(r3, 'ru_en:1:Снова');
  assert.equal(spawns, 2, 'should respawn cleanly after stop()');
});
