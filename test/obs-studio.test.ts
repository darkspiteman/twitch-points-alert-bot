import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { App } from '../src/app.ts';
import { makePaths, validateSettingsPatch } from '../src/config.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import { standardTwitch, quietLogger, tmpDir, waitFor } from './helpers.ts';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

const TINY_JPEG_B64 = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

async function startFakeObsWs() {
  let currentScene = 'Игра';
  let streaming = true;
  let recording = false;
  let replayActive = true;
  let virtualCamActive = false;
  const items: Record<string, Array<{ sceneItemId: number; sourceName: string; sceneItemEnabled: boolean; isGroup?: boolean; sourceType?: string }>> = {
    'Игра': [
      { sceneItemId: 1, sourceName: 'Захват игры', sceneItemEnabled: true },
      { sceneItemId: 2, sourceName: 'Вебка', sceneItemEnabled: false },
      { sceneItemId: 4, sourceName: 'Микрофон', sceneItemEnabled: true },
      { sceneItemId: 5, sourceName: 'Звук игры', sceneItemEnabled: true },
      { sceneItemId: 6, sourceName: 'Скрытый звук', sceneItemEnabled: false },
      { sceneItemId: 7, sourceName: 'Группа звука', sceneItemEnabled: true, isGroup: true },
    ],
    'Болталка': [
      { sceneItemId: 3, sourceName: 'Вебка', sceneItemEnabled: true },
    ],
  };
  const groupItems: Record<string, Array<{ sceneItemId: number; sourceName: string; sceneItemEnabled: boolean }>> = {
    'Группа звука': [{ sceneItemId: 11, sourceName: 'Музыка в группе', sceneItemEnabled: true }],
  };
  const inputs: Record<string, { kind: string; audio: boolean; muted: boolean; volume: number }> = {
    'Микрофон': { kind: 'wasapi_input_capture', audio: true, muted: true, volume: 0.8 },
    'Звук игры': { kind: 'wasapi_process_output_capture', audio: true, muted: false, volume: 0.5 },
    'Скрытый звук': { kind: 'wasapi_output_capture', audio: true, muted: false, volume: 0.7 },
    'Музыка в группе': { kind: 'ffmpeg_source', audio: true, muted: false, volume: 0.6 },
    'Глобальный мик': { kind: 'wasapi_input_capture', audio: true, muted: true, volume: 1 },
    'Фон': { kind: 'image_source', audio: false, muted: false, volume: 1 },
  };
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((r) => wss.once('listening', r));
  const port = (wss.address() as AddressInfo).port;
  cleanup.push(() => new Promise<void>((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }));

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.4.0', rpcVersion: 1 } }));
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as { op: number; d?: { requestType?: string; requestId?: string; requestData?: Record<string, unknown> } };
      if (m.op === 1) {
        ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
        ws.send(JSON.stringify({
          op: 5,
          d: {
            eventType: 'InputVolumeMeters',
            eventData: {
              inputs: [
                { inputName: 'Микрофон', inputLevelsMul: [[0.4, 0.6, 0.65]] },
                { inputName: 'Рабочий стол', inputLevelsMul: [[0.2, 0.35, 0.42]] },
              ],
            },
          },
        }));
        return;
      }
      if (m.op !== 6 || !m.d) return;
      const type = String(m.d.requestType ?? '');
      const id = String(m.d.requestId ?? '');
      const d = m.d.requestData ?? {};
      const ok = (responseData: Record<string, unknown> = {}) => {
        ws.send(JSON.stringify({ op: 7, d: { requestType: type, requestId: id, requestStatus: { result: true, code: 100 }, responseData } }));
      };
      const fail = (code: number, comment: string) => {
        ws.send(JSON.stringify({ op: 7, d: { requestType: type, requestId: id, requestStatus: { result: false, code, comment } } }));
      };
      switch (type) {
        case 'GetVideoSettings': return ok({ outputWidth: 1920, outputHeight: 1080, baseWidth: 1920, baseHeight: 1080, fpsNumerator: 60, fpsDenominator: 1 });
        case 'GetStats': return ok({ cpuUsage: 3.1, memoryUsage: 420, activeFps: 60, renderSkippedFrames: 0, renderTotalFrames: 1000 });
        case 'GetStreamStatus': return ok({ outputActive: streaming, outputReconnecting: false, outputDuration: 60000, outputBytes: 1024000, outputSkippedFrames: 0, outputTotalFrames: 1000, outputCongestion: 0 });
        case 'GetRecordStatus': return ok({ outputActive: recording, outputPaused: false, outputDuration: recording ? 5000 : 0 });
        case 'GetReplayBufferStatus': return ok({ outputActive: replayActive });
        case 'GetSceneList': return ok({ currentProgramSceneName: currentScene, scenes: Object.keys(items).map((sceneName) => ({ sceneName })) });
        case 'GetCurrentProgramScene': return ok({ currentProgramSceneName: currentScene, sceneName: currentScene });
        case 'GetSceneItemList': return ok({ sceneItems: items[String(d.sceneName)] ?? [] });
        case 'GetGroupSceneItemList': return ok({ sceneItems: groupItems[String(d.sceneName)] ?? [] });
        case 'SetCurrentProgramScene': currentScene = String(d.sceneName); return ok();
        case 'SetSceneItemEnabled': {
          const it = (items[String(d.sceneName)] ?? []).find((x) => x.sceneItemId === Number(d.sceneItemId));
          if (!it) return fail(600, 'not found');
          it.sceneItemEnabled = Boolean(d.sceneItemEnabled);
          return ok();
        }
        case 'GetInputList': return ok({ inputs: Object.entries(inputs).map(([inputName, v]) => ({ inputName, inputKind: v.kind, unversionedInputKind: v.kind })) });
        case 'GetInputVolume': {
          const inp = inputs[String(d.inputName)];
          if (!inp || !inp.audio) return fail(604, 'does not support audio');
          return ok({ inputVolumeMul: inp.volume });
        }
        case 'GetInputMute': {
          const inp = inputs[String(d.inputName)];
          if (!inp || !inp.audio) return fail(604, 'does not support audio');
          return ok({ inputMuted: inp.muted });
        }
        case 'SetInputMute': inputs[String(d.inputName)].muted = Boolean(d.inputMuted); return ok();
        case 'SetInputVolume': inputs[String(d.inputName)].volume = Number(d.inputVolumeMul); return ok();
        case 'GetSourceActive': return ok({ videoActive: true });
        case 'GetSourceScreenshot': return ok({ imageData: `data:image/jpeg;base64,${TINY_JPEG_B64}` });
        case 'StartStream': streaming = true; return ok();
        case 'StopStream': streaming = false; return ok();
        case 'StartRecord': recording = true; return ok();
        case 'StopRecord': recording = false; return ok();
        case 'StartReplayBuffer': replayActive = true; return ok();
        case 'StopReplayBuffer': replayActive = false; return ok();
        case 'SaveReplayBuffer': return ok();
        case 'GetVirtualCamStatus': return ok({ outputActive: virtualCamActive });
        case 'StartVirtualCam': virtualCamActive = true; return ok();
        case 'StopVirtualCam': virtualCamActive = false; return ok();
        default: return ok();
      }
    });
  });
  return { port };
}

