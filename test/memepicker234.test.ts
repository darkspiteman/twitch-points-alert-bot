import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { App } from '../src/app.ts';
import { makePaths } from '../src/config.ts';
import { parseKlipyUrl, findCatalogMeme, formatMemeCatalogChat, MemeChatHelper } from '../src/meme-picker.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import type { MediaRow } from '../src/db.ts';
import { standardTwitch, quietLogger, tmpDir, waitFor } from './helpers.ts';

const ROOT = path.join(import.meta.dirname, '..');
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

function makeMedia(id: string, name: string, kind: MediaRow['kind'] = 'video', inCat = 1): MediaRow {
  return {
    id, name, file_name: `${id}.webm`, kind, mime: kind === 'audio' ? 'audio/mpeg' : 'video/webm',
    size: 100, duration_ms: 2000, status: 'ok', status_msg: '', created_at: Date.now(),
    source: 'upload', remote_ref: '', attribution: '', source_url: '', in_catalog: inCat, preview_url: '',
  };
}

function makeFakeKlipyFetch() {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (u.includes('api.klipy.com/api/v1/')) {
      if (u.includes('/clips/search') && u.includes('q=empty')) {
        return new Response(JSON.stringify({ result: true, data: { data: [] } }), { status: 200 });
      }
      if (u.includes('/gifs/search') && u.includes('q=empty')) {
        return new Response(JSON.stringify({ result: true, data: { data: [] } }), { status: 200 });
      }
      if (u.includes('/clips/search') && u.includes('q=gifonly')) {
        return new Response(JSON.stringify({ result: true, data: { data: [] } }), { status: 200 });
      }
      if (u.includes('/gifs/search') && u.includes('q=gifonly')) {
        return new Response(JSON.stringify({
          result: true,
          data: { data: [{ slug: 'gif-cat--1', title: 'Gif Cat', file: { md: { gif: { url: 'https://static.klipy.com/gif-cat.gif' }, webp: { url: 'https://static.klipy.com/gif-cat.webp' } } } }] },
        }), { status: 200 });
      }
      if (u.includes('/clips/items')) {
        return new Response(JSON.stringify({
          result: true,
          data: { data: [{ slug: 'dancing-cat', title: 'Dancing Cat', file: { mp4: 'https://static.klipy.com/dancing-cat.mp4', jpg: 'https://static.klipy.com/dancing-cat.jpg' } }] },
        }), { status: 200 });
      }
      if (u.includes('/clips/search')) {
        return new Response(JSON.stringify({
          result: true,
          data: { data: [{ slug: 'found-clip--xyz', title: 'Found Clip', file: { mp4: 'https://static.klipy.com/found-clip.mp4', jpg: 'https://static.klipy.com/found-clip.jpg' } }] },
        }), { status: 200 });
      }
    }
    return standardTwitch().fetch(input, init);
  };
}

async function startApp(dir = tmpDir()) {
  const twitch = standardTwitch();
  const fakeKlipy = makeFakeKlipyFetch();
  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (u.includes('api.klipy.com')) return fakeKlipy(input, init);
    return twitch.fetch(input, init);
  };
  const app = new App({
    paths: makePaths(dir), logger: quietLogger(), store: new MemoryStore(), port: 0, fetchFn: fetchFn as typeof fetch,
    idBase: 'https://id.test', helixBase: 'https://api.test/helix', eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
  });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });
  return { app, port: app.port, dir, twitch };
}

