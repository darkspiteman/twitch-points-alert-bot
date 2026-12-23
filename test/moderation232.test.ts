import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { App, SCOPE_MOD_BANS, SCOPE_MOD_CHAT } from '../src/app.ts';
import { ChatModerator, defaultModeration, evaluateModeration, isLinkWhitelisted, parseWhitelist } from '../src/chat-moderation.ts';
import type { ChatMessage } from '../src/chat.ts';
import { makePaths } from '../src/config.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import { standardTwitch, quietLogger, tmpDir, json } from './helpers.ts';

const CLIENT = 'abcdefghijklmnopqrstuvwxyz0123';
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

function twMsg(text: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm-' + Math.random().toString(36).slice(2),
    platform: 'twitch',
    userId: 'u1',
    user: 'Viewer',
    login: 'viewer',
    badges: [],
    color: '',
    text,
    parts: [{ t: text }],
    kind: 'msg',
    ts: Date.now(),
    ...extra,
  };
}

test('evaluateModeration checks slurs, links + path-scoped whitelist, caps, emotes, repeats, and role exemptions', () => {
  const s = { ...defaultModeration(), enabled: true };
  s.links.whitelist = 'twitch.tv, t.me/mychannel, youtube.com/@mychannel';

  const wl = parseWhitelist(s.links.whitelist);
  assert.equal(isLinkWhitelisted('https://clips.twitch.tv/Clip123', wl), true);
  assert.equal(isLinkWhitelisted('https://t.me/mychannel/42', wl), true);
  assert.equal(isLinkWhitelisted('https://t.me/spammer', wl), false);
  assert.equal(isLinkWhitelisted('https://youtube.com/@other', wl), false);

  // Slurs apply to VIP, subscribers and moderators (delete-only for mods so Twitch never unmods them; broadcaster exempt)
  const slurVip = evaluateModeration(twMsg('ты пидор', { badges: ['vip'] }), s);
  assert.equal(slurVip.hit, true);
  if (slurVip.hit) { assert.equal(slurVip.rule, 'slurs'); assert.equal(slurVip.timeoutSec, 600); }
  const slurMod = evaluateModeration(twMsg('ты пидор', { badges: ['moderator'] }), s);
  assert.equal(slurMod.hit, true);
  if (slurMod.hit) { assert.equal(slurMod.rule, 'slurs'); assert.equal(slurMod.timeoutSec, 0); }
  assert.equal(evaluateModeration(twMsg('смотри https://evil.test/free', { badges: ['moderator'] }), s).hit, false);
  assert.equal(evaluateModeration(twMsg('ты пидор', { badges: ['broadcaster'] }), s).hit, false);
  assert.equal(evaluateModeration(twMsg('хачапури и жидкость', { badges: [] }), s).hit, false);

  // Links: blocked for regular viewers, allowed when whitelisted, VIP, or permitted
  const badLink = evaluateModeration(twMsg('смотри https://evil.test/free'), s);
  assert.equal(badLink.hit, true);
  if (badLink.hit) { assert.equal(badLink.rule, 'links'); assert.equal(badLink.timeoutSec, 60); }
  assert.equal(evaluateModeration(twMsg('смотри https://t.me/mychannel'), s).hit, false);
  assert.equal(evaluateModeration(twMsg('смотри https://evil.test/free', { badges: ['vip'] }), s).hit, false);
  assert.equal(evaluateModeration(twMsg('смотри https://evil.test/free'), s, { permitted: true }).hit, false);

  // Caps: >= 70% uppercase with >= 12 letters (Cyrillic supported; short caps & normal text pass)
  assert.equal(evaluateModeration(twMsg('ПРИВЕТ'), s).hit, false, 'shorter than minChars');
  const caps = evaluateModeration(twMsg('ПРИВЕТ ВСЕМ КАК ДЕЛА ТУТ'), s);
  assert.equal(caps.hit, true);
  if (caps.hit) { assert.equal(caps.rule, 'caps'); assert.equal(caps.timeoutSec, 30); }
  assert.equal(evaluateModeration(twMsg('Привет всем, как дела на стриме?'), s).hit, false);

  // Emotes: > 8 Twitch emotes or Unicode emoji
  const parts9 = Array.from({ length: 9 }, () => ({ t: 'Kappa', e: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0' }));
  const em = evaluateModeration(twMsg('Kappa '.repeat(9), { parts: parts9 }), s);
  assert.equal(em.hit, true);
  if (em.hit) assert.equal(em.rule, 'emotes');
  assert.equal(evaluateModeration(twMsg('😀'.repeat(8)), s).hit, false);
  assert.equal(evaluateModeration(twMsg('😀'.repeat(9)), s).hit, true);

  // Repeats: >= 12 same chars or >= 5 same words
  const repChar = evaluateModeration(twMsg('ааааааааааааа'), s);
  assert.equal(repChar.hit, true);
  if (repChar.hit) assert.equal(repChar.rule, 'repeats');
  const repWord = evaluateModeration(twMsg('спам спам спам спам спам'), s);
  assert.equal(repWord.hit, true);
  if (repWord.hit) assert.equal(repWord.rule, 'repeats');
});

test('ChatModerator handles !permit, repeat message spam, delete vs timeout, and log persistence', async () => {
  let saved = '';
  let now = 100_000;
  const timeouts: Array<{ userId: string; sec: number }> = [];
  const deletes: string[] = [];
  const replies: string[] = [];

  const mod = new ChatModerator({
    log: quietLogger().child('chatmod'),
    journal: () => {},
    load: () => saved || null,
    save: (j) => { saved = j; },
    deleteMessage: async (id) => { deletes.push(id); },
    timeoutUser: async (userId, sec) => { timeouts.push({ userId, sec }); },
    sendChat: async (text) => { replies.push(text); },
    isBotUser: () => false,
    lang: () => 'ru',
    now: () => now,
  });
  mod.update({ enabled: true });

  // Mod grants !permit @Alice -> Alice can post a link for 60s
  assert.equal(mod.onChat(twMsg('!permit @Alice', { user: 'Mod', badges: ['moderator'] })), false);
  await new Promise((r) => setImmediate(r));
  assert.match(replies[0], /@Alice может отправить ссылку/);
  assert.equal(mod.onChat(twMsg('https://example.org', { user: 'Alice', login: 'alice', userId: 'u-alice' })), false);

  // After 61s permit expires -> link triggers 60s timeout
  now += 61_000;
  assert.equal(mod.onChat(twMsg('https://example.org', { user: 'Alice', login: 'alice', userId: 'u-alice' })), true);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(timeouts, [{ userId: 'u-alice', sec: 60 }]);

  // 3 identical messages in a row trigger repeat spam; timeoutSec=0 deletes instead of timing out
  mod.update({ repeats: { on: true, timeoutSec: 0, maxChars: 12, maxWords: 5 } });
  assert.equal(mod.onChat(twMsg('купи слона', { id: 'r1', userId: 'u-bob', user: 'Bob' })), false);
  assert.equal(mod.onChat(twMsg('купи слона', { id: 'r2', userId: 'u-bob', user: 'Bob' })), false);
  assert.equal(mod.onChat(twMsg('купи слона', { id: 'r3', userId: 'u-bob', user: 'Bob' })), true);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(deletes, ['r3']);
  assert.equal(mod.state().log.length, 2);
});

test('App + HTTP /api/moderation enforces via bot account, deletes moderator slurs as broadcaster, and blocks outgoing bot slurs', async () => {
  const banCalls: Array<{ auth: string; query: string; body: Record<string, unknown> }> = [];
  const delCalls: Array<{ auth: string; query: string }> = [];
  const msgCalls: Array<Record<string, unknown>> = [];
  const twitch = standardTwitch();
  const baseFetch = twitch.fetch;
  const customFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const auth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '');
    if (url.includes('/oauth2/validate')) {
      const tok = auth.replace(/^OAuth\s+/i, '');
      if (tok === 'bot-tok') return json(200, { client_id: CLIENT, login: 'helperbot', user_id: '2002', scopes: ['user:write:chat', SCOPE_MOD_CHAT, SCOPE_MOD_BANS], expires_in: 3600 });
      return json(200, { client_id: CLIENT, login: 'streamer', user_id: '1001', scopes: ['channel:manage:redemptions', 'user:read:chat', 'user:write:chat', SCOPE_MOD_CHAT], expires_in: 3600 });
    }
    if (url.includes('/helix/moderation/bans')) {
      banCalls.push({ auth, query: new URL(url).search, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      return json(200, { data: [] });
    }
    if (url.includes('/helix/moderation/chat') && init?.method === 'DELETE') {
      delCalls.push({ auth, query: new URL(url).search });
      return new Response(null, { status: 204 });
    }
    if (url.includes('/helix/chat/messages')) {
      msgCalls.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return json(200, { data: [{ message_id: 'm1', is_sent: true, drop_reason: null }] });
    }
    return baseFetch(input, init);
  };

  const store = new MemoryStore();
  store.value = JSON.stringify({ accessToken: 'owner-tok', refreshToken: 'r1', expiresAt: Date.now() + 3600_000, scopes: ['channel:manage:redemptions', 'user:read:chat', 'user:write:chat', SCOPE_MOD_CHAT], userId: '1001', login: 'streamer', clientId: CLIENT });
  const botTokenJson = JSON.stringify({ accessToken: 'bot-tok', refreshToken: 'r2', expiresAt: Date.now() + 3600_000, scopes: ['user:write:chat', SCOPE_MOD_CHAT, SCOPE_MOD_BANS], userId: '2002', login: 'helperbot', clientId: CLIENT });

  const app = new App({
    paths: makePaths(tmpDir()), logger: quietLogger(), store, port: 0,
    fetchFn: customFetch, idBase: 'https://id.test', helixBase: 'https://api.test/helix',
    eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
  });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  app.db.updateSettings({ clientId: CLIENT });
  app.db.setMeta('twitch_bot_tokens', 'enc:' + Buffer.from('test:' + botTokenJson, 'utf8').toString('base64'));
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });

  const req = (method: string, p: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: await r.json() as Record<string, any> }));

  const st = await req('GET', '/api/moderation');
  assert.equal(st.status, 200);
  assert.equal(st.body.moderation.ready.delete, true);
  assert.equal(st.body.moderation.ready.timeout, true);
  assert.equal(st.body.moderation.ready.ownerDelete, true);
  assert.equal(st.body.moderation.ready.actor, 'helperbot');

  // Enable moderation & add a custom command !spam
  await req('PUT', '/api/moderation/settings', { enabled: true });
  app.chatBot.upsertCommand({ name: '!spam', response: 'should not fire on link', cooldownSec: 0 });

  // Dry-run test endpoint
  const dry = await req('POST', '/api/moderation/test', { text: 'https://bad.invalid' });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.result.hit, true);
  assert.equal(dry.body.result.rule, 'links');

  // Violating message containing !spam + blocked link -> timed out by bot account, command does NOT execute
  app.chat.add(twMsg('!spam https://bad.invalid', { userId: 'u9', user: 'Spammer' }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(banCalls.length, 1);
  assert.equal(banCalls[0].auth, 'Bearer bot-tok');
  assert.match(banCalls[0].query, /moderator_id=2002/);
  assert.equal((banCalls[0].body.data as { duration?: number }).duration, 60);
  assert.equal(msgCalls.some((m) => m.message === 'should not fire on link'), false);

  // Moderator writing a slur -> deleted as broadcaster (never timed out / unmodded!)
  app.chat.add(twMsg('ты пидор', { id: 'mod-slur-1', userId: 'u-mod', user: 'SomeMod', badges: ['moderator'] }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(banCalls.length, 1, 'moderator must never be timed out');
  assert.equal(delCalls.length, 1, 'moderator slur must be deleted');
  assert.equal(delCalls[0].auth, 'Bearer owner-tok');
  assert.match(delCalls[0].query, /moderator_id=1001/);
  assert.match(delCalls[0].query, /message_id=mod-slur-1/);

  // Outgoing bot safety guard: automated bot sendChat containing a slur is blocked BEFORE reaching Twitch
  const beforeMsgs = msgCalls.length;
  const blocked = await app.sendChat('Привет ты пидор', { twitch: true, youtube: false }, 'bot');
  assert.equal(blocked.results[0].ok, false);
  assert.equal(msgCalls.length, beforeMsgs, 'bot must never post a slur to Twitch chat');
});