test('config: настройки дизайна «Неон OLED» и «Студии» валидируются строго', () => {
  assert.deepEqual(validateSettingsPatch({ panelTheme: 'neon', panelMotion: 'vivid', panelWidth: 'compact', studioLocked: false, studioPreviewFps: 5 }), {
    ok: { panelTheme: 'neon', panelMotion: 'vivid', panelWidth: 'compact', studioLocked: false, studioPreviewFps: 5 },
    error: null,
  });
  assert.deepEqual(validateSettingsPatch({ panelMotion: 'minimal', studioPreviewFps: 60 }), { ok: { panelMotion: 'minimal', studioPreviewFps: 60 }, error: null });
  const layout = JSON.stringify([{ id: 'preview', w: 6, r: 3 }, { id: 'chat', w: 4, r: 12 }, { id: 'tools', w: 12, r: 3, hidden: true }]);
  assert.deepEqual(validateSettingsPatch({ studioLayout: layout }), { ok: { studioLayout: layout }, error: null });
  assert.match(validateSettingsPatch({ panelMotion: 'turbo' }).error ?? '', /Неверный режим анимаций/);
  assert.match(validateSettingsPatch({ panelWidth: 'huge' }).error ?? '', /Неверная ширина панели/);
  assert.match(validateSettingsPatch({ studioPreviewFps: 30 }).error ?? '', /Неверная частота предпросмотра/);
  assert.match(validateSettingsPatch({ studioLayout: 'not-json' }).error ?? '', /Неверная раскладка студии/);
});

