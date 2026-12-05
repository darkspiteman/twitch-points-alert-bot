import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { App } from '../src/app.ts';
import { createServer } from '../src/server/http.ts';
import { makePaths, validateSettingsPatch } from '../src/config.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { launchDenied, streamlabsExeCandidates } from '../src/stream-app.ts';
import { obsInventory } from '../src/actions.ts';
import { quietLogger } from './helpers.ts';

/**
 * 2.6.0: Полная поддержка Streamlabs Desktop — Remote Control JSON-RPC 2.0 (именованный канал и WebSocket),
 * статистика (битрейт, кадры, микрофоны), «Действия» (сцены, источники, трансформация, фильтры, звук, текст, повтор),
 * «Моменты» (буфер повтора и поиск нового файла), а также Streamlabs Desktop.exe.
 */

const tmpDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

test.after(async () => {
  for (const fn of cleanups.reverse()) { try { await fn(); } catch { /* */ } }
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function makeTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

class FakeStreamlabs {
  token = '';
  streamingStatus = 'live';
  streamingStatusTime = new Date(Date.now() - 120_000).toISOString();
  replayBufferStatus = 'offline';
  replayDir = '';
  bandwidth = 6200;
  cpu = 21.5;
  frameRate = 60;
  dropped = 3;
  droppedPct = 0.25;
  activeSceneId = 'sc-game';
  refreshed: string[] = [];
  scenes = [
    {
      id: 'sc-game',
      name: 'Игра',
      nodes: [
        { resourceId: 'SceneItem["sc-game","it-cam","src-cam"]', sceneItemId: 'it-cam', sceneId: 'sc-game', sourceId: 'src-cam', name: 'Камера', visible: true, sceneNodeType: 'item', width: 640, height: 360, transform: { position: { x: 100, y: 50 }, scale: { x: 1, y: 1 }, rotation: 0 } },
        { resourceId: 'SceneItem["sc-game","it-meme","src-meme"]', sceneItemId: 'it-meme', sceneId: 'sc-game', sourceId: 'src-meme', name: 'Мем', visible: false, sceneNodeType: 'item', width: 400, height: 300, transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 } },
      ],
    },
    {
      id: 'sc-brb',
      name: 'Перерыв',
      nodes: [],
    },
  ];
  sources = [
    { resourceId: 'Source["src-cam"]', sourceId: 'src-cam', name: 'Камера', type: 'dshow_input', width: 640, height: 360 },
    { resourceId: 'Source["src-meme"]', sourceId: 'src-meme', name: 'Мем', type: 'ffmpeg_source', width: 400, height: 300 },
    { resourceId: 'Source["src-mic"]', sourceId: 'src-mic', name: 'Микрофон', type: 'wasapi_input_capture' },
    { resourceId: 'Source["src-txt"]', sourceId: 'src-txt', name: 'Титр', type: 'text_gdiplus_v2' },
  ];
  audio = [
    { resourceId: 'AudioSource["src-mic"]', sourceId: 'src-mic', name: 'Микрофон', type: 'wasapi_input_capture', muted: false, mixerHidden: false, fader: { mul: 0.9, deflection: 0.96, db: -0.9 } },
  ];
  filters: Record<string, Array<{ name: string; visible: boolean }>> = {
    'src-cam': [{ name: 'ЧБ', visible: false }],
  };
  settings: Record<string, Record<string, unknown>> = {
    'src-txt': { text: 'Привет' },
  };

  handle(req: { id: number; method: string; params?: { resource?: string; args?: unknown[] } }, authed: { ok: boolean }): Record<string, unknown> {
    const res = req.params?.resource ?? '';
    const args = req.params?.args ?? [];
    if (res === 'TcpServerService' && req.method === 'auth') {
      if (this.token && args[0] !== this.token) return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'Invalid token' } };
      authed.ok = true;
      return { jsonrpc: '2.0', id: req.id, result: true };
    }
    if (this.token && !authed.ok) return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'Unauthorized' } };

    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id, result });

    if (res === 'StreamingService') {
      if (req.method === 'getModel') return ok({ streamingStatus: this.streamingStatus, streamingStatusTime: this.streamingStatusTime, replayBufferStatus: this.replayBufferStatus });
      if (req.method === 'startReplayBuffer') { this.replayBufferStatus = 'running'; return ok(true); }
      if (req.method === 'saveReplay') {
        if (this.replayDir) {
          const out = path.join(this.replayDir, `Replay-${Date.now()}.mp4`);
          fs.writeFileSync(out, Buffer.alloc(1024, 1));
        }
        return ok(true);
      }
    }
    if (res === 'PerformanceService' && req.method === 'getModel') {
      return ok({ CPU: this.cpu, numberDroppedFrames: this.dropped, percentageDroppedFrames: this.droppedPct, bandwidth: this.bandwidth, frameRate: this.frameRate });
    }
    if (res === 'SettingsService' && req.method === 'getSettingsFormData') {
      if (args[0] === 'Video') {
        return ok([{ parameters: [{ name: 'Base', value: '1920x1080' }, { name: 'Output', value: '1280x720' }, { name: 'FPSCommon', value: '60' }] }]);
      }
      if (args[0] === 'Output') {
        return ok([{ parameters: [{ name: 'FilePath', value: this.replayDir }] }]);
      }
    }
    if (res === 'ScenesService') {
      if (req.method === 'getScenes') return ok(this.scenes);
      if (req.method === 'activeScene') return ok(this.scenes.find((s) => s.id === this.activeSceneId) ?? this.scenes[0]);
      if (req.method === 'makeSceneActive') { this.activeSceneId = String(args[0]); return ok(true); }
    }
    if (res === 'SourcesService' && req.method === 'getSources') return ok(this.sources);
    if (res === 'AudioService' && req.method === 'getSources') return ok(this.audio);
    if (res === 'SourceFiltersService') {
      const sid = String(args[0] ?? '');
      if (req.method === 'getFilters') return ok(this.filters[sid] ?? []);
      if (req.method === 'setVisibility') {
        const f = (this.filters[sid] ?? []).find((x) => x.name === args[1]);
        if (f) f.visible = Boolean(args[2]);
        return ok(true);
      }
    }
    if (res.startsWith('SceneItem[')) {
      const item = this.scenes.flatMap((s) => s.nodes).find((n) => n.resourceId === res);
      if (!item) return { jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'Not found' } };
      if (req.method === 'setVisibility') { item.visible = Boolean(args[0]); return ok(true); }
      if (req.method === 'setTransform') {
        const p = (args[0] ?? {}) as { position?: { x: number; y: number }; scale?: { x: number; y: number }; rotation?: number };
        if (p.position) item.transform.position = p.position;
        if (p.scale) item.transform.scale = p.scale;
        if (p.rotation !== undefined) item.transform.rotation = p.rotation;
        return ok(true);
      }
    }
    if (res.startsWith('AudioSource[')) {
      const a = this.audio.find((x) => x.resourceId === res);
      if (!a) return { jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'Not found' } };
      if (req.method === 'setMuted') { a.muted = Boolean(args[0]); return ok(true); }
      if (req.method === 'setMul') { a.fader.mul = Number(args[0]); return ok(true); }
    }
    if (res.startsWith('Source[')) {
      const s = this.sources.find((x) => x.resourceId === res);
      if (!s) return { jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'Not found' } };
      if (req.method === 'getSettings') return ok(this.settings[s.sourceId] ?? {});
      if (req.method === 'updateSettings') { this.settings[s.sourceId] = { ...(this.settings[s.sourceId] ?? {}), ...(args[0] as Record<string, unknown>) }; return ok(true); }
      if (req.method === 'refresh') { this.refreshed.push(s.name); return ok(true); }
    }
    return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `Unknown ${res}.${req.method}` } };
  }
}

