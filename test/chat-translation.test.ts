import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app.ts';
import { IncomingTranslations, detectLanguage } from '../src/chat-translation.ts';
import type { ChatMessage, ChatPlatform } from '../src/chat.ts';
import { makePaths } from '../src/config.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { quietLogger, tmpDir } from './helpers.ts';

function message(platform: ChatPlatform, text: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id: platform + text, platform, text, parts: [{ t: text }], user: 'Viewer', userId: 'viewer',
    kind: 'msg', color: '', badges: [], ts: Date.now(), ...extra };
}

test('incoming opt-in annotates dock/phone for all platforms, posts Twitch with @nick and YouTube to source chat; drafts never send', async t => {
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
  app.chat.add(message('twitch', 'Hello from bot', { user: 'Nightbot', userId: 'nb1' }));
  await settle();
  assert.equal(calls.length, 0);
  for (const platform of ['twitch', 'youtube', 'kick', 'vk'] as const) {
    const m = message(platform, 'Hello chat');
    app.chat.add(m);
    await settle();
    assert.equal(m.translation, '[RU перевод] Привет!');
  }
  // Second Twitch viewer saying "Hi" gets distinct @nick so Twitch never drops it as a duplicate.
  const m2 = message('twitch', 'Hi everyone', { id: 'tw-2', user: 'Alex', userId: 'u2' });
  app.chat.add(m2);
  await settle();
  assert.equal(m2.translation, '[RU перевод] Привет!');
  assert.deepEqual(sent.mock.calls.map(c => c.arguments), [
    ['[RU · @Viewer] Привет!', { twitch: true, youtube: false }],
    ['[RU перевод] Привет!', { twitch: false, youtube: true }],
    ['[RU · @Alex] Привет!', { twitch: true, youtube: false }],
  ]);
  app.db.updateSettings({ language: 'en' });
  app.chat.add(message('vk', 'Вчера вечером смотрели замечательную трансляцию'));
  await settle();
  assert.equal(app.chat.list().at(-1)?.translation, '[EN translation] Hello!');
  assert.deepEqual(await app.translateChatDraft('Привет'), { text: 'Hello!' });
  assert.deepEqual(calls.at(-1), ['Привет', 'ru', 'en']);
  assert.deepEqual(await app.translateChatDraft('Hello there'), { text: 'Привет!' });
  assert.deepEqual(await app.translateChatDraft('Включаю Elden Ring'), { text: 'Hello!' });
  await assert.rejects(app.translateChatDraft('😀'));
  assert.equal(sent.mock.callCount(), 3);

  // Slur / banned-word guard: translation containing prohibited language is hidden in dock and never sent to chat.
  app.db.updateSettings({ language: 'ru', ttsBannedWords: 'секретка' });
  const badApp = new App({
    paths: makePaths(tmpDir()), store: new MemoryStore(), port: 0, logger: quietLogger(),
    chatTranslate: async () => 'ты пидор',
  });
  t.after(() => badApp.stop());
  const badSent = t.mock.method(badApp, 'sendChat', async () => ({ results: [] }));
  badApp.db.updateSettings({ chatAutoTranslate: true, language: 'ru' });
  const badMsg = message('twitch', 'Hello everyone', { id: 'bad-1', user: 'Troll', userId: 'u-troll' });
  badApp.chat.add(badMsg);
  await settle();
  assert.equal(badMsg.translation, '[Перевод скрыт фильтром]');
  assert.equal(badSent.mock.callCount(), 0);
});

test('detects colloquial EN/RU chat phrases, contractions and rejects competing languages', () => {
  for (const en of [
    "I'm here", "it's cool", "don't go", "Let's go!", "No way bro", "Wait what happened?",
    "Don't die lol", "Wait a second", "Try going left", "Look behind you",
    "Why did it crash again", "Nice gameplay bro", "I love Pokémon", "Hello.How are you?",
  ]) {
    assert.equal(detectLanguage(en, false), 'en', `expected en for: ${en}`);
  }
  for (const ru of [
    'Привет!', 'Как дела?', 'Давай еще раз', 'Поиграй в GTA', 'Включаю Elden Ring', 'Го дальше', 'Привет.Как дела',
  ]) {
    assert.equal(detectLanguage(ru, false), 'ru', `expected ru for: ${ru}`);
  }
  for (const skip of [
    'GG', 'lol', 'hola mundo', 'bonjour tout le monde', 'los animales caminan por el bosque',
    'Hallo wie geht es dir', 'Olá tudo bem obrigado', 'Привіт як справи', '你好', '123', 'Привет hello',
  ]) {
    assert.equal(detectLanguage(skip, false), undefined, `expected undefined for: ${skip}`);
  }
});

test('skips history, self, events, commands, links, emotes, same or unknown language and translation echoes; allows dots without spaces', async () => {
  let calls = 0;
  const handler = new IncomingTranslations({ target: () => 'en', exists: () => true,
    translate: async () => { calls++; return 'Hello'; }, deliver: async () => {}, onError: error => { throw error; } });
  for (const extra of [{ history: true }, { badges: ['broadcaster'] }, { kind: 'event' as const }, { parts: [{ t: 'Привет', e: 'emote' }] }]) {
    await handler.receive(message('twitch', 'Привет', extra));
  }
  for (const text of [
    'hello', 'Привет https://example.test', 'Привет youtube.com/watch?v=1', 'Привет t.me/chan',
    '!Привет', '[RU перевод] Привет', '[RU · @Alex] Привет',
    'hola mundo', 'bonjour tout le monde', 'los animales caminan por el bosque', '你好', '123',
  ]) {
    await handler.receive(message('vk', text));
  }
  assert.equal(calls, 0);
  await handler.receive(message('vk', 'Привет'));
  await handler.receive(message('vk', 'Привет.Как дела'));
  assert.equal(calls, 2);
});

test('queues consecutive burst messages without dropping, respects limits, refunds errors, and drops invalidated work', async () => {
  let present = true;
  const delivered: string[] = [];
  const pending: Array<{ text: string; resolve: (s: string) => void }> = [];
  const handler = new IncomingTranslations({
    target: () => 'ru', exists: () => present, maxPerMinute: 12, maxQueue: 10,
    translate: (text) => new Promise(resolve => pending.push({ text, resolve })),
    deliver: async (_m, body) => { delivered.push(body); },
    onError: error => { throw error; },
  });
  const burst = [1, 2, 3, 4, 5].map(i => handler.receive(message('kick', `Hello number ${i}`, { id: 'b' + i })));
  assert.equal(pending.length, 2);
  while (pending.length) {
    const job = pending.shift()!;
    job.resolve('П:' + job.text);
    await new Promise(r => setImmediate(r));
  }
  await Promise.all(burst);
  assert.equal(delivered.length, 5);

  delivered.length = 0;
  const a = handler.receive(message('kick', 'Hello A', { id: 'a' }));
  const b = handler.receive(message('kick', 'Hello B', { id: 'b' }));
  const c = handler.receive(message('kick', 'Hello C', { id: 'c' }));
  assert.equal(pending.length, 2);
  present = false; pending.shift()!.resolve('Привет A'); await a;
  present = true; handler.invalidate(); pending.shift()!.resolve('Привет B'); await Promise.all([b, c]);
  assert.equal(delivered.length, 0);
  assert.equal(pending.length, 0);
});