test('Студия (OBS Studio): состояние, микшер, уровни, JPEG-превью, сцены, источники, управление и CSRF', async () => {
  const obs = await startFakeObsWs();
  const twitch = standardTwitch();
  const app = new App({
    paths: makePaths(tmpDir()), logger: quietLogger(), store: new MemoryStore(), port: 0, fetchFn: twitch.fetch as typeof fetch,
    idBase: 'https://id.test', helixBase: 'https://api.test/helix', eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
  });
  app.db.updateSettings({ streamApp: 'obs', obsWsPort: obs.port, obsWsPassword: '' });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });

  const post = (p: string, body: unknown) =>
    fetch(`http://127.0.0.1:${app.port}${p}`, {
      method: 'POST', headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });

  await fetch(`http://127.0.0.1:${app.port}/api/obs/studio`);
  await waitFor(() => app.stats.obs.state === 'ok', 4000);

  const st = await (await fetch(`http://127.0.0.1:${app.port}/api/obs/studio`)).json() as {
    ok: boolean; streamApp: string; previewSupported: boolean; virtualCamMode: string;
    currentScene: string; scenes: string[]; sources: Array<{ id: number; name: string; enabled: boolean }>;
    streaming: boolean; recording: boolean; replayAvailable: boolean; replayActive: boolean; virtualCamActive: boolean;
    mixer: Array<{ name: string; muted: boolean }>; micMuted: boolean;
  };
  assert.equal(st.ok, true);
  assert.equal(st.streamApp, 'obs');
  assert.equal(st.previewSupported, true);
  assert.equal(st.virtualCamMode, 'auto');
  assert.equal(st.currentScene, 'Игра');
  assert.deepEqual(st.scenes, ['Игра', 'Болталка']);
  assert.equal(st.sources.length, 6);
  assert.equal(st.micMuted, true);
  assert.deepEqual(st.mixer.map((c) => c.name), ['Микрофон', 'Звук игры', 'Музыка в группе']);

  const meters = await (await fetch(`http://127.0.0.1:${app.port}/api/obs/studio/meters`)).json() as { ok: boolean; levels: Record<string, number>; micMuted: boolean };
  assert.equal(meters.ok, true);
  assert.ok(meters.levels['Микрофон'] > 0.5);

  const prevRes = await fetch(`http://127.0.0.1:${app.port}/api/obs/studio/preview`);
  assert.equal(prevRes.status, 200);
  assert.equal(prevRes.headers.get('content-type'), 'image/jpeg');

  // CSRF check
  const csrfFail = await fetch(`http://127.0.0.1:${app.port}/api/obs/studio/scene`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene: 'Болталка' }),
  });
  assert.equal(csrfFail.status, 403);

  assert.equal((await post('/api/obs/studio/mixer', { input: 'Микрофон', muted: false, volume: 0.9 })).status, 200);
  assert.equal((await post('/api/obs/studio/scene', { scene: 'Болталка' })).status, 200);
  assert.equal((await post('/api/obs/studio/source', { scene: 'Болталка', itemId: 3, enabled: false })).status, 200);
  assert.equal((await post('/api/obs/studio/record', { action: 'start' })).status, 200);
  assert.equal((await post('/api/obs/studio/replay', { action: 'save' })).status, 200);
  assert.equal((await post('/api/obs/studio/virtualcam', { action: 'start' })).status, 200);
  assert.equal((await post('/api/obs/studio/stream', { action: 'stop' })).status, 200);

  const st2 = await (await fetch(`http://127.0.0.1:${app.port}/api/obs/studio`)).json() as typeof st;
  assert.equal(st2.currentScene, 'Болталка');
  assert.equal(st2.streaming, false);
  assert.equal(st2.recording, true);
  assert.equal(st2.virtualCamActive, true);
  assert.equal(st2.mixer.length, 0);
  assert.equal(st2.micMuted, false);
});