async function mockSlobsPipe(fake: FakeStreamlabs): Promise<string> {
  const pipePath = `\\\\.\\pipe\\tab-slobs-test-${crypto.randomBytes(6).toString('hex')}`;
  const socks = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    socks.add(sock);
    sock.on('close', () => socks.delete(sock));
    let buf = '';
    const authed = { ok: true };
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      buf += chunk;
      let nl = buf.indexOf('\n');
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const req = JSON.parse(line);
          sock.write(JSON.stringify(fake.handle(req, authed)) + '\n');
        }
        nl = buf.indexOf('\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(pipePath, resolve));
  cleanups.push(() => new Promise((r) => { for (const s of socks) s.destroy(); server.close(() => r()); }));
  return pipePath;
}

async function mockSlobsWs(fake: FakeStreamlabs): Promise<number> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/api/websocket' });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  wss.on('connection', (ws) => {
    const authed = { ok: !fake.token };
    ws.on('message', (data) => {
      const req = JSON.parse(data.toString());
      ws.send(JSON.stringify(fake.handle(req, authed)));
    });
  });
  cleanups.push(() => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }));
  return (wss.address() as { port: number }).port;
}

async function waitFor(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timeout');
}

async function api(port: number, method: string, urlPath: string, body?: unknown) {
  const r = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method,
    headers: { 'x-tab-request': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, j: await r.json() as Record<string, unknown> };
}

