import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { App } from '../src/app.ts';
import { makePaths, validateSettingsPatch } from '../src/config.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import { ChatBuffer, parseTwitchChat, applyTwitchChatEvent, hasOtherPlatformLink, onScreen, CHAT_MAX, type ChatMessage } from '../src/chat.ts';
import { parseYtMessage } from '../src/youtube.ts';
import { standardTwitch, quietLogger, tmpDir, waitFor, delay, json, type MockTwitch } from './helpers.ts';

// 2.1.0: общий чат Twitch + YouTube (док стримера и, по желанию, экран стрима).

const CLIENT = 'abcdefghijklmnopqrstuvwxyz0123';
const CHAT_SCOPES = ['channel:manage:redemptions', 'user:read:chat', 'user:write:chat'];
const G_ID = '123456789012-abcdefghijklmnopqrstuv.apps.googleusercontent.com';
const G_SECRET = 'GOCSPX-abcdefghijklmnop';
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

test('Kick and VK settings, independent buffers and read-only routing', async t => {
  const { app, port } = await startApp(standardTwitch());
  const status = app.chatStatus();
  assert.equal(status.kick.enabled, false);
  assert.equal(status.vk.enabled, false);
  const saved = await api(port, 'POST', '/api/settings', {
    kickChannel: 'https://kick.com/Example/', vkChannel: 'https://live.vkvideo.ru/another',
  });
  assert.equal(saved.status, 200);
  assert.equal(app.chatStatus().kick.channel, 'example');
  assert.equal(app.chatStatus().vk.channel, 'another');
  assert.equal((await api(port, 'POST', '/api/settings', { kickChannel: 'https://other.invalid/example' })).status, 400);
  const actions = t.mock.method(app.actions, 'onChat', () => {});
  const moments = t.mock.method(app.moments, 'onChat', () => {});
  for (const platform of ['kick', 'vk'] as const) {
    app.chat.add({ platform, id: '1', user: 'Viewer', userId: '1', badges: [], color: '', text: '!test',
      parts: [{ t: '!test' }], ts: Date.now(), kind: 'msg' });
  }
  assert.equal(actions.mock.callCount(), 0);
  assert.equal(moments.mock.callCount(), 0);
  assert.deepEqual(app.chat.list().map(m => m.platform), ['kick', 'vk']);
  await api(port, 'POST', '/api/settings', { kickChannel: 'different' });
  assert.deepEqual(app.chat.list().map(m => m.platform), ['vk']);
  assert.equal((await api(port, 'POST', '/api/chat/send', { text: 'hello', kick: true, vk: true })).status, 400);
});

async function startApp(twitch: MockTwitch) {
  const dir = tmpDir();
  const store = new MemoryStore();
  store.value = JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600_000, scopes: CHAT_SCOPES, userId: '1001', login: 'streamer', clientId: CLIENT });
  const app = new App({
    paths: makePaths(dir), logger: quietLogger(), store, port: 0, fetchFn: twitch.fetch as typeof fetch, idBase: 'https://id.test', helixBase: 'https://api.test/helix',
    eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
    googleOauthBase: 'https://oauth.test/g', youtubeApiBase: 'https://yt.test/youtube/v3', youtubeSearchMs: 40, youtubePollMs: 40,
  });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  app.db.updateSettings({ clientId: CLIENT });
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });
  return { app, port: app.port, dir };
}

