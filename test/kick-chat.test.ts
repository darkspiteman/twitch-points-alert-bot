import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KickChat, kickMessage } from '../src/kick-chat.ts';

test('Kick maps public messages and rejects incomplete deliveries', () => {
  const payload = { id: 'm', content: 'hello', sender: { username: 'viewer', id: 12,
    identity: { color: '#123abc', badges: [{type: 'vip'}, null] } }, created_at: '2026-01-01T00:00:00Z' };
  assert.deepEqual(kickMessage(payload), { id: 'm', platform: 'kick', userId: '12', user: 'viewer',
    color: '#123abc', badges: ['vip'], text: 'hello', parts: [{ t: 'hello' }], kind: 'msg', ts: Date.parse(payload.created_at) });
  assert.equal(kickMessage({ ...payload, sender: null }), undefined);
});

test('Kick preserves text around repeated emotes and leaves malformed tokens readable', () => {
  const token = '[emote:1730752:emojiAngel]';
  const malformed = '[emote:../bad:name] [emote:123:] [emote:1:unfinished';
  const content = '🙂 ' + token + token + ' ' + malformed;
  const message = kickMessage({ id: 'm', content, sender: { username: 'viewer', id: 12 } });
  const angel = { t: 'emojiAngel', e: 'https://files.kick.com/emotes/1730752/fullsize' };
  assert.deepEqual(message?.parts, [{ t: '🙂 ' }, angel, angel, { t: ' ' + malformed }]);
  assert.equal(message?.text, '🙂 emojiAngelemojiAngel ' + malformed);
});

test('Kick cancels stale lookups and pending retries on settings changes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  let resolve!: (r: Response) => void;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    if (calls.length === 1) return new Promise<Response>(r => { resolve = r; });
    return new Response(null, { status: 503 });
  });
  let channel = 'one';
  const chat = new KickChat({ channel: () => channel, enabled: () => true, onMessage: () => assert.fail(), onState() {} });
  chat.start();
  chat.kick();
  assert.equal(calls.length, 1);
  channel = 'two';
  chat.kick();
  await new Promise<void>(r => setImmediate(r));
  assert.deepEqual(chat.state, { status: 'error', detail: 'Kick HTTP 503' });
  resolve(new Response(null, { status: 404 }));
  await new Promise<void>(r => setImmediate(r));
  assert.equal(chat.state.detail, 'Kick HTTP 503');
  t.mock.timers.tick(2000);
  assert.equal(calls.length, 3);
  chat.stop();
  await new Promise<void>(r => setImmediate(r));
  t.mock.timers.tick(120000);
  assert.equal(calls.length, 3);
  assert.deepEqual(chat.state, { status: 'off' });
});

test('Kick waits for acknowledgement, filters the channel and deduplicates across reconnect', async t => {
  const { EventEmitter } = await import('node:events');
  const ws = new EventEmitter();
  const sent: string[] = [];
  const socket = Object.assign(ws, { send: (s: string) => sent.push(s), terminate() {} });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async (url: string) => Response.json(url.includes('/channels/') ?
    { chatroom: { id: 12 } } : { data: { connections: [{ provider: 'pusher', credentials: { cluster: 'us2', app_key: 'abcdefgh' } }] } }));
  const messages: string[] = [];
  const chat = new KickChat({ channel: () => 'example', enabled: () => true,
    onMessage: m => messages.push(m.id), onState() {} }, () => socket as unknown as import('ws').default);
  t.after(() => chat.stop());
  const frame = (event: string, data: unknown, channel = 'chatrooms.12.v2') =>
    ws.emit('message', JSON.stringify({ event, data: JSON.stringify(data), channel }));
  const payload = { id: 'm', content: 'hello', sender: { username: 'viewer', id: 12 } };
  const msg = 'App\\Events\\ChatMessageEvent';
  chat.start();
  await new Promise<void>(r => setImmediate(r));
  frame('pusher:connection_established', {});
  assert.equal(JSON.parse(sent[0]).data.channel, 'chatrooms.12.v2');
  frame(msg, payload);
  frame('pusher_internal:subscription_succeeded', {});
  frame(msg, payload, 'chatrooms.1.v2');
  assert.deepEqual(messages, []);
  frame(msg, payload);
  ws.emit('close');
  t.mock.timers.tick(2000);
  await new Promise<void>(r => setImmediate(r));
  frame('pusher_internal:subscription_succeeded', {});
  frame(msg, payload);
  frame(msg, { ...payload, id: 'next' });
  assert.deepEqual(messages, ['m', 'next']);
});