test('stream-app: Streamlabs Desktop.exe и Streamlabs OBS.exe оба разрешены для запуска, настройки токена/порта валидируются', () => {
  const env = { SystemDrive: 'C:', ProgramFiles: 'C:\\Program Files', USERPROFILE: 'C:\\Users\\Me' };
  assert.equal(launchDenied('C:\\Program Files\\Streamlabs Desktop\\Streamlabs Desktop.exe', 'streamlabs', env), '');
  assert.equal(launchDenied('C:\\Program Files\\Streamlabs OBS\\Streamlabs OBS.exe', 'streamlabs', env), '');
  assert.match(launchDenied('C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe', 'streamlabs', env), /Streamlabs Desktop\.exe/);
  assert.ok(streamlabsExeCandidates().some((p) => p.endsWith('Streamlabs Desktop.exe')));
  assert.equal(validateSettingsPatch({ streamlabsWsPort: 59650, streamlabsWsToken: 'tok_abc123' }).error, null);
  assert.equal(validateSettingsPatch({ streamlabsWsPort: 0, streamlabsWsToken: '' }).error, null);
  assert.ok(validateSettingsPatch({ streamlabsWsToken: 'bad token with space' }).error);
});

test('Streamlabs Desktop: автоподключение по именованному каналу, статистика, микрофоны, действия с возвратом и буфер повтора', async () => {
  const dir = makeTmp('tab-slobs-app-');
  const replayDir = makeTmp('tab-slobs-replays-');
  const fake = new FakeStreamlabs();
  fake.replayDir = replayDir;
  const pipePath = await mockSlobsPipe(fake);

  const app = new App({
    paths: makePaths(dir),
    logger: quietLogger(),
    store: new MemoryStore(),
    port: 0,
    noAutoUpdateCheck: true,
    obsPollMs: 60,
    streamlabsPipePath: pipePath,
    streamlabsReplayDir: replayDir,
    momentSaveDelayMs: 0,
    momentReplayWaitMs: 3000,
  });
  const server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  app.port = port;
  await app.start();
  cleanups.push(async () => { await app.stop(); server.closeAllConnections?.(); await new Promise<void>((r) => server.close(() => r())); });

  // Переключаем бота на Streamlabs Desktop.
  const setR = await api(port, 'POST', '/api/settings', { streamApp: 'streamlabs' });
  assert.equal(setR.status, 200);
  app.stats.setClients(1);
  await waitFor(() => app.stats.obs.state === 'ok' && app.stats.view().obs.bitrateKbps === 6200);

  // 1. Статистика: битрейт, разрешение, потери кадров, микрофон.
  const stRes = await api(port, 'GET', '/api/stats');
  assert.equal(stRes.status, 200);
  const obsView = (stRes.j.stats as { obs: Record<string, unknown> }).obs;
  assert.equal(obsView.app, 'streamlabs');
  assert.equal(obsView.enabled, true);
  assert.equal(obsView.state, 'ok');
  assert.equal(obsView.streaming, true);
  assert.equal(obsView.bitrateKbps, 6200);
  assert.equal(obsView.width, 1280);
  assert.equal(obsView.height, 720);
  assert.equal(obsView.fps, 60);
  assert.equal(obsView.droppedFrames, 3);
  assert.equal(obsView.droppedPct, 0.25);
  assert.equal((obsView.mics as Array<{ name: string }>)[0]?.name, 'Микрофон');

  // 2. Инвентарь сцен, источников и фильтров Streamlabs.
  const inv = await obsInventory(app.stats.obs);
  assert.deepEqual(inv.scenes.map((s) => s.name), ['Игра', 'Перерыв']);
  assert.deepEqual(inv.scenes[0].items.map((i) => i.source), ['Камера', 'Мем']);
  assert.deepEqual(inv.filters['Камера'], ['ЧБ']);
  assert.ok(inv.inputs.find((i) => i.name === 'Титр')?.text);
  assert.ok(inv.inputs.find((i) => i.name === 'Мем')?.media);

  // 3. Действия: сменить сцену, показать источник, перевернуть, фильтр, звук, громкость, текст, перезапуск медиа — и вернуть всё назад!
  const actCreate = await api(port, 'POST', '/api/actions', {
    name: 'Всё в Streamlabs',
    revert: true,
    steps: [
      { type: 'scene', scene: 'Перерыв' },
      { type: 'show', scene: 'Игра', source: 'Мем' },
      { type: 'transform', scene: 'Игра', source: 'Камера', mode: 'flip' },
      { type: 'filter_on', source: 'Камера', filter: 'ЧБ' },
      { type: 'mute', source: 'Микрофон' },
      { type: 'volume', source: 'Микрофон', percent: 30 },
      { type: 'text', source: 'Титр', text: 'Новое!' },
      { type: 'media_restart', source: 'Мем' },
      { type: 'wait', seconds: 0.12 },
    ],
  });
  assert.equal(actCreate.status, 200);
  const runRes = await api(port, 'POST', `/api/actions/${actCreate.j.id}/run`, { test: true });
  assert.equal(runRes.status, 200);
  await waitFor(() => fake.activeSceneId === 'sc-brb' && fake.filters['src-cam'][0].visible === true);
  assert.equal(fake.scenes[0].nodes[1].visible, true);
  assert.equal(fake.scenes[0].nodes[0].transform.rotation, 180);
  assert.equal(fake.audio[0].muted, true);
  assert.equal(fake.audio[0].fader.mul, 0.3);
  assert.equal(fake.settings['src-txt'].text, 'Новое!');
  assert.deepEqual(fake.refreshed, ['Мем']);

  // После окончания wait всё возвращается как было!
  await waitFor(() => !app.actions.busy);
  assert.equal(fake.activeSceneId, 'sc-game');
  assert.equal(fake.scenes[0].nodes[1].visible, false);
  assert.equal(fake.scenes[0].nodes[0].transform.rotation, 0);
  assert.equal(fake.filters['src-cam'][0].visible, false);
  assert.equal(fake.audio[0].muted, false);
  assert.equal(fake.audio[0].fader.mul, 0.9);
  assert.equal(fake.settings['src-txt'].text, 'Привет');

  // 4. Моменты: автозапуск буфера повтора и сохранение видеофайла из папки Streamlabs.
  await app.moments.ensureReplay();
  assert.equal(fake.replayBufferStatus, 'running');
  const rbStatus = await api(port, 'GET', '/api/moments/replay');
  assert.deepEqual(rbStatus.j, { ok: true, active: true, error: '' });

  const mark = await api(port, 'POST', '/api/moments/mark');
  assert.equal(mark.status, 200);
  await waitFor(() => app.moments.all()[0]?.videoState === 'ok');
  const m = app.moments.all()[0];
  assert.ok(m.video.startsWith(replayDir) && m.video.endsWith('.mp4'));
});