const api = (port: number, method: string, p: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

test('parseKlipyUrl: распознаёт ссылки klipy.com и отклоняет чужие сайты', () => {
  assert.deepEqual(parseKlipyUrl('https://klipy.com/clips/dancing-cat--abc123'), { type: 'clips', slug: 'dancing-cat--abc123' });
  assert.deepEqual(parseKlipyUrl('https://www.klipy.com/ru/gifs/cat-jam/?ref=1'), { type: 'gifs', slug: 'cat-jam' });
  assert.deepEqual(parseKlipyUrl('klipy.com/stickers/happy_cat'), { type: 'stickers', slug: 'happy_cat' });
  assert.equal(parseKlipyUrl('https://evil.com/clips/cat'), null);
  assert.equal(parseKlipyUrl('https://klipy.com/other/cat'), null);
  assert.equal(parseKlipyUrl('кот танцует'), null);
});

test('findCatalogMeme: ищет по номеру (#N / N), точному имени, началу и вхождению', () => {
  const cat = [makeMedia('a', 'Кот в шоке'), makeMedia('b', 'Громкий буп', 'audio'), makeMedia('c', 'Провал миссии')];
  assert.equal(findCatalogMeme(cat, '2')?.media.id, 'b');
  assert.equal(findCatalogMeme(cat, '#3')?.media.id, 'c');
  assert.equal(findCatalogMeme(cat, '99'), null);
  assert.equal(findCatalogMeme(cat, 'громкий буп')?.media.id, 'b');
  assert.equal(findCatalogMeme(cat, 'провал')?.media.id, 'c');
  assert.equal(findCatalogMeme(cat, 'буп')?.media.id, 'b');
  assert.equal(findCatalogMeme(cat, 'неизвестно'), null);
});

test('MemeChatHelper: команда !мемы отвечает со списком и соблюдает паузу', () => {
  const sent: string[] = [];
  let now = 100_000;
  const cat = [makeMedia('a', 'Кот'), makeMedia('b', 'Буп', 'audio')];
  const helper = new MemeChatHelper({
    catalog: () => cat, hasKlipyReward: () => true, hasAnyMemeReward: () => true,
    lang: () => 'ru', sendChat: async (t) => { sent.push(t); }, now: () => now,
  });
  const msg = { id: '1', platform: 'twitch' as const, user: 'Viewer', userId: 'u1', color: '', badges: [], text: '!мемы', parts: [{ t: '!мемы' }], kind: 'msg' as const, ts: now };
  helper.onChat(msg);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /1 — Кот/);
  assert.match(sent[0], /2 — Буп/);
  assert.match(sent[0], /klipy\.com/);
  // Повтор раньше 15 с игнорируется
  helper.onChat(msg);
  assert.equal(sent.length, 1);
  now += 20_000;
  helper.onChat(msg);
  assert.equal(sent.length, 2);

  const enText = formatMemeCatalogChat(cat, false, 'en');
  assert.match(enText, /^🎬 Memes: 1 — Кот · 2 — Буп/);
});

