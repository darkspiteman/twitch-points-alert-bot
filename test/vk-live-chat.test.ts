import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { VkLiveChat } from '../src/vk-live-chat.ts';
import type { ChatMessage } from '../src/chat.ts';

function row(id: number) {
  return { id, createdAt: 123, author: { id: 8, displayName: 'Viewer' },
    data: [{ type: 'text', content: JSON.stringify(['hello', 'unstyled', []]) }] };
}

test('VK skips initial history and resumes once in order after interrupted polling', async t => {
  const messages: ChatMessage[] = [];
  let page = [row(3)];
  let fail = false;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'https://api.live.vkvideo.ru/v1/blog/demo/public_video_stream/chat');
    return fail ? new Response(null, { status: 503 }) : Response.json({ data: page });
  });
  const chat = new VkLiveChat({ channel: () => 'Demo', enabled: () => true,
    onMessage: m => messages.push(m), onState() {} });
  t.after(() => chat.stop());
  chat.start();
  await tick();
  assert.equal(chat.state.status, 'connected');
  assert.equal(messages.length, 0);
  fail = true;
  t.mock.timers.tick(3000);
  await tick();
  assert.equal(chat.state.status, 'error');
  fail = false;
  page = [Object.assign(row(6), { isPrivate: true }), row(5), row(4), row(4), row(3)];
  t.mock.timers.tick(6000);
  await tick();
  assert.equal(chat.state.status, 'connected');
  assert.deepEqual(messages.map(m => m.id), ['vk:demo:4', 'vk:demo:5']);
  assert.equal(messages[0].text, 'hello');
  assert.equal(messages[0].ts, 123000);
});

test('VK ignores obsolete responses and rejects arbitrary endpoints', async t => {
  let channel = 'demo';
  let finish!: (response: Response) => void;
  const fetch = t.mock.method(globalThis, 'fetch', () => new Promise<Response>(resolve => { finish = resolve; }));
  const chat = new VkLiveChat({ channel: () => channel, enabled: () => true,
    onMessage: () => assert.fail(), onState() {} });
  t.after(() => chat.stop());
  chat.start();
  channel = 'https://example.org';
  chat.kick();
  finish(Response.json({ data: [row(2)] }));
  await tick();
  assert.equal(chat.state.status, 'error');
  assert.equal(fetch.mock.callCount(), 1);
  chat.stop();
  assert.equal(chat.state.status, 'off');
});

test('VK keeps smile names in plain text and renders only safe smile images', async t => {
  const name = 'DemoSmile';
  const mediumUrl = 'https://images.live.vkvideo.ru/smile/demo/icon/size/medium';
  const smile = { type: 'smile', name, mediumUrl };
  const page = [
    { ...row(1), data: [smile] },
    { ...row(2), data: [...row(2).data, smile, ...row(2).data] },
    { ...row(3), data: [{ ...smile, mediumUrl: 'https://example.org/icon.png' }] }
  ];
  const messages: ChatMessage[] = [];
  let history = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: history ? [] : page }));
  const chat = new VkLiveChat({ channel: () => 'demo', enabled: () => true,
    onMessage: message => messages.push(message), onState() {} });
  t.after(() => chat.stop());
  chat.start();
  await tick();
  history = false;
  t.mock.timers.tick(3000);
  await tick();

  const image = { t: name, e: mediumUrl };
  assert.deepEqual(messages.map(({ text, parts }) => ({ text, parts })), [
    { text: name, parts: [image] },
    { text: 'hello' + name + 'hello', parts: [{ t: 'hello' }, image, { t: 'hello' }] },
    { text: name, parts: [{ t: name }] }
  ]);
});