test('Streamlabs Desktop: подключение по WebSocket с токеном и реакция на неверный токен', async () => {
  const dir = makeTmp('tab-slobs-ws-');
  const fake = new FakeStreamlabs();
  fake.token = 'secret_slobs_token_42';
  const wsPort = await mockSlobsWs(fake);

  const app = new App({
    paths: makePaths(dir),
    logger: quietLogger(),
    store: new MemoryStore(),
    port: 0,
    noAutoUpdateCheck: true,
    obsPollMs: 60,
  });
  const server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  app.port = port;
  await app.start();
  cleanups.push(async () => { await app.stop(); server.closeAllConnections?.(); await new Promise<void>((r) => server.close(() => r())); });

  // Неверный токен -> auth_failed
  await api(port, 'POST', '/api/settings', { streamApp: 'streamlabs', streamlabsWsPort: wsPort, streamlabsWsToken: 'wrong_token' });
  app.stats.setClients(1);
  await waitFor(() => app.stats.obs.state === 'auth_failed');

  // Верный токен -> ok
  await api(port, 'POST', '/api/settings', { streamlabsWsToken: 'secret_slobs_token_42' });
  await waitFor(() => app.stats.obs.state === 'ok');
  const stRes = await api(port, 'GET', '/api/stats');
  assert.equal((stRes.j.setup as { streamlabs: { tokenSet: boolean; mode: string } }).streamlabs.tokenSet, true);
  assert.equal((stRes.j.setup as { streamlabs: { mode: string } }).streamlabs.mode, 'ws');
});