const api = (port: number, method: string, p: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() as Record<string, any> }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Msg = Record<string, any>;
async function chatWs(port: number, kind: 'dock' | 'overlay', preview = false) {
  const msgs: Msg[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/chat?kind=${kind}${preview ? '&preview=1' : ''}`, { headers: { Origin: `http://127.0.0.1:${port}` } });
  ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
  await new Promise((r) => ws.on('open', r));
  cleanup.push(() => ws.close());
  await waitFor(() => msgs.some((m) => m.type === 'chat-init'));
  return { ws, msgs, chat: () => msgs.filter((m) => m.type === 'chat-msg').map((m) => m.msg as ChatMessage) };
}

function chatNotif(type: string, event: Record<string, unknown>) {
  return { metadata: { message_type: 'notification', subscription_type: type }, payload: { subscription: { type }, event } };
}
function twMsg(id: string, user: string, text: string, extra: Record<string, unknown> = {}) {
  return chatNotif('channel.chat.message', {
    message_id: id, chatter_user_id: 'u-' + user, chatter_user_login: user.toLowerCase(), chatter_user_name: user, color: '#FF0000', badges: [],
    message: { text, fragments: [{ type: 'text', text }] }, ...extra,
  });
}

test('чат: разбор сообщения Twitch (смайлики, значки, bits), удаление и очистка, ссылки на другие площадки, что можно на экран', () => {
  const m = parseTwitchChat({
    message_id: 'm1', chatter_user_id: '5', chatter_user_login: 'viewer', chatter_user_name: 'Viewer', color: '#1E90FF',
    badges: [{ set_id: 'moderator' }, { set_id: 'founder' }, { set_id: 'premium' }],
    message: { text: 'привет Kappa всем', fragments: [{ type: 'text', text: 'привет ' }, { type: 'emote', text: 'Kappa', emote: { id: '25' } }, { type: 'mention', text: ' всем' }] },
    cheer: { bits: 100 },
  }, 1000)!;
  assert.equal(m.platform, 'twitch');
  assert.equal(m.user, 'Viewer');
  assert.deepEqual(m.badges, ['moderator', 'subscriber'], 'founder → subscriber, неизвестные значки не показываются');
  assert.deepEqual(m.parts, [{ t: 'привет ' }, { t: 'Kappa', e: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0' }, { t: ' всем' }]);
  assert.equal(m.kind, 'paid');
  assert.equal(m.amount, '100 bits');
  assert.equal(parseTwitchChat({ message_id: 'x', color: 'javascript:1', message: { text: 'a' } })!.color, '', 'цвет — только #rrggbb');

  const buf = new ChatBuffer();
  const events: string[] = [];
  buf.on('add', (x: ChatMessage) => events.push('add:' + x.id));
  buf.on('remove', (_p: string, ids: string[]) => events.push('remove:' + ids.join(',')));
  buf.on('clear', (p: string | null) => events.push('clear:' + p));
  applyTwitchChatEvent(buf, 'channel.chat.message', twMsg('a1', 'Bob', 'one').payload.event);
  applyTwitchChatEvent(buf, 'channel.chat.message', twMsg('a1', 'Bob', 'one').payload.event); // повтор — не дублируется
  applyTwitchChatEvent(buf, 'channel.chat.message', twMsg('a2', 'Bob', 'two').payload.event);
  applyTwitchChatEvent(buf, 'channel.chat.message', twMsg('a3', 'Ann', 'three').payload.event);
  buf.add({ ...m, id: 'y1', platform: 'youtube' });
  applyTwitchChatEvent(buf, 'channel.chat.message_delete', { message_id: 'a3' });
  applyTwitchChatEvent(buf, 'channel.chat.clear_user_messages', { target_user_id: 'u-Bob' });
  assert.deepEqual(buf.list().map((x) => x.id), ['y1']);
  buf.add({ ...m, id: 'a9' });
  applyTwitchChatEvent(buf, 'channel.chat.clear', {});
  assert.deepEqual(buf.list().map((x) => x.id), ['y1'], 'очистка чата Twitch не трогает YouTube');
  assert.deepEqual(events, ['add:a1', 'add:a2', 'add:a3', 'add:y1', 'remove:a3', 'remove:a1,a2', 'add:a9', 'clear:twitch']);
  for (let i = 0; i < CHAT_MAX + 20; i++) buf.add({ ...m, id: 'n' + i });
  assert.equal(buf.list().length, CHAT_MAX, 'в памяти — не больше 200 сообщений');

  for (const s of ['смотрите на youtube.com/live/abc', 'https://youtu.be/x', 'go to KICK.com/me', 'vkvideo.ru/@me', 'm.youtube.com/watch']) assert.ok(hasOtherPlatformLink(s), s);
  for (const s of ['привет', 'twitch.tv/streamer', 'notyoutube.community', 'мой ютуб']) assert.ok(!hasOtherPlatformLink(s), s);

  const bots = new Set(['nightbot']);
  const yt = { ...m, platform: 'youtube' as const, text: 'hi' };
  const tw = { ...m, text: 'hi', user: 'Viewer' };
  assert.ok(!onScreen(tw, 'off', bots));
  assert.ok(onScreen(tw, 'twitch', bots) && !onScreen(yt, 'twitch', bots));
  assert.ok(onScreen(yt, 'all', bots));
  assert.ok(!onScreen({ ...tw, text: '  !song' }, 'all', bots), 'команды не показываются');
  assert.ok(!onScreen({ ...tw, user: 'Nightbot' }, 'all', bots), 'боты не показываются');
  assert.ok(!onScreen({ ...tw, history: true }, 'all', bots), 'история чата при подключении — не на экран');

  // YouTube: Super Chat, спонсорство, служебные события
  const sc = parseYtMessage({ id: 'y', snippet: { type: 'superChatEvent', publishedAt: '2026-11-21T10:00:00Z', superChatDetails: { amountDisplayString: 'RUB 100.00', userComment: 'спасибо' } },
    authorDetails: { channelId: 'UCx', displayName: 'Зритель', isChatSponsor: true, isChatModerator: true } }, false)!;
  assert.equal(sc.kind, 'paid');
  assert.equal(sc.amount, 'RUB 100.00');
  assert.equal(sc.text, 'спасибо');
  assert.deepEqual(sc.badges, ['moderator', 'member']);
  assert.equal(sc.ts, Date.parse('2026-11-21T10:00:00Z'));
  assert.equal(parseYtMessage({ id: 'z', snippet: { type: 'chatEndedEvent' } }, false), null);
  assert.equal(parseYtMessage({ id: 'z', snippet: { type: 'textMessageEvent', textMessageDetails: { messageText: 'hi' } }, authorDetails: { displayName: 'A' } }, true)!.history, true);

  // настройки
  assert.equal(validateSettingsPatch({ youtubeClientId: G_ID }).error, null);
  assert.match(validateSettingsPatch({ youtubeClientId: 'abc' }).error!, /Client ID Google/);
  assert.match(validateSettingsPatch({ youtubeClientSecret: 'GOCSPX key' }).error!, /Client secret/);
  assert.match(validateSettingsPatch({ chatOverlay: 'everything' }).error!, /режим чата/);
  assert.equal(validateSettingsPatch({ chatOverlayHideSec: 0, chatOverlayScale: 150, chatOverlayStyle: 'clear' }).error, null);
});

test('чат Twitch: док видит всё, экран — по режиму; удаление модератором; отправка от имени стримера без ссылок на другие площадки', async () => {
  const twitch = standardTwitch({ scopes: CHAT_SCOPES });
  const sent: Msg[] = [];
  let drop = false;
  twitch.on('POST', '/chat/messages', (_u, init) => {
    sent.push(JSON.parse(String(init.body)));
    return json(200, { data: [{ message_id: 'x', is_sent: !drop, drop_reason: drop ? { code: 'msg_duplicate', message: 'duplicate' } : null }] });
  });
  const { app, port, dir } = await startApp(twitch);
  assert.ok(app.auth.requestedScopes().includes('user:read:chat') && app.auth.requestedScopes().includes('user:write:chat'), 'права чата запрашиваются при входе');
  assert.ok(fs.existsSync(path.join(dir, 'chat-dock.html')) && fs.existsSync(path.join(dir, 'chat-overlay.html')), 'файлы-загрузчики чата');
  assert.match(fs.readFileSync(path.join(dir, 'chat-dock.html'), 'utf8'), /\/chat\/dock\?via=file/);

  // Подписки EventSub чата: условие — канал стримера, читает сам стример.
  await (app as unknown as { subscribe: (s: string) => Promise<void> }).subscribe('sess-chat');
  await waitFor(() => twitch.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/eventsub/subscriptions') && String(c.body).includes('channel.chat.')).length === 4);
  const chatSub = twitch.calls.map((c) => (c.method === 'POST' && c.url.endsWith('/eventsub/subscriptions') ? JSON.parse(String(c.body)) : null)).find((b) => b?.type === 'channel.chat.message');
  assert.deepEqual(chatSub.condition, { broadcaster_user_id: '1001', user_id: '1001' });

  const dock = await chatWs(port, 'dock');
  const scr = await chatWs(port, 'overlay');
  const init = dock.msgs.find((m) => m.type === 'chat-init')!;
  assert.equal(init.status.twitch.read, true);
  assert.equal(init.status.overlay, 'off');
  const st = await api(port, 'GET', '/api/stats');
  assert.equal(st.body.setup.sources.chatDock.count, 1);
  assert.equal(st.body.setup.sources.chatOverlay.count, 1);
  assert.match(st.body.setup.chatDockUrl, /\/chat\/dock$/);

  app.eventsub.emit('notification', twMsg('t1', 'Bob', 'привет'));
  await waitFor(() => dock.chat().length === 1);
  await delay(50);
  assert.equal(scr.chat().length, 0, 'экран выключен по умолчанию');

  assert.equal((await api(port, 'POST', '/api/settings', { chatOverlay: 'twitch' })).status, 200);
  await waitFor(() => scr.msgs.filter((m) => m.type === 'chat-init').length === 2);
  const reinit = scr.msgs.filter((m) => m.type === 'chat-init')[1];
  assert.equal(reinit.view.mode, 'twitch');
  assert.deepEqual(reinit.messages.map((m: ChatMessage) => m.id), ['t1'], 'после смены режима экран получает разрешённые сообщения');
  app.eventsub.emit('notification', twMsg('t2', 'Ann', '!song'));
  app.eventsub.emit('notification', twMsg('t3', 'Nightbot', 'бот'));
  app.eventsub.emit('notification', twMsg('t4', 'Ann', 'ура'));
  await waitFor(() => scr.chat().length === 1 && dock.chat().length === 4);
  assert.equal(scr.chat()[0].id, 't4', 'команды и боты на экран не попадают');
  app.chat.add({ id: 'y1', platform: 'youtube', userId: 'UC1', user: 'Ютубер', color: '', badges: [], parts: [{ t: 'hi' }], text: 'hi', ts: Date.now(), kind: 'msg' });
  await waitFor(() => dock.chat().length === 5);
  await delay(50);
  assert.equal(scr.chat().length, 1, 'режим «только Twitch»: YouTube на экран не идёт');

  app.eventsub.emit('notification', chatNotif('channel.chat.message_delete', { message_id: 't4', target_user_id: 'u-Ann' }));
  await waitFor(() => scr.msgs.some((m) => m.type === 'chat-del') && dock.msgs.some((m) => m.type === 'chat-del'));
  assert.deepEqual(scr.msgs.find((m) => m.type === 'chat-del')!.ids, ['t4']);

  // выключили чат Twitch — новые сообщения не принимаются
  await api(port, 'POST', '/api/settings', { chatTwitch: false });
  app.eventsub.emit('notification', twMsg('t5', 'Bob', 'после выключения'));
  await delay(50);
  assert.ok(!app.chat.list().some((m) => m.id === 't5'));
  await api(port, 'POST', '/api/settings', { chatTwitch: true });

  // отправка
  let r = await api(port, 'POST', '/api/chat/send', { text: '  Всем привет!\nКак дела?  ', twitch: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.results, [{ platform: 'twitch', ok: true }]);
  assert.deepEqual(sent[0], { broadcaster_id: '1001', sender_id: '1001', message: 'Всем привет! Как дела?' });
  r = await api(port, 'POST', '/api/chat/send', { text: 'я ещё на youtube.com/@me', twitch: true, youtube: true });
  assert.equal(sent.length, 1, 'ссылка на другую площадку в Twitch не уходит');
  assert.equal(r.body.results[0].ok, false);
  assert.match(r.body.results[0].error, /правилами одновременной трансляции/);
  assert.deepEqual(r.body.results[1], { platform: 'youtube', ok: false, error: 'Чат YouTube не подключён' });
  drop = true;
  r = await api(port, 'POST', '/api/chat/send', { text: 'повтор', twitch: true });
  assert.match(r.body.results[0].error, /Twitch не принял сообщение: duplicate/);
  assert.equal((await api(port, 'POST', '/api/chat/send', { text: '   ', twitch: true })).status, 400);
  assert.equal((await api(port, 'POST', '/api/chat/send', { text: 'x', twitch: false })).status, 400);
  assert.equal((await api(port, 'POST', '/api/chat/send', { text: 'x'.repeat(501), twitch: true })).status, 400);

  // английская панель: ошибки отправки переводятся
  await api(port, 'POST', '/api/settings', { language: 'en' });
  r = await api(port, 'POST', '/api/chat/send', { text: 'hi', youtube: true });
  assert.equal(r.body.results[0].error, 'YouTube chat isn’t connected');

  // страницы чата отдаются
  for (const p of ['/chat/dock', '/chat/overlay', '/chat/chat.js', '/chat/dock.css']) assert.equal((await fetch(`http://127.0.0.1:${port}${p}`)).status, 200, p);
});

test('чат Twitch: без прав user:read:chat — подсказка «войти заново», отправка не уходит', async () => {
  const twitch = standardTwitch({ scopes: ['channel:manage:redemptions'] });
  const { port } = await startApp(twitch);
  const st = (await api(port, 'GET', '/api/chat')).body.chat;
  assert.equal(st.twitch.loggedIn, true);
  assert.equal(st.twitch.read, false);
  const r = await api(port, 'POST', '/api/chat/send', { text: 'hi', twitch: true });
  assert.match(r.body.results[0].error, /войдите в Twitch заново/);
  assert.equal(twitch.count('POST', '/chat/messages'), 0);
});

test('чат YouTube: вход по коду, ключи и вход зашифрованы, поиск эфира только при открытом доке, чтение, удаление, отправка, квота, выход', async () => {
  const twitch = standardTwitch({ scopes: CHAT_SCOPES });
  twitch.on('POST', '/g/device/code', (_u, init) => {
    const b = new URLSearchParams(String(init.body));
    assert.equal(b.get('scope'), 'https://www.googleapis.com/auth/youtube');
    return json(200, { device_code: 'dev-1', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 1 });
  });
  let refreshes = 0;
  twitch.on('POST', '/g/token', (_u, init) => {
    const b = new URLSearchParams(String(init.body));
    assert.equal(b.get('client_secret'), G_SECRET);
    if (b.get('grant_type') === 'refresh_token') { refreshes++; return json(200, { access_token: 'ya29.refreshed', expires_in: 3600 }); }
    assert.equal(b.get('device_code'), 'dev-1');
    return json(200, { access_token: 'ya29.first', refresh_token: '1//refresh', expires_in: 3600 });
  });
  const revoked: string[] = [];
  twitch.on('POST', '/g/revoke', (_u, init) => { revoked.push(new URLSearchParams(String(init.body)).get('token')!); return json(200, {}); });
  twitch.on('GET', '/v3/channels', () => json(200, { items: [{ id: 'UC-me', snippet: { title: 'Мой канал' } }] }));
  let live = false;
  twitch.on('GET', '/v3/liveBroadcasts', () => json(200, { items: live ? [{ snippet: { title: 'Стрим на YouTube', liveChatId: 'LC1' } }] : [] }));
  let page = 0;
  let quota = false;
  const author = (name: string, id: string) => ({ channelId: id, displayName: name });
  twitch.on('GET', '/v3/liveChat/messages', (u) => {
    if (quota) return json(403, { error: { code: 403, message: 'quota', errors: [{ reason: 'quotaExceeded' }] } });
    assert.equal(u.searchParams.get('liveChatId'), 'LC1');
    page++;
    if (page > 1) assert.equal(u.searchParams.get('pageToken'), 'p' + (page - 1));
    const items = page === 1 ? [{ id: 'h1', snippet: { type: 'textMessageEvent', textMessageDetails: { messageText: 'старое' }, publishedAt: new Date().toISOString() }, authorDetails: author('Старый', 'UC-old') }]
      : page === 2 ? [
        { id: 'y2', snippet: { type: 'textMessageEvent', textMessageDetails: { messageText: 'привет с ютуба' }, publishedAt: new Date().toISOString() }, authorDetails: author('Ютубер', 'UC-a') },
        { id: 'y3', snippet: { type: 'superChatEvent', superChatDetails: { amountDisplayString: 'RUB 100.00', userComment: 'держи' }, publishedAt: new Date().toISOString() }, authorDetails: author('Щедрый', 'UC-b') }]
        : page === 3 ? [{ id: 'd1', snippet: { type: 'messageDeletedEvent', messageDeletedDetails: { deletedMessageId: 'y2' } } }]
          : [];
    return json(200, { items, nextPageToken: 'p' + page, pollingIntervalMillis: 0 });
  });
  const ytSent: Msg[] = [];
  twitch.on('POST', '/v3/liveChat/messages', (u, init) => { assert.equal(u.searchParams.get('part'), 'snippet'); ytSent.push(JSON.parse(String(init.body))); return json(200, { id: 'sent-1' }); });

  const { app, port } = await startApp(twitch);
  assert.equal((app.youtubeAuth.state.status as string), 'not_configured');
  assert.equal((await api(port, 'POST', '/api/youtube/login')).status, 400, 'без ключей вход невозможен');
  assert.equal((await api(port, 'POST', '/api/settings', { youtubeClientId: G_ID, youtubeClientSecret: G_SECRET, chatYoutube: true, chatOverlay: 'all' })).status, 200);
  assert.ok(String(app.db.rawSetting('youtubeClientSecret')).startsWith('enc:'), 'Client secret в базе зашифрован');
  assert.equal((await api(port, 'GET', '/api/state')).body.settings.youtubeClientSecret, '••••mnop', 'в панель — только маска');
  assert.equal((app.youtubeAuth.state.status as string), 'logged_out');

  const login = await api(port, 'POST', '/api/youtube/login');
  assert.equal(login.body.userCode, 'ABCD-EFGH');
  await waitFor(() => app.youtubeAuth.state.status === 'ok', 5000);
  assert.equal((app.youtubeAuth.state as { channel: string }).channel, 'Мой канал');
  const savedTokens = String(app.db.getMeta('youtube_tokens'));
  assert.ok(savedTokens.startsWith('enc:') && !savedTokens.includes('ya29') && !savedTokens.includes('1//refresh'), 'вход в YouTube в базе зашифрован');

  // Никто не смотрит чат — квоту не тратим.
  await delay(150);
  assert.equal(twitch.count('GET', '/v3/liveBroadcasts'), 0, 'без открытого дока эфир не ищется');
  assert.equal(app.youtube.state.phase, 'idle');

  const dock = await chatWs(port, 'dock');
  const scr = await chatWs(port, 'overlay');
  await waitFor(() => app.youtube.state.phase === 'searching');
  live = true;
  await waitFor(() => dock.chat().some((m) => m.id === 'y3'), 5000);
  const ids = dock.chat().map((m) => m.id);
  assert.deepEqual(ids.slice(0, 3), ['h1', 'y2', 'y3']);
  assert.equal(dock.chat()[0].history, true, 'первая порция — история');
  assert.equal(dock.chat()[2].kind, 'paid');
  assert.equal(dock.chat()[2].amount, 'RUB 100.00');
  assert.equal(dock.chat()[1].platform, 'youtube');
  await waitFor(() => dock.msgs.some((m) => m.type === 'chat-del' && m.platform === 'youtube' && m.ids[0] === 'y2'));
  assert.deepEqual(scr.chat().map((m) => m.id), ['y2', 'y3'], 'экран «все площадки»: без истории');
  assert.equal(app.youtube.state.phase, 'live');
  assert.equal(app.youtube.state.title, 'Стрим на YouTube');
  const status = (await api(port, 'GET', '/api/chat')).body.chat;
  assert.equal(status.youtube.chat.phase, 'live');
  assert.ok(status.youtube.chat.unitsToday > 1, 'квота считается');

  // отправка во все площадки
  twitch.on('POST', '/chat/messages', () => json(200, { data: [{ message_id: 'x', is_sent: true, drop_reason: null }] }));
  const before = app.youtubeUnits();
  const r = await api(port, 'POST', '/api/chat/send', { text: 'Привет всем!', twitch: true, youtube: true });
  assert.deepEqual(r.body.results, [{ platform: 'twitch', ok: true }, { platform: 'youtube', ok: true }]);
  assert.deepEqual(ytSent[0], { snippet: { liveChatId: 'LC1', type: 'textMessageEvent', textMessageDetails: { messageText: 'Привет всем!' } } });
  assert.ok(app.youtubeUnits() >= before + 20, 'сообщение — 20 единиц');
  const long = await api(port, 'POST', '/api/chat/send', { text: 'я'.repeat(201), youtube: true });
  assert.match(long.body.results[0].error, /200 символов/);

  // квота исчерпана
  quota = true;
  await waitFor(() => app.youtube.state.phase === 'quota', 5000);
  assert.match(app.youtube.state.message, /лимит/);

  // токен обновляется при истечении
  quota = false;
  (app.youtubeAuth as unknown as { tokens: { expiresAt: number } }).tokens.expiresAt = Date.now();
  await app.youtubeAuth.getAccessToken();
  assert.equal(refreshes, 1);

  // выход: доступ отзывается, вход стирается
  assert.equal((await api(port, 'POST', '/api/youtube/logout')).status, 200);
  assert.equal((app.youtubeAuth.state.status as string), 'logged_out');
  assert.equal(app.db.getMeta('youtube_tokens'), '');
  assert.deepEqual(revoked, ['1//refresh']);
});

test('чат YouTube: вход истёк (invalid_grant) — понятное сообщение; смена Client ID сбрасывает вход', async () => {
  const twitch = standardTwitch({ scopes: CHAT_SCOPES });
  twitch.on('POST', '/g/token', () => json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }));
  const { app, port } = await startApp(twitch);
  await api(port, 'POST', '/api/settings', { youtubeClientId: G_ID, youtubeClientSecret: G_SECRET, chatYoutube: true });
  // сохранённый вход с истёкшим токеном
  await (app.youtubeAuth as unknown as { o: { saveTokens: (j: string) => Promise<void> } }).o.saveTokens(JSON.stringify({ accessToken: 'old', refreshToken: 'dead', expiresAt: 0, clientId: G_ID, channelId: 'UC', channelTitle: 'Канал' }));
  await app.youtubeAuth.init();
  assert.equal((app.youtubeAuth.state.status as string), 'ok');
  await assert.rejects(app.youtubeAuth.getAccessToken());
  assert.equal((app.youtubeAuth.state.status as string), 'logged_out');
  assert.match((app.youtubeAuth.state as { message: string }).message, /Publish app/);
  assert.equal(app.db.getMeta('youtube_tokens'), '');

  await (app.youtubeAuth as unknown as { o: { saveTokens: (j: string) => Promise<void> } }).o.saveTokens(JSON.stringify({ accessToken: 'a', refreshToken: 'b', expiresAt: Date.now() + 3600_000, clientId: G_ID, channelId: 'UC', channelTitle: 'Канал' }));
  await app.youtubeAuth.init();
  assert.equal((app.youtubeAuth.state.status as string), 'ok');
  await api(port, 'POST', '/api/settings', { youtubeClientId: '999999999999-zyxwvutsrqponmlkjihgf.apps.googleusercontent.com' });
  assert.equal((app.youtubeAuth.state.status as string), 'logged_out', 'новый Client ID — нужен новый вход');
});