test('Студия (Streamlabs Desktop): сцены, папки, микшер без mixerHidden, управление, previewSupported=false, virtualCamMode=manual', async () => {
  const twitch = standardTwitch();
  const app = new App({
    paths: makePaths(tmpDir()), logger: quietLogger(), store: new MemoryStore(), port: 0, fetchFn: twitch.fetch as typeof fetch,
    idBase: 'https://id.test', helixBase: 'https://api.test/helix', eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
  });
  app.db.updateSettings({ streamApp: 'streamlabs' });

  let currentScene = 'Игра';
  let streaming = false;
  let recording = false;
  let replayActive = true;
  const muted: Record<string, boolean> = { 'Микрофон': true, 'Звук игры': false };
  const visible: Record<number, boolean> = { 1: true, 2: true, 3: true, 10: true };
  const calls: string[] = [];

  // Подменяем внутренний клиент контроллера Streamlabs Desktop, проверяя полный путь Studio -> StreamAppController.
  const fakeSlobs = {
    get state() { return 'ok'; },
    get message() { return ''; },
    get version() { return '1.16.0'; },
    get video() { return null; },
    get mics() { return []; },
    on() { return this; },
    off() { return this; },
    removeListener() { return this; },
    sample() { return { state: 'ok', streaming, streamTimeSec: 120, bitrateKbps: 6000, droppedPct: 0, width: 1920, height: 1080, fps: 60, muted: [] }; },
    getAudioLevels() { return { 'Микрофон': 0.7 }; },
    async getHiddenMixerSources() { return new Set(['Скрытый канал']); },
    setWanted() {},
    start() {},
    configure() {},
    stop() {},
    async request(requestType: string, data: Record<string, unknown> = {}) {
      calls.push(requestType);
      switch (requestType) {
        case 'GetSceneList':
          return { currentProgramSceneName: currentScene, scenes: [{ sceneName: 'Игра' }, { sceneName: 'Пауза' }] };
        case 'GetSceneItemList':
          if (data.sceneName === 'Пауза') return { sceneItems: [{ sceneItemId: 20, sourceName: 'Заставка', sceneItemEnabled: true }] };
          return {
            sceneItems: [
              { sceneItemId: 1, sourceName: 'Игра', sceneItemEnabled: visible[1] },
              { sceneItemId: 2, sourceName: 'Микрофон', sceneItemEnabled: visible[2] },
              { sceneItemId: 3, sourceName: 'Папка звука', sceneItemEnabled: visible[3], isGroup: true },
            ],
          };
        case 'GetGroupSceneItemList':
          return { sceneItems: [{ sceneItemId: 10, sourceName: 'Звук игры', sceneItemEnabled: visible[10] }] };
        case 'GetInputList':
          return {
            inputs: [
              { inputName: 'Микрофон', inputKind: 'wasapi_input_capture' },
              { inputName: 'Звук игры', inputKind: 'wasapi_output_capture' },
              { inputName: 'Скрытый канал', inputKind: 'wasapi_output_capture' },
            ],
          };
        case 'GetInputVolume': return { inputVolumeMul: 0.75 };
        case 'GetInputMute': return { inputMuted: muted[String(data.inputName)] ?? false };
        case 'SetInputMute': muted[String(data.inputName)] = Boolean(data.inputMuted); return {};
        case 'SetInputVolume': return {};
        case 'SetCurrentProgramScene': currentScene = String(data.sceneName); return {};
        case 'SetSceneItemEnabled': visible[Number(data.sceneItemId)] = Boolean(data.sceneItemEnabled); return {};
        case 'GetStreamStatus': return { outputActive: streaming, outputDuration: 120000 };
        case 'StartStream': streaming = true; return {};
        case 'StopStream': streaming = false; return {};
        case 'GetRecordStatus': return { outputActive: recording, outputDuration: 0 };
        case 'StartRecord': recording = true; return {};
        case 'StopRecord': recording = false; return {};
        case 'GetReplayBufferStatus': return { outputActive: replayActive };
        case 'SaveReplayBuffer': return {};
        case 'StartReplayBuffer': replayActive = true; return {};
        case 'StopReplayBuffer': replayActive = false; return {};
        default: return {};
      }
    },
  };
  (app.stats.obs as unknown as { slClient: unknown }).slClient = fakeSlobs;
  app.stats.obs.setApp('streamlabs');

  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });

  const post = (p: string, body: unknown) =>
    fetch(`http://127.0.0.1:${app.port}${p}`, {
      method: 'POST', headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });

  const st = await (await fetch(`http://127.0.0.1:${app.port}/api/obs/studio`)).json() as {
    ok: boolean; streamApp: string; previewSupported: boolean; virtualCamMode: string;
    currentScene: string; scenes: string[]; mixer: Array<{ name: string; muted: boolean }>; micMuted: boolean;
    streaming: boolean; recording: boolean; replayActive: boolean;
  };
  assert.equal(st.ok, true);
  assert.equal(st.streamApp, 'streamlabs');
  assert.equal(st.previewSupported, false, 'Streamlabs RPC не отдаёт скриншоты');
  assert.equal(st.virtualCamMode, 'manual', 'Virtual Webcam в Streamlabs запускается вручную');
  assert.deepEqual(st.scenes, ['Пауза', 'Игра']);
  assert.deepEqual(st.mixer.map((x) => x.name), ['Микрофон', 'Звук игры'], 'mixerHidden канал скрыт, папка раскрыта');
  assert.equal(st.micMuted, true);

  // Превью в Streamlabs недоступно (409/400/503, не JPEG)
  const prevRes = await fetch(`http://127.0.0.1:${app.port}/api/obs/studio/preview`);
  assert.notEqual(prevRes.status, 200);

  // Управление работает
  assert.equal((await post('/api/obs/studio/mixer', { input: 'Микрофон', muted: false })).status, 200);
  assert.equal((await post('/api/obs/studio/stream', { action: 'start' })).status, 200);
  assert.equal((await post('/api/obs/studio/record', { action: 'start' })).status, 200);
  assert.equal((await post('/api/obs/studio/replay', { action: 'save' })).status, 200);
  assert.equal((await post('/api/obs/studio/scene', { scene: 'Пауза' })).status, 200);
  const csrfFail = await fetch(`http://127.0.0.1:${app.port}/api/obs/studio/scene`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene: 'Игра' }),
  });
  assert.equal(csrfFail.status, 403);

  const st2 = await (await fetch(`http://127.0.0.1:${app.port}/api/obs/studio`)).json() as typeof st;
  assert.equal(st2.currentScene, 'Пауза');
  assert.equal(st2.streaming, true);
  assert.equal(st2.recording, true);
  assert.ok(calls.includes('SaveReplayBuffer'));
});
