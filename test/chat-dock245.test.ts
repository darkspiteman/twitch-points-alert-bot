import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { App } from '../src/app.ts';
import { ChatEmoteCatalog, applyEmotesToParts, sevenTvUrl, bttvUrl, ffzUrl } from '../src/chat-emotes.ts';
import { makePaths, validateSettingsPatch } from '../src/config.ts';
import { Db } from '../src/db.ts';
import { createServer } from '../src/server/http.ts';
import { MemoryStore, TestProtector } from '../src/secure-store.ts';
import { quietLogger } from './helpers.ts';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tab-chat245-'));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function mockEmoteFetch(opts: { failBttv?: boolean } = {}): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/7tv/emote-sets/global')) {
      return jsonResponse({
        emotes: [
          { id: '7tvGlob1', name: 'catJAM' },
          { id: '7tvGlobOverlap', name: 'OVERLAP' },
        ],
      });
    }
    if (url.endsWith('/7tv/users/twitch/999')) {
      return jsonResponse({
        emote_set: {
          emotes: [
            { id: '7tvChan1', name: 'coolHype' },
            { id: '7tvChanOverlap', name: 'OVERLAP' },
          ],
        },
      });
    }
    if (url.includes('/bttv/')) {
      if (opts.failBttv) return jsonResponse({ error: 'down' }, 503);
      if (url.endsWith('/bttv/emotes/global')) {
        return jsonResponse([{ id: 'bttvGlob1', code: 'KEKW' }]);
      }
      if (url.endsWith('/bttv/users/twitch/999')) {
        return jsonResponse({
          channelEmotes: [{ id: 'bttvChan1', code: 'LULW' }],
          sharedEmotes: [{ id: 'bttvShared1', code: 'Pepega' }],
        });
      }
      return jsonResponse({}, 404);
    }
    if (url.endsWith('/ffz/set/global')) {
      return jsonResponse({
        default_sets: [3],
        sets: { '3': { emoticons: [{ id: 12345, name: 'PogU', urls: { '1': '//x/1', '2': '//x/2' } }] } },
      });
    }
    if (url.endsWith('/ffz/room/id/999')) {
      return jsonResponse({
        room: { set: 77 },
        sets: { '77': { emoticons: [{ id: 54321, name: 'MonkaS', urls: { '1': '//x/1' } }] } },
      });
    }
    return jsonResponse({}, 404);
  }) as typeof fetch;
}