test('интеграция: каталог в Медиатеке, режим выбора мема, ссылка klipy.com, поиск Klipy с фолбэком на GIF и защита', async () => {
  const { app, port } = await startApp();
  app.db.updateSettings({ klipyApiKey: 'test_klipy_key_123456', klipyContentFilter: 'medium', gapBetweenMs: 10 });

  // Добавляем медиафайл в медиатеку и включаем в каталог
  const m = app.media.add('cat-boop.wav', Buffer.concat([
    Buffer.from('RIFF'), Buffer.from([36, 0, 0, 0]), Buffer.from('WAVEfmt '), Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 68, 172, 0, 0, 136, 88, 1, 0, 2, 0, 16, 0]),
    Buffer.from('data'), Buffer.from([0, 0, 0, 0]),
  ]));
  const catRes = await api(port, 'POST', `/api/media/${m.id}/catalog`, { inCatalog: true });
  assert.equal(catRes.status, 200);
  assert.equal(app.db.catalogMedia().length, 1);

  // Создаём локальную награду и включаем выбор мема (каталог + Klipy)
  const loc = await (await api(port, 'POST', '/api/rewards/local', { title: 'Выбор мема' })).json() as { id: string };
  const upd = await api(port, 'POST', `/api/rewards/${loc.id}`, { bot_enabled: true, meme_mode: 'both', meme_klipy_type: 'clips_or_gifs', meme_review: false });
  assert.equal(upd.status, 200);

  // 1. Выбор по номеру из каталога («1») → в очереди наш локальный файл
  const sim1 = await (await api(port, 'POST', `/api/rewards/${loc.id}/simulate`, { user: 'Alice', input: '1' })).json() as { result: string };
  assert.equal(sim1.result, 'queued');

  // 2. Выбор по ссылке klipy.com → проходит без блокировки ссылок и подготавливается через klipyItem
  const sim2 = await (await api(port, 'POST', `/api/rewards/${loc.id}/simulate`, { user: 'Bob', input: 'https://klipy.com/clips/dancing-cat' })).json() as { result: string };
  assert.equal(sim2.result, 'queued');

  // 3. Поиск по слову зрителя → PlaybackQueue сам вызывает prepare(item) и отправляет в overlay реальный URL из Klipy!
  const ovWs = new WebSocket(`ws://127.0.0.1:${port}/ws/overlay`);
  cleanup.push(() => { try { ovWs.close(); } catch { /* */ } });
  const played: Array<{ item?: { visual?: { url?: string; kind?: string } | null; caption?: string | null } }> = [];
  ovWs.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as { type?: string; item?: { id?: string; visual?: { url?: string; kind?: string } | null; caption?: string | null } };
    if (msg.type === 'play' && msg.item?.id) {
      played.push(msg);
      ovWs.send(JSON.stringify({ type: 'ended', id: msg.item.id }));
    }
  });
  await new Promise<void>((r) => ovWs.once('open', () => r()));
  ovWs.send(JSON.stringify({ type: 'hello', isObs: true }));
  await waitFor(() => app.hub.overlayIds().length === 1, 2000);

  const simSearch = await (await api(port, 'POST', `/api/rewards/${loc.id}/simulate`, { user: 'Carol', input: 'gifonly' })).json() as { result: string };
  assert.equal(simSearch.result, 'queued');
  await waitFor(() => played.some((p) => p.item?.caption?.startsWith('Carol:')), 4000);
  const searchPlay = played.find((p) => p.item?.caption?.startsWith('Carol:'));
  assert.equal(searchPlay?.item?.visual?.url, 'https://static.klipy.com/gif-cat.webp', 'очередь должна вызывать prepare и подставлять URL мема из Klipy');
  assert.equal(searchPlay?.item?.visual?.kind, 'image');

  // 4. Чужая ссылка блокируется защитой безопасности
  const simBad = await (await api(port, 'POST', `/api/rewards/${loc.id}/simulate`, { user: 'Troll', input: 'https://evil.site/bad' })).json() as { result: string };
  assert.equal(simBad.result, 'failed');

  // 5. Необязательная ручная проверка в доке (meme_review: true) переводит погашение в held
  await api(port, 'POST', `/api/rewards/${loc.id}`, { meme_review: true });
  const simHeld = await (await api(port, 'POST', `/api/rewards/${loc.id}/simulate`, { user: 'Dave', input: '1' })).json() as { result: string };
  assert.equal(simHeld.result, 'held');

  // 6. /api/state отдаёт catalogIndex = 1 у нашего файла
  const st = await (await api(port, 'GET', '/api/state')).json() as { media: Array<{ id: string; catalogIndex: number }> };
  assert.equal(st.media.find((x) => x.id === m.id)?.catalogIndex, 1);

  // 8. POST /api/rewards/create-meme не перехватывается /api/rewards/:id (не даёт 404 «Награда не найдена»)
  const mrRes = await api(port, 'POST', '/api/rewards/create-meme', { cost: 500 });
  assert.notEqual(mrRes.status, 404, 'маршрут /api/rewards/create-meme должен идти раньше /api/rewards/:id');
  const mrBody = await mrRes.json() as { error?: string };
  assert.doesNotMatch(mrBody.error ?? '', /Награда не найдена/);
  await waitFor(() => true, 100);
});
