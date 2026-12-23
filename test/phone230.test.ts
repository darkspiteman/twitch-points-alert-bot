import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RemoteStore } from '../src/remote-store.ts';
import { RemoteLan, privateAdapters } from '../src/server/remote.ts';
import type { App } from '../src/app.ts';
import type { NetworkInterfaceInfo } from 'node:os';

test('only private IPv4 addresses of physical LAN adapters are eligible', () => {
  const entries = (ips: string[]) => ips.map(address => ({ family: 'IPv4', internal: false, address } as NetworkInterfaceInfo));
  const result = privateAdapters(new Set(['LAN', 'vEthernet']), {
    LAN: entries(['192.168.1.2', '8.8.8.8', '172.32.0.1', '0.0.0.0', '169.254.1.1']),
    vEthernet: entries(['10.0.0.1']), Tunnel: entries(['172.16.0.1']),
  });
  assert.deepEqual(result, [{ ip: '192.168.1.2', name: 'LAN' }]);
});

test('phone commands, pairing, revocation and isolation from desktop management', async t => {
  let saved = '';
  let paused = false;
  let marks = 0;
  let triggered = '';
  const remote = new RemoteStore({ load: () => saved, save: value => { saved = value; } });
  const images = [
    { platform: 'kick', image: { t: 'Wave', e: 'https://files.kick.com/emotes/123/fullsize' } },
    { platform: 'vk', image: { t: ':wave:', e: 'https://images.live.vkvideo.ru/smile/123.png' } },
  ];
  const emoteMessages = images.flatMap(({ platform, image }) => [
    { platform, id: platform + '-mixed', text: 'Hi ' + image.t + '!', parts: [{ t: 'Hi ' }, image, { t: '!' }] },
    { platform, id: platform + '-only', text: image.t, parts: [image] },
  ]);
  const plainMessages = Array.from({ length: 47 }, (_, i) => ({
    id: String(i), platform: 'kick', user: 'Viewer', text: 'Hello', parts: [{ t: 'Hello' }], userId: 'private',
  }));
  const app = { remote, opts: { remotePort: 0 }, lang: 'en', journal() {}, pushRemote() {},
    chat: { list: () => [...plainMessages, ...emoteMessages.map(m => ({ ...m, user: 'Viewer', userId: 'private' }))] },
    translateChatDraft: async (text: string) => { assert.equal(text, 'Привет'); return { text: 'Hello!' }; },
    sendChat: async (text: string, to: { twitch: boolean; youtube: boolean }) => {
      assert.equal(text, 'Reply'); assert.deepEqual(to, { twitch: true, youtube: false });
      return { results: [{ platform: 'twitch', ok: true }] };
    },
    actions: { all: () => [{ id: 'visible', enabled: true, button: true, name: 'A' }, { id: 'hidden', enabled: true, button: false }],
      trigger(id: string) { triggered = id; return { ok: true }; } },
    stats: { touchPhone() {}, isLive: () => true, view: () => ({ viewers: 0, chatters: null, obs: { bitrateKbps: 10400, droppedPct: 0, health: 'good' } }) },
    queue: { setPaused(value: boolean) { paused = value; }, snapshot: () => ({ paused, current: null, items: [{ rewardTitle: 'Reward', userName: 'Viewer' }] }), length: 1 },
    moments: { mark() { marks++; } }, log: console };
  let adapters = [{ ip: '127.0.0.1', name: 'test fixture' }];
  const lan = new RemoteLan(app as unknown as App, async () => adapters);
  t.after(() => lan.close());
  await lan.apply();
  assert.equal(lan.status().running, false);
  remote.setConfig({ wifiOn: true });
  await lan.apply();
  const base = 'http://127.0.0.1:' + lan.status().port;
  const { token } = remote.createDevice('owner');
  assert.ok(!saved.includes(token));
  const get = (path: string, method = 'GET', key = token, extra = {}) => fetch(base + path, { method,
    headers: { authorization: 'Bearer ' + key, 'x-tab-request': '1', ...extra } });
  const page = await get('/r');
  assert.match(await page.text(), /remote.js/);
  const directives = (page.headers.get('content-security-policy') ?? '').split(';').map(d => d.trim().split(/\s+/));
  const sources = (name: string) => directives.find(([key]) => key === name)?.slice(1);
  assert.deepEqual(new Set(sources('img-src')), new Set([
    "'self'", 'https://static-cdn.jtvnw.net',
    'https://cdn.7tv.app/emote/', 'https://cdn.betterttv.net/emote/', 'https://cdn.frankerfacez.com/emote/',
    'https://files.kick.com/emotes/', 'https://images.live.vkvideo.ru/smile/',
  ]));
  assert.deepEqual(sources('default-src'), ["'self'"]);
  assert.deepEqual(sources('frame-ancestors'), ["'none'"]);
  for (const [path, method] of [['/api/remote','GET'], ['/api/settings','GET'], ['/api/remote/link','POST'], ['/api/shutdown','POST'], ['/panel/','GET']]) {
    assert.equal((await get(path, method)).status, method === 'POST' ? 405 : 404);
  }
  assert.equal((await get('/r/api/state','GET','wrong')).status, 401);
  assert.equal((await get('/r/api/chat','GET','wrong')).status, 401);
  assert.equal((await get('/api/chat/translator/install','POST')).status, 405);
  assert.equal((await get('/r/api/chat/translator/install','POST')).status, 404);
  assert.equal((await get('/r/api/chat/translator')).status, 404);
  const { messages } = await (await get('/r/api/chat')).json() as { messages: unknown[] };
  assert.equal(messages.length, 50);
  assert.deepEqual(messages[0], { id: '1', platform: 'kick', name: 'Viewer', text: 'Hello' });
  assert.deepEqual(messages.slice(-4), emoteMessages.map(m => ({ ...m, name: 'Viewer' })));
  const preview = (key: string) => fetch(base + '/r/api/chat/translate', { method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'x-tab-request': '1' }, body: JSON.stringify({ text: 'Привет' }) });
  assert.equal((await preview('wrong')).status, 401);
  assert.deepEqual(await (await preview(token)).json(), { text: 'Hello!' });
  const send = (body: string) => fetch(base + '/r/api/chat/send', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'x-tab-request': '1' }, body });
  assert.equal((await send('{}')).status, 400);
  assert.deepEqual(await (await send(JSON.stringify({ text: 'Reply', twitch: true }))).json(), { results: [{ platform: 'twitch', ok: true }] });
  assert.equal((await get('/r/api/state','GET',token,{ origin: 'https://other.invalid' })).status, 403);
  const state = await (await get('/r/api/state')).json() as { actions: unknown[]; stream: unknown; next: unknown; current: unknown };
  assert.deepEqual(state.stream, { live: true, viewers: 0, chatters: null, bitrateKbps: 10400, droppedPct: 0, health: 'good' });
  assert.deepEqual(state.next, [{ title: 'Reward', user: 'Viewer' }]);
  assert.equal(state.current, null);
  assert.deepEqual(state.actions, [{ id: 'visible', name: 'A' }]);
  assert.equal((await get('/r/api/action/hidden/run','POST')).status, 404);
  assert.equal((await get('/r/api/action/visible/run','POST')).status, 200);
  assert.equal(triggered, 'visible');
  assert.equal((await get('/r/api/queue/pause','POST')).status, 200);
  assert.equal(paused, true);
  assert.equal((await get('/r/api/moment','POST')).status, 200);
  assert.equal(marks, 1);
  const replacement = remote.createDevice('owner');
  assert.equal((await get('/r/api/state')).status, 401);
  remote.revokeDevice(replacement.device.id);
  assert.equal((await send('{"text":"Reply","twitch":true}')).status, 401);
  assert.equal((await get('/r/api/state','GET',replacement.token)).status, 401);
  adapters = [];
  await lan.apply();
  assert.equal(lan.status().running, false);
  assert.ok(lan.status().error);
});