test('2.45.0: ChatEmoteCatalog loads 7TV/BTTV/FFZ, respects toggles & native Twitch emotes', async () => {
  const dir = tmpDir();
  try {
    const cat = new ChatEmoteCatalog({
      log: quietLogger().child('emotes'),
      fetchFn: mockEmoteFetch(),
      bases: { sevenTv: 'https://mock/7tv', bttv: 'https://mock/bttv', ffz: 'https://mock/ffz' },
      refreshMs: 0,
    });
    const st = await cat.refresh('999');
    assert.equal(st.counts.sevenTv, 3); // catJAM, coolHype, OVERLAP (channel overrides global)
    assert.equal(st.counts.bttv, 3);    // KEKW, LULW, Pepega
    assert.equal(st.counts.ffz, 2);     // PogU, MonkaS
    assert.equal(st.counts.total, 8);
    assert.deepEqual(st.errors, {});

    // Channel override check
    const full = cat.lookup({ sevenTv: true, bttv: true, ffz: true });
    assert.equal(full.get('OVERLAP')?.url, sevenTvUrl('7tvChanOverlap'));
    assert.equal(full.get('KEKW')?.url, bttvUrl('bttvGlob1'));
    assert.equal(full.get('PogU')?.url, ffzUrl(12345, { '2': 'x' }));
    assert.equal(full.get('MonkaS')?.url, ffzUrl(54321, { '1': 'x' }));

    // Native Twitch emote must NOT be overwritten
    const enriched = cat.enrich(
      [{ t: 'Привет catJAM ' }, { t: 'KEKW', e: 'https://static-cdn.jtvnw.net/emoticons/v2/native/default/dark/2.0' }, { t: ' PogU мир' }],
      { sevenTv: true, bttv: true, ffz: true },
    );
    assert.equal(enriched.length, 7);
    assert.deepEqual(enriched[0], { t: 'Привет ' });
    assert.deepEqual(enriched[1], { t: 'catJAM', e: sevenTvUrl('7tvGlob1') });
    assert.deepEqual(enriched[2], { t: ' ' });
    assert.equal(enriched[3].e, 'https://static-cdn.jtvnw.net/emoticons/v2/native/default/dark/2.0');
    assert.deepEqual(enriched[4], { t: ' ' });
    assert.deepEqual(enriched[5], { t: 'PogU', e: ffzUrl(12345, { '2': 'x' }) });
    assert.deepEqual(enriched[6], { t: ' мир' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2.45.0: applyEmotesToParts merges plain text and provider toggles filter accurately', async () => {
  const dir = tmpDir();
  try {
    const cat = new ChatEmoteCatalog({
      log: quietLogger().child('emotes'),
      fetchFn: mockEmoteFetch({ failBttv: true }),
      bases: { sevenTv: 'https://mock/7tv', bttv: 'https://mock/bttv', ffz: 'https://mock/ffz' },
      refreshMs: 0,
    });
    const st = await cat.refresh('999');
    assert.ok(st.errors.bttv);
    assert.equal(st.counts.sevenTv, 3);
    assert.equal(st.counts.ffz, 2);

    const onlyFfz = cat.enrich([{ t: 'catJAM PogU тест' }], { sevenTv: false, bttv: false, ffz: true });
    assert.deepEqual(onlyFfz, [
      { t: 'catJAM ' },
      { t: 'PogU', e: ffzUrl(12345, { '2': 'x' }) },
      { t: ' тест' },
    ]);

    const none = applyEmotesToParts([{ t: 'catJAM PogU' }], new Map());
    assert.deepEqual(none, [{ t: 'catJAM PogU' }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2.45.0: Db viewer_notes and twitch_chat_history CRUD and pruning', () => {
  const dir = tmpDir();
  const db = new Db(path.join(dir, 'bot.sqlite'));
  try {
    assert.equal(db.getViewerNote('twitch', 'u1'), null);
    db.setViewerNote('twitch', 'u1', 'PixelFox', 'Любит соулслайки');
    assert.equal(db.getViewerNote('twitch', 'u1')?.note, 'Любит соулслайки');
    assert.deepEqual(db.listViewerNoteKeys(), ['twitch:u1']);

    db.setViewerNote('twitch', 'u1', 'PixelFox', '   ');
    assert.equal(db.getViewerNote('twitch', 'u1'), null);
    assert.deepEqual(db.listViewerNoteKeys(), []);

    db.addTwitchChatMessage({ id: 'm1', ts: 1000, userId: 'u1', login: 'pixelfox', userName: 'PixelFox', text: 'Первое' });
    db.addTwitchChatMessage({ id: 'm2', ts: 2000, userId: 'u1', login: 'pixelfox', userName: 'PixelFox', text: 'Второе' });
    db.addTwitchChatMessage({ id: 'm3', ts: 3000, userId: 'u2', login: 'other', userName: 'Other', text: 'Чужое' });
    db.markTwitchChatDeleted(['m1']);
    const list = db.listTwitchChatByUser('u1', 'pixelfox', 10);
    assert.equal(list.length, 2);
    assert.equal(list[0].id, 'm2');
    assert.equal(list[0].deleted, 0);
    assert.equal(list[1].id, 'm1');
    assert.equal(list[1].deleted, 1);

    db.pruneTwitchChatHistory(1);
    const left = db.listTwitchChatByUser('u1', 'pixelfox', 10);
    assert.equal(left.length, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2.45.0: settings validation for emotes and chat dock options', () => {
  const res = validateSettingsPatch({
    chatEmotes7tv: false,
    chatEmotesBttv: true,
    chatEmotesFfz: false,
    chatDockHoverPause: false,
    chatDockHighlight: true,
    chatDockHighlightWords: 'платина, трофей, звук',
    chatDockHighlightSound: true,
  });
  assert.equal(res.error, null);
  assert.equal(res.ok.chatEmotes7tv, false);
  assert.equal(res.ok.chatDockHoverPause, false);
  assert.equal(res.ok.chatDockHighlightWords, 'платина, трофей, звук');
  assert.equal(res.ok.chatDockHighlightSound, true);
});

test('2.45.0: HTTP API — CSP, emote refresh, viewer dossier (Twitch local vs YouTube memory-only), notes, and quick moderation', async () => {
  const dir = tmpDir();
  const helixCalls: Array<{ method: string; url: string; body: string }> = [];
  const token = JSON.stringify({
    accessToken: 'tok-owner',
    refreshToken: 'ref-owner',
    expiresAt: Date.now() + 3600_000,
    scopes: ['channel:read:redemptions', 'user:read:chat', 'user:write:chat', 'moderator:manage:chat_messages', 'moderator:manage:banned_users'],
    userId: '999',
    login: 'streamer',
    clientId: 'client123',
  });
  const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : '';
    if (url.includes('/oauth2/validate')) {
      return jsonResponse({ client_id: 'client123', login: 'streamer', user_id: '999', scopes: JSON.parse(token).scopes, expires_in: 3600 });
    }
    if (url.includes('/chat/emotes/global')) {
      return jsonResponse({ data: [{ id: '25', name: 'Kappa' }, { id: '354', name: '4Head' }] });
    }
    if (url.includes('/chat/emotes?')) {
      return jsonResponse({ data: [{ id: 'emotesv2_abc123', name: 'coolGG' }] });
    }
    if (url.includes('/moderation/') || url.includes('/chat/messages')) {
      helixCalls.push({ method, url, body });
      if (url.includes('/chat/messages')) return jsonResponse({ data: [{ message_id: 'bot-msg-1', is_sent: true, drop_reason: null }] });
      return new Response(null, { status: 204 });
    }
    return jsonResponse({ data: [] });
  }) as typeof fetch;

  const store = new MemoryStore();
  store.value = token;
  const app = new App({
    paths: makePaths(dir),
    logger: quietLogger(),
    store,
    protector: new TestProtector(),
    port: 0,
    fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const mapped = u
        .replace('https://7tv.io/v3/', 'https://mock/7tv/')
        .replace('https://api.betterttv.net/3/cached/', 'https://mock/bttv/')
        .replace('https://api.frankerfacez.com/v1/', 'https://mock/ffz/');
      if (mapped.startsWith('https://mock/')) return mockEmoteFetch()(mapped, init);
      return fetchMock(input, init);
    }) as typeof fetch,
    idBase: 'http://mock-id.local',
    helixBase: 'http://mock-helix.local',
    eventsubUrl: 'ws://127.0.0.1:1/never',
    noAutoUpdateCheck: true,
    remotePort: 0,
  });
  app.db.updateSettings({ clientId: 'client123', allowManageRewards: false });

  const server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  app.port = port;

  try {
    await app.auth.init();

    // 1. CSP allows 7TV / BTTV / FFZ CDN emote prefixes
    const dockRes = await fetch(`${base}/chat/dock`);
    assert.equal(dockRes.status, 200);
    const csp = dockRes.headers.get('content-security-policy') ?? '';
    assert.match(csp, /https:\/\/cdn\.7tv\.app\/emote\//);
    assert.match(csp, /https:\/\/cdn\.betterttv\.net\/emote\//);
    assert.match(csp, /https:\/\/cdn\.frankerfacez\.com\/emote\//);

    // 2. Refresh emotes and verify enrichment on incoming Twitch message
    const refRes = await fetch(`${base}/api/chat/emotes/refresh`, { method: 'POST', headers: { 'x-tab-request': '1' } });
    assert.equal(refRes.status, 200);
    const refJson = (await refRes.json()) as { emotes: { counts: { total: number } } };
    assert.equal(refJson.emotes.counts.total, 8);

    // 2b. GET /api/chat/emotes returns grouped Twitch + 7TV + BTTV + FFZ lists
    const listRes = await fetch(`${base}/api/chat/emotes`);
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      twitch: { channel: Array<{ code: string; url: string }>; global: Array<{ code: string; url: string }> };
      '7tv': { channel: Array<{ code: string; url: string }>; global: Array<{ code: string; url: string }> };
      bttv: { channel: Array<{ code: string; url: string }>; global: Array<{ code: string; url: string }> };
      ffz: { channel: Array<{ code: string; url: string }>; global: Array<{ code: string; url: string }> };
    };
    assert.deepEqual(listJson.twitch.channel.map((e) => e.code), ['coolGG']);
    assert.match(listJson.twitch.channel[0].url, /^https:\/\/static-cdn\.jtvnw\.net\/emoticons\/v2\//);
    assert.deepEqual(listJson.twitch.global.map((e) => e.code), ['Kappa', '4Head']);
    assert.deepEqual(listJson['7tv'].channel.map((e) => e.code), ['coolHype', 'OVERLAP']);
    assert.deepEqual(listJson['7tv'].global.map((e) => e.code), ['catJAM', 'OVERLAP']);
    assert.equal(listJson.bttv.channel.length, 2);
    assert.equal(listJson.ffz.global.length, 1);

    app.chat.add({
      id: 'tw-1', platform: 'twitch', userId: '501', user: 'PixelFox', login: 'pixelfox',
      color: '#5BC8FF', badges: ['subscriber'], parts: [{ t: 'Привет catJAM KEKW' }],
      text: 'Привет catJAM KEKW', ts: Date.now(), kind: 'msg',
    });
    const stored = app.chat.list().find((m) => m.id === 'tw-1');
    assert.ok(stored);
    assert.ok(stored.parts.some((p) => p.t === 'catJAM' && p.e === sevenTvUrl('7tvGlob1')));
    assert.ok(stored.parts.some((p) => p.t === 'KEKW' && p.e === bttvUrl('bttvGlob1')));

    // Also add a YouTube message — must NEVER be saved to SQLite twitch_chat_history
    app.chat.add({
      id: 'yt-1', platform: 'youtube', userId: 'yt-chan-7', user: 'AlexYT',
      color: '', badges: [], parts: [{ t: 'Привет с YouTube' }],
      text: 'Привет с YouTube', ts: Date.now(), kind: 'msg',
    });
    assert.equal(app.db.listTwitchChatByUser('yt-chan-7', 'alexyt').length, 0);

    // 3. Save personal viewer note + fetch Twitch dossier
    const noteRes = await fetch(`${base}/api/chat/viewer/note`, {
      method: 'PUT',
      headers: { 'x-tab-request': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'twitch', userKey: '501', userName: 'PixelFox', note: 'Постоянный зритель' }),
    });
    assert.equal(noteRes.status, 200);
    const noteJson = (await noteRes.json()) as { ok: boolean; noteKeys: string[] };
    assert.equal(noteJson.ok, true);
    assert.ok(noteJson.noteKeys.includes('twitch:501'));

    const dTw = (await (await fetch(`${base}/api/chat/viewer?platform=twitch&userId=501&login=pixelfox&user=PixelFox`)).json()) as {
      viewer: { note: string; historySource: string; messages: Array<{ id: string }>; canModerate: { delete: boolean; timeout: boolean } };
    };
    assert.equal(dTw.viewer.note, 'Постоянный зритель');
    assert.equal(dTw.viewer.historySource, 'local');
    assert.equal(dTw.viewer.messages[0]?.id, 'tw-1');
    assert.equal(dTw.viewer.canModerate.delete, true);
    assert.equal(dTw.viewer.canModerate.timeout, true);

    // YouTube dossier uses memory-only history and cannot moderate via Twitch API
    const dYt = (await (await fetch(`${base}/api/chat/viewer?platform=youtube&userId=yt-chan-7&user=AlexYT`)).json()) as {
      viewer: { historySource: string; messages: Array<{ id: string }>; canModerate: { delete: boolean; timeout: boolean } };
    };
    assert.equal(dYt.viewer.historySource, 'memory');
    assert.equal(dYt.viewer.messages[0]?.id, 'yt-1');
    assert.equal(dYt.viewer.canModerate.delete, false);

    // 4. Quick moderation: permit, delete, timeout, ban, unban, and self-ban protection
    const postMod = (body: Record<string, unknown>) =>
      fetch(`${base}/api/chat/mod/action`, {
        method: 'POST',
        headers: { 'x-tab-request': '1', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    assert.equal((await postMod({ action: 'permit', login: 'pixelfox', user: 'PixelFox' })).status, 200);
    assert.equal(app.chatMod.hasPermit({ login: 'pixelfox', user: 'PixelFox' }), true);

    assert.equal((await postMod({ action: 'delete', messageId: 'tw-1', user: 'PixelFox' })).status, 200);
    assert.equal(app.chat.list().some((m) => m.id === 'tw-1'), false);
    assert.equal(app.db.listTwitchChatByUser('501', 'pixelfox')[0]?.deleted, 1);

    assert.equal((await postMod({ action: 'timeout', userId: '501', user: 'PixelFox', durationSec: 600 })).status, 200);
    assert.equal((await postMod({ action: 'ban', userId: '501', user: 'PixelFox' })).status, 200);
    assert.equal((await postMod({ action: 'unban', userId: '501', user: 'PixelFox' })).status, 200);

    // Broadcaster cannot ban themselves
    assert.equal((await postMod({ action: 'ban', userId: '999', user: 'streamer' })).status, 400);

    assert.ok(helixCalls.some((c) => c.method === 'DELETE' && c.url.includes('/moderation/chat')));
    assert.ok(helixCalls.some((c) => c.method === 'POST' && c.url.includes('/moderation/bans') && c.body.includes('"duration":600')));
    assert.ok(helixCalls.some((c) => c.method === 'DELETE' && c.url.includes('/moderation/bans')));
  } finally {
    await app.stop();
    await new Promise<void>((res) => server.close(() => res()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
