import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app.ts';
import { IncomingTranslations } from '../src/chat-translation.ts';
import type { ChatMessage, ChatPlatform } from '../src/chat.ts';
import { makePaths } from '../src/config.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { quietLogger, tmpDir } from './helpers.ts';

function message(platform: ChatPlatform, text: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id: platform + text, platform, text, parts: [{ t: text }], user: 'Viewer', userId: 'viewer',
    kind: 'msg', color: '', badges: [], ts: Date.now(), ...extra };
}

test('incoming opt-in routes to the source alone, read-only platforms annotate the original; drafts never send', async t => {
  const calls: string[][] = [];
  const app = new App({ paths: makePaths(tmpDir()), store: new MemoryStore(), port: 0, logger: quietLogger(),
    chatTranslate: async (text, from, to) => { calls.push([text, from, to]); return to === 'ru' ? 'Привет!' : 'Hello!'; } });
  t.after(() => app.stop());
  const sent = t.mock.method(app, 'sendChat', async () => ({ results: [] }));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  assert.equal(app.db.getSettings().chatAutoTranslate, false);
  app.chat.add(message('twitch', 'Good morning'));
  await settle();
  assert.equal(calls.length, 0);
  app.db.updateSettings({ chatAutoTranslate: true, language: 'ru', chatKick: true, chatVk: true, chatYoutube: true });
  t.mock.getter(app.auth, 'user', () => ({ id: 'owner', login: 'streamer' }));
  t.mock.getter(app.youtubeAuth, 'channelId', () => 'owner');
  for (const platform of ['twitch', 'youtube'] as const) {
    app.chat.add(message(platform, 'Hello from me', { userId: 'owner' }));
  }
  await settle();
  assert.equal(calls.length, 0);
  for (const platform of ['twitch', 'youtube', 'kick', 'vk'] as const) {
    const m = message(platform, 'Hello chat');
    app.chat.add(m);
    await settle();
    assert.equal(m.translation, platform === 'kick' || platform === 'vk' ? '[RU перевод] Привет!' : undefined);
  }
  assert.deepEqual(sent.mock.calls.map(c => c.arguments), [
    ['[RU перевод] Привет!', { twitch: true, youtube: false }],
    ['[RU перевод] Привет!', { twitch: false, youtube: true }],
  ]);
  app.db.updateSettings({ language: 'en' });
  app.chat.add(message('vk', 'Вчера вечером смотрели замечательную трансляцию'));
  await settle();
  assert.equal(app.chat.list().at(-1)?.translation, '[EN translation] Hello!');
  assert.deepEqual(await app.translateChatDraft('Привет'), { text: 'Hello!' });
  assert.deepEqual(calls.at(-1), ['Привет', 'ru', 'en']);
  assert.deepEqual(await app.translateChatDraft('Hello there'), { text: 'Привет!' });
  await assert.rejects(app.translateChatDraft('😀'));
  assert.equal(sent.mock.callCount(), 2);
});

test('skips history, self, events, commands, links, emotes, same or unknown language and translation echoes', async () => {
  let calls = 0;
  const handler = new IncomingTranslations({ target: () => 'en', exists: () => true,
    translate: async () => { calls++; return 'Hello'; }, deliver: async () => {}, onError: error => { throw error; } });
  for (const extra of [{ history: true }, { badges: ['broadcaster'] }, { kind: 'event' as const }, { parts: [{ t: 'Привет', e: 'emote' }] }]) {
    await handler.receive(message('twitch', 'Привет', extra));
  }
  for (const text of ['hello', 'Привет https://example.test', '!Привет', '[RU перевод] Привет', 'hola mundo', 'bonjour tout le monde', 'los animales caminan por el bosque', '你好', '123']) {
    await handler.receive(message('vk', text));
  }
  assert.equal(calls, 0);
  await handler.receive(message('vk', 'Привет'));
  assert.equal(calls, 1);
});

test('bounds concurrent translations and burst rate; drops results after removal or disabling', async () => {
  let present = true;
  let delivered = 0;
  const pending: Array<(s: string) => void> = [];
  const handler = new IncomingTranslations({ target: () => 'ru', exists: () => present,
    translate: () => new Promise(resolve => pending.push(resolve)), deliver: async () => { delivered++; }, onError: error => { throw error; } });
  const start = () => handler.receive(message('kick', 'Hello'));
  const a = start(), b = start();
  await start();
  assert.equal(pending.length, 2);
  present = false; pending.shift()!('Привет'); await a;
  present = true; handler.invalidate(); pending.shift()!('Привет'); await b;
  assert.equal(delivered, 0);
  for (let i = 0; i < 10; i++) {
    const job = start(); pending.shift()!('Привет'); await job;
  }
  await start();
  assert.equal(delivered, 10);
  assert.equal(pending.length, 0);
});
