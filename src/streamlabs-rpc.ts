import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import type { ScopedLogger } from './logger.ts';
import { MIC_KINDS, type ObsMic, type ObsSample, type ObsState, type ObsVideo } from './obs-ws.ts';

/**
 * Клиент локального API Streamlabs Desktop (Remote Control — JSON-RPC 2.0).
 *
 * Поддерживает два транспорта без внешних зависимостей:
 *  1. Локальный именованный канал Windows `\\.\pipe\slobs` (по умолчанию, без токена и настройки);
 *  2. WebSocket `ws://127.0.0.1:<port>/api/websocket` (порт по умолчанию 59650, с API-токеном из
 *     Streamlabs Desktop → Settings → Remote Control → Show Details).
 *
 * Реализует тот же интерфейс событий (`state`, `sample`, `video`, `stream`, `mics`) и метод `request(...)`
 * в формате OBS WebSocket 5, что и `ObsClient` — благодаря этому статистика, микрофоны, «Действия» и
 * «Моменты» (буфер повтора) работают со Streamlabs Desktop наравне с OBS Studio.
 */

export const DEFAULT_SLOBS_PORT = 59650;
export const DEFAULT_SLOBS_PIPE = '\\\\.\\pipe\\slobs';
const VIDEO_FILE_RE = /\.(mkv|mp4|mov|flv|ts|m4v|webm)$/i;

export interface StreamlabsConfig {
  /** 0 — авто (сначала локальный pipe `\\.\pipe\slobs`); >0 — WebSocket на указанном порту (обычно 59650). */
  port: number;
  /** API-токен удалённого управления Streamlabs (нужен для WebSocket; для локального pipe можно оставить пустым). */
  token: string;
  /** Переопределение пути именованного канала (для тестов). */
  pipePath?: string;
  /** Переопределение папки повторов (для тестов). */
  replayDir?: string;
}

export interface StreamlabsClientOptions {
  log: ScopedLogger;
  getConfig: () => StreamlabsConfig;
  pollMs?: number;
  host?: string;
}

interface PendingRpc {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

interface SceneItemRef {
  sceneId: string;
  sceneName: string;
  sceneItemId: string;
  sourceId: string;
  sourceName: string;
  resourceId: string;
  width: number;
  height: number;
}

interface SlobsSceneItem {
  resourceId?: string;
  id?: string;
  parentId?: string;
  sceneItemId?: string;
  sceneId?: string;
  sourceId?: string;
  name?: string;
  visible?: boolean;
  sceneNodeType?: string;
  width?: number;
  height?: number;
  transform?: {
    position?: { x?: number; y?: number };
    scale?: { x?: number; y?: number };
    rotation?: number;
  };
}

interface SlobsScene {
  resourceId?: string;
  id?: string;
  name?: string;
  nodes?: SlobsSceneItem[];
}

interface SlobsSource {
  resourceId?: string;
  sourceId?: string;
  id?: string;
  name?: string;
  type?: string;
  muted?: boolean;
  width?: number;
  height?: number;
}

interface SlobsAudioSource {
  resourceId?: string;
  sourceId?: string;
  name?: string;
  type?: string;
  muted?: boolean;
  mixerHidden?: boolean;
  fader?: { db?: number; deflection?: number; mul?: number };
}

/** Разобрать строку вида «1920x1080» в пару чисел. */
function parseSize(v: unknown): [number, number] {
  const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(String(v ?? '').trim());
  return m ? [Number(m[1]) || 0, Number(m[2]) || 0] : [0, 0];
}

/** Найти значение параметра в ответе SettingsService.getSettingsFormData(category). */
function findFormValue(form: unknown, names: string[]): unknown {
  if (!Array.isArray(form)) return undefined;
  const want = new Set(names.map((n) => n.toLowerCase()));
  for (const sub of form) {
    const params = (sub && typeof sub === 'object' && Array.isArray((sub as { parameters?: unknown[] }).parameters))
      ? (sub as { parameters: Array<{ name?: unknown; value?: unknown }> }).parameters
      : [sub as { name?: unknown; value?: unknown }];
    for (const p of params) {
      if (p && typeof p === 'object' && typeof p.name === 'string' && want.has(p.name.toLowerCase()) && p.value !== undefined && p.value !== '') {
        return p.value;
      }
    }
  }
  return undefined;
}

/** Найти самый свежий видеофайл в папке записей/повторов после указанного времени. */
function findNewestVideo(dir: string, afterMs: number, ignore: Set<string>): string {
  if (!dir || !fs.existsSync(dir)) return '';
  let best = '';
  let bestMtime = afterMs;
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !VIDEO_FILE_RE.test(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const st = fs.statSync(full);
      if (st.size <= 0) continue;
      const isNew = !ignore.has(full);
      if ((isNew && st.mtimeMs >= afterMs - 5000) || st.mtimeMs > bestMtime) {
        if (st.mtimeMs >= bestMtime || (isNew && !best)) {
          best = full;
          bestMtime = st.mtimeMs;
        }
      }
    }
  } catch { /* папка недоступна */ }
  return best;
}

export class StreamlabsClient extends EventEmitter {
  private opts: StreamlabsClientOptions;
  private ws: WebSocket | null = null;
  private pipe: net.Socket | null = null;
  private pipeBuf = '';
  private sockjs = false;
  private running = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private pending = new Map<number, PendingRpc>();
  private seq = 0;
  private polls = 0;
  private _state: ObsState = 'off';
  private _message = '';
  private lastStreaming: boolean | null = null;
  private _mics: ObsMic[] = [];
  private replayDir = '';
  private lastReplayPath = '';
  private replaySnapAt = 0;
  private replaySnapFiles = new Set<string>();
  private itemHandles = new Map<number, SceneItemRef>();
  private itemKeys = new Map<string, number>();
  private nextHandle = 1;
  video: ObsVideo | null = null;
  version = 'Streamlabs';

  constructor(opts: StreamlabsClientOptions) {
    super();
    this.opts = opts;
  }

  get state(): ObsState { return this._state; }
  get message(): string { return this._message; }
  get mics(): ObsMic[] { return this._state === 'ok' ? this._mics.map((m) => ({ ...m })) : []; }

  /** Streamlabs Remote Control не шлёт непрерывные VU-метры по RPC, поэтому возвращаем пустой словарь. */
  getAudioLevels(): Record<string, number> { return {}; }

  /** Источники, скрытые в аудиомикшере Streamlabs Desktop (mixerHidden === true). */
  async getHiddenMixerSources(): Promise<Set<string>> {
    const hidden = new Set<string>();
    if (this._state !== 'ok') return hidden;
    try {
      const list = await this.getAudioSources();
      for (const a of list) {
        if (a?.name && a.mixerHidden === true) hidden.add(String(a.name));
      }
    } catch { /* best-effort only */ }
    return hidden;
  }

  private setState(s: ObsState, message = ''): void {
    if (s === this._state && message === this._message) return;
    this._state = s;
    this._message = message;
    this.emit('state', s, message);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.cleanup();
    this.setState('off');
  }

  restart(): void {
    if (!this.running) return;
    this.cleanup();
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.connect();
  }

  private cleanup(): void {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('closed')); }
    this.pending.clear();
    this._mics = [];
    this.lastStreaming = null;
    this.pipeBuf = '';
    this.sockjs = false;
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.removeAllListeners(); ws.on('error', () => {}); try { ws.terminate(); } catch { /* */ } }
    const pipe = this.pipe;
    this.pipe = null;
    if (pipe) { pipe.removeAllListeners(); pipe.on('error', () => {}); try { pipe.destroy(); } catch { /* */ } }
  }

  private retry(ms: number): void {
    this.cleanup();
    if (!this.running || this.retryTimer) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, ms);
    this.retryTimer.unref();
  }

  private connect(): void {
    if (!this.running) return;
    const cfg = this.opts.getConfig();
    if (cfg.replayDir) this.replayDir = cfg.replayDir;
    const useWs = Boolean(cfg.token) || cfg.port > 0;
    if (this._state !== 'ok') {
      this.setState(this._state === 'auth_failed' ? 'auth_failed' : 'connecting', this._state === 'auth_failed' ? this._message : '');
    }
    if (useWs) this.connectWs(cfg);
    else this.connectPipe(cfg);
  }

  private connectPipe(cfg: StreamlabsConfig): void {
    const pipePath = cfg.pipePath || DEFAULT_SLOBS_PIPE;
    let sock: net.Socket;
    try {
      sock = net.connect(pipePath);
    } catch (e) {
      this.setState('error', (e as Error).message);
      this.retry(5000);
      return;
    }
    this.pipe = sock;
    let ready = false;
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      if (this.pipe !== sock) return;
      ready = true;
      this.onReady('pipe');
    });
    sock.on('data', (chunk: string) => {
      if (this.pipe !== sock) return;
      this.pipeBuf += chunk;
      let nl = this.pipeBuf.indexOf('\n');
      while (nl >= 0) {
        const line = this.pipeBuf.slice(0, nl).trim();
        this.pipeBuf = this.pipeBuf.slice(nl + 1);
        if (line) this.onJsonLine(line);
        nl = this.pipeBuf.indexOf('\n');
      }
    });
    sock.on('close', () => {
      if (this.pipe !== sock) return;
      if (ready) this.opts.log.info('Соединение со Streamlabs Desktop закрыто');
      this.setState('connecting', ready ? 'Связь со Streamlabs потеряна' : 'Streamlabs Desktop не запущен или удалённое управление недоступно');
      this.retry(ready ? 2000 : 5000);
    });
    sock.on('error', () => { /* после ошибки придёт close */ });
  }

  private connectWs(cfg: StreamlabsConfig): void {
    const port = cfg.port > 0 ? cfg.port : DEFAULT_SLOBS_PORT;
    const url = `ws://${this.opts.host ?? '127.0.0.1'}:${port}/api/websocket`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, { handshakeTimeout: 4000, maxPayload: 4 * 1024 * 1024 });
    } catch (e) {
      this.setState('error', (e as Error).message);
      this.retry(5000);
      return;
    }
    this.ws = ws;
    let ready = false;
    const authenticate = () => {
      if (!cfg.token) {
        ready = true;
        this.onReady(`ws:${port}`);
        return;
      }
      this.rpc('TcpServerService', 'auth', [cfg.token], 5000).then(() => {
        if (this.ws !== ws) return;
        ready = true;
        this.onReady(`ws:${port}`);
      }, (e: Error) => {
        if (this.ws !== ws) return;
        this.opts.log.warn(`Streamlabs Remote Control: неверный токен (${e.message})`);
        this.setState('auth_failed', 'Streamlabs не принял токен удалённого управления');
        this.retry(15_000);
      });
    };

    ws.on('open', () => {
      if (this.ws !== ws) return;
      // SockJS raw /api/websocket принимает JSON сразу; если сервер шлёт кадр SockJS 'o', он безопасно игнорируется.
      authenticate();
    });
    ws.on('message', (data) => {
      if (this.ws !== ws) return;
      const raw = data.toString().trim();
      if (!raw || raw === 'o' || raw === 'h') { if (raw === 'o') this.sockjs = true; return; }
      if (raw.startsWith('a[')) {
        this.sockjs = true;
        try {
          const arr = JSON.parse(raw.slice(1)) as unknown[];
          for (const item of arr) this.onJsonLine(typeof item === 'string' ? item : JSON.stringify(item));
        } catch { /* */ }
        return;
      }
      if (raw.startsWith('c[')) return;
      this.onJsonLine(raw);
    });
    ws.on('close', (code) => {
      if (this.ws !== ws) return;
      if (this._state === 'auth_failed') return;
      if (ready) this.opts.log.info(`Соединение со Streamlabs Desktop закрыто (код ${code})`);
      this.setState('connecting', ready ? 'Связь со Streamlabs потеряна' : 'Streamlabs Desktop не запущен или удалённое управление недоступно');
      this.retry(ready ? 2000 : 5000);
    });
    ws.on('error', () => { /* после ошибки придёт close */ });
  }

  private onReady(via: string): void {
    this.opts.log.info(`Подключено к Streamlabs Desktop (${via})`);
    this.version = 'Streamlabs';
    this.setState('ok');
    this.polls = 0;
    void this.poll();
    this.pollTimer = setInterval(() => void this.poll(), this.opts.pollMs ?? 2000);
    this.pollTimer.unref();
  }

  private onJsonLine(line: string): void {
    let msg: { id?: number; result?: unknown; error?: { message?: string; code?: number } };
    try { msg = JSON.parse(line); } catch { return; }
    if (typeof msg.id !== 'number') return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error.message || `код ${msg.error.code ?? '?'}`));
    else p.resolve(msg.result);
  }

  private sendRaw(payload: string): void {
    if (this.pipe && !this.pipe.destroyed) {
      this.pipe.write(payload + '\n');
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(this.sockjs ? JSON.stringify([payload]) : payload);
      return;
    }
    throw new Error('Нет связи со Streamlabs');
  }

  rpc(resource: string, method: string, args?: unknown[], timeoutMs = 5000): Promise<unknown> {
    if ((!this.pipe || this.pipe.destroyed) && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      return Promise.reject(new Error('Нет связи со Streamlabs'));
    }
    const id = ++this.seq;
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params: { resource, ...(args !== undefined ? { args } : {}) },
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Streamlabs не ответил')); }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.sendRaw(body);
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  // ---------------- Опрос статистики, видео и микрофонов ----------------

  private async pollVideoAndOutput(): Promise<void> {
    try {
      const form = await this.rpc('SettingsService', 'getSettingsFormData', ['Video']);
      const [baseWidth, baseHeight] = parseSize(findFormValue(form, ['Base']));
      const [outputWidth, outputHeight] = parseSize(findFormValue(form, ['Output']));
      const fpsVal = findFormValue(form, ['FPSCommon', 'FPSInt', 'FPSNum']);
      const fps = Math.round((Number(String(fpsVal ?? '').replace(',', '.')) || 0) * 100) / 100;
      if (outputWidth || baseWidth || fps) {
        this.video = {
          width: outputWidth || baseWidth,
          height: outputHeight || baseHeight,
          baseWidth: baseWidth || outputWidth,
          baseHeight: baseHeight || outputHeight,
          fps,
        };
        this.emit('video', this.video);
      }
    } catch { /* настройки видео недоступны */ }

    if (!this.opts.getConfig().replayDir) {
      try {
        const outForm = await this.rpc('SettingsService', 'getSettingsFormData', ['Output']);
        const dir = findFormValue(outForm, ['FilePath', 'RecFilePath', 'SimpleFilePath']);
        if (typeof dir === 'string' && dir.trim()) this.replayDir = dir.trim();
      } catch { /* */ }
    }
  }

  private async pollMics(): Promise<void> {
    const raw = (await this.rpc('AudioService', 'getSources')) as SlobsAudioSource[] | null;
    if (!Array.isArray(raw)) return;
    const sources = (await this.rpc('SourcesService', 'getSources').catch(() => [])) as SlobsSource[];
    const typeById = new Map<string, string>();
    for (const s of Array.isArray(sources) ? sources : []) {
      const sid = String(s.sourceId ?? s.id ?? '');
      if (sid && s.type) typeById.set(sid, String(s.type));
    }
    const next: ObsMic[] = [];
    for (const a of raw) {
      const kind = String(a.type ?? typeById.get(String(a.sourceId ?? '')) ?? '');
      if (!MIC_KINDS.has(kind)) continue;
      if (!a.name) continue;
      const mul = Number(a.fader?.mul ?? a.fader?.deflection ?? 1);
      next.push({
        name: String(a.name),
        muted: Boolean(a.muted),
        volume: Math.round(Math.max(0, Number.isFinite(mul) ? mul : 1) * 1000) / 1000,
        active: !a.mixerHidden,
        silentMs: null,
      });
    }
    const sig = (list: ObsMic[]) => JSON.stringify(list);
    if (sig(next) !== sig(this._mics)) {
      this._mics = next;
      this.emit('mics', this.mics);
    }
  }

  private async poll(): Promise<void> {
    if (this._state !== 'ok') return;
    try {
      if (this.polls++ % 15 === 0 || !this.video) {
        await this.pollVideoAndOutput();
      }
      await this.pollMics().catch((e) => this.opts.log.debug(`Streamlabs: микрофоны: ${(e as Error).message}`));
      const [stRaw, perfRaw] = await Promise.all([
        this.rpc('StreamingService', 'getModel'),
        this.rpc('PerformanceService', 'getModel'),
      ]);
      const st = (stRaw && typeof stRaw === 'object' ? stRaw : {}) as Record<string, unknown>;
      const perf = (perfRaw && typeof perfRaw === 'object' ? perfRaw : {}) as Record<string, unknown>;
      const status = String(st.streamingStatus ?? 'offline').toLowerCase();
      const streaming = status === 'live' || status === 'reconnecting';
      const reconnecting = status === 'reconnecting';
      if (this.lastStreaming !== null && this.lastStreaming !== streaming) {
        this.emit('stream', streaming);
      }
      this.lastStreaming = streaming;

      const now = Date.now();
      const startedAt = typeof st.streamingStatusTime === 'string' ? Date.parse(st.streamingStatusTime) : NaN;
      const durationMs = streaming && Number.isFinite(startedAt) ? Math.max(0, now - startedAt) : 0;
      const bandwidth = Number(perf.bandwidth) || 0;
      const dropped = Math.max(0, Math.round(Number(perf.numberDroppedFrames) || 0));
      const droppedPct = Math.max(0, Number(perf.percentageDroppedFrames) || 0);
      const totalFrames = dropped > 0 && droppedPct > 0
        ? Math.max(dropped, Math.round((dropped * 100) / droppedPct))
        : (streaming ? Math.max(1, Math.round((durationMs / 1000) * (Number(perf.frameRate) || this.video?.fps || 30))) : 0);

      const sample: ObsSample = {
        at: now,
        streaming,
        reconnecting,
        durationMs,
        outputBytes: 0,
        bitrateKbps: streaming ? Math.max(0, Math.round(bandwidth)) : 0,
        droppedPct: streaming ? droppedPct : 0,
        outputSkippedFrames: dropped,
        outputTotalFrames: totalFrames,
        congestion: 0,
        cpu: Number(perf.CPU ?? perf.cpu) || 0,
        memoryMb: 0,
        activeFps: Number(perf.frameRate) || 0,
        renderSkippedFrames: 0,
        renderTotalFrames: 0,
      };
      this.emit('sample', sample);
    } catch (e) {
      if (this._state === 'ok') this.opts.log.debug(`Streamlabs: запрос статистики не удался: ${(e as Error).message}`);
    }
  }

  // ---------------- Перевод запросов OBS WebSocket 5 → Streamlabs JSON-RPC ----------------

  private async getScenes(): Promise<SlobsScene[]> {
    const raw = await this.rpc('ScenesService', 'getScenes');
    return Array.isArray(raw) ? (raw as SlobsScene[]) : [];
  }

  private async getSources(): Promise<SlobsSource[]> {
    const raw = await this.rpc('SourcesService', 'getSources');
    return Array.isArray(raw) ? (raw as SlobsSource[]) : [];
  }

  private async getAudioSources(): Promise<SlobsAudioSource[]> {
    const raw = await this.rpc('AudioService', 'getSources');
    return Array.isArray(raw) ? (raw as SlobsAudioSource[]) : [];
  }

  private registerHandle(ref: SceneItemRef): number {
    const key = `${ref.sceneId}\u0000${ref.sceneItemId}`;
    const existing = this.itemKeys.get(key);
    if (existing !== undefined) {
      this.itemHandles.set(existing, ref);
      return existing;
    }
    const id = this.nextHandle++;
    this.itemKeys.set(key, id);
    this.itemHandles.set(id, ref);
    return id;
  }

  private async findSceneItem(sceneName: string, sourceName: string): Promise<{ item: SlobsSceneItem; ref: SceneItemRef; handle: number }> {
    const scenes = await this.getScenes();
    const scene = scenes.find((s) => s.name === sceneName);
    if (!scene) throw new Error(`сцена «${sceneName}» не найдена`);
    const nodes = Array.isArray(scene.nodes) ? scene.nodes : [];
    const item = nodes.find((n) => n.name === sourceName);
    if (!item) throw new Error(`источник «${sourceName}» не найден в сцене «${sceneName}»`);
    const sceneId = String(scene.id ?? '');
    const sceneItemId = String(item.sceneItemId ?? '');
    const sourceId = String(item.sourceId ?? '');
    const resourceId = String(item.resourceId || `SceneItem["${sceneId}","${sceneItemId}","${sourceId}"]`);
    const ref: SceneItemRef = {
      sceneId, sceneName, sceneItemId, sourceId, sourceName, resourceId,
      width: Number(item.width) || 0, height: Number(item.height) || 0,
    };
    return { item, ref, handle: this.registerHandle(ref) };
  }

  private async resolveItemByHandle(sceneName: string, handle: number): Promise<{ item: SlobsSceneItem; ref: SceneItemRef }> {
    const ref = this.itemHandles.get(handle);
    if (!ref) throw new Error(`элемент сцены #${handle} не найден`);
    const scenes = await this.getScenes();
    const scene = scenes.find((s) => s.id === ref.sceneId || s.name === sceneName);
    const item = scene?.nodes?.find((n) => n.sceneItemId === ref.sceneItemId || n.name === ref.sourceName);
    if (!item) throw new Error(`источник «${ref.sourceName}» не найден`);
    return { item, ref };
  }

  private async findSource(name: string): Promise<SlobsSource> {
    const sources = await this.getSources();
    const src = sources.find((s) => s.name === name);
    if (!src) throw new Error(`источник «${name}» не найден`);
    return src;
  }

  private async findAudio(name: string): Promise<SlobsAudioSource> {
    const sources = await this.getAudioSources();
    const src = sources.find((s) => s.name === name);
    if (!src) throw new Error(`источник звука «${name}» не найден`);
    return src;
  }

  private resolveReplayFolder(): string {
    return this.opts.getConfig().replayDir || this.replayDir || path.join(os.homedir(), 'Videos');
  }

  async request(requestType: string, requestData: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this._state !== 'ok') throw new Error('Нет связи со Streamlabs');

    switch (requestType) {
      case 'GetSceneList': {
        const [scenes, active] = await Promise.all([
          this.getScenes(),
          this.rpc('ScenesService', 'activeScene').catch(() => null) as Promise<{ name?: string } | null>,
        ]);
        const currentProgramSceneName = String(active?.name ?? scenes[0]?.name ?? '');
        // obsInventory() переворачивает список (как в OBS: снизу вверх), поэтому отдаём в обратном порядке.
        return {
          currentProgramSceneName,
          scenes: scenes.map((s) => ({ sceneName: String(s.name ?? '') })).filter((s) => s.sceneName).reverse(),
        };
      }

      case 'GetSceneItemList': {
        const sceneName = String(requestData.sceneName ?? '');
        const [scenes, sources] = await Promise.all([this.getScenes(), this.getSources()]);
        const typeById = new Map(sources.map((s) => [String(s.sourceId ?? s.id ?? ''), String(s.type ?? '')]));
        const scene = scenes.find((s) => s.name === sceneName);
        const sceneId = String(scene?.id ?? '');
        const nodes = Array.isArray(scene?.nodes) ? scene!.nodes! : [];
        const items = nodes
          .filter((n) => n.name && !n.parentId)
          .map((n) => {
            const sourceName = String(n.name ?? '');
            const sceneItemId = String(n.sceneItemId ?? n.id ?? '');
            const sourceId = String(n.sourceId ?? '');
            const isGroup = n.sceneNodeType === 'folder';
            const resourceId = String(n.resourceId || `SceneItem["${sceneId}","${sceneItemId}","${sourceId}"]`);
            const handle = this.registerHandle({
              sceneId, sceneName, sceneItemId, sourceId, sourceName, resourceId,
              width: Number(n.width) || 0, height: Number(n.height) || 0,
            });
            return {
              sceneItemId: handle,
              sourceName,
              sceneItemEnabled: Boolean(n.visible),
              isGroup,
              inputKind: typeById.get(sourceId) ?? '',
              sourceType: '',
            };
          })
          .reverse();
        return { sceneItems: items };
      }

      case 'GetGroupSceneItemList': {
        const groupName = String(requestData.sceneName ?? '');
        const [scenes, sources] = await Promise.all([this.getScenes(), this.getSources()]);
        const typeById = new Map(sources.map((s) => [String(s.sourceId ?? s.id ?? ''), String(s.type ?? '')]));
        const items: Array<Record<string, unknown>> = [];
        for (const scene of scenes) {
          const nodes = Array.isArray(scene.nodes) ? scene.nodes : [];
          const folder = nodes.find((n) => n.sceneNodeType === 'folder' && n.name === groupName);
          if (!folder) continue;
          const folderId = String(folder.id ?? folder.sceneItemId ?? '');
          const sceneId = String(scene.id ?? '');
          const sceneName = String(scene.name ?? '');
          for (const n of nodes) {
            if (!n.name || !folderId || String(n.parentId ?? '') !== folderId) continue;
            const sourceName = String(n.name);
            const sceneItemId = String(n.sceneItemId ?? n.id ?? '');
            const sourceId = String(n.sourceId ?? '');
            const resourceId = String(n.resourceId || `SceneItem["${sceneId}","${sceneItemId}","${sourceId}"]`);
            const handle = this.registerHandle({
              sceneId, sceneName, sceneItemId, sourceId, sourceName, resourceId,
              width: Number(n.width) || 0, height: Number(n.height) || 0,
            });
            items.push({
              sceneItemId: handle,
              sourceName,
              sceneItemEnabled: Boolean(n.visible),
              isGroup: n.sceneNodeType === 'folder',
              inputKind: typeById.get(sourceId) ?? '',
              sourceType: '',
            });
          }
          break;
        }
        return { sceneItems: items };
      }

      case 'GetStreamStatus': {
        const st = (await this.rpc('StreamingService', 'getModel')) as Record<string, unknown> | null;
        const status = String(st?.streamingStatus ?? 'offline').toLowerCase();
        const startedAt = typeof st?.streamingStatusTime === 'string' ? Date.parse(st.streamingStatusTime) : NaN;
        const outputActive = status === 'live' || status === 'reconnecting';
        return {
          outputActive,
          outputReconnecting: status === 'reconnecting',
          outputDuration: outputActive && Number.isFinite(startedAt) ? Math.max(0, Date.now() - startedAt) : 0,
        };
      }

      case 'StartStream': {
        const st = (await this.rpc('StreamingService', 'getModel')) as Record<string, unknown> | null;
        const status = String(st?.streamingStatus ?? 'offline').toLowerCase();
        if (status !== 'live' && status !== 'reconnecting') await this.rpc('StreamingService', 'toggleStreaming');
        return {};
      }

      case 'StopStream': {
        const st = (await this.rpc('StreamingService', 'getModel')) as Record<string, unknown> | null;
        const status = String(st?.streamingStatus ?? 'offline').toLowerCase();
        if (status === 'live' || status === 'reconnecting') await this.rpc('StreamingService', 'toggleStreaming');
        return {};
      }

      case 'GetRecordStatus': {
        const st = (await this.rpc('StreamingService', 'getModel')) as Record<string, unknown> | null;
        const status = String(st?.recordingStatus ?? 'offline').toLowerCase();
        const startedAt = typeof st?.recordingStatusTime === 'string' ? Date.parse(st.recordingStatusTime) : NaN;
        const outputActive = status === 'recording';
        return {
          outputActive,
          outputPaused: false,
          outputDuration: outputActive && Number.isFinite(startedAt) ? Math.max(0, Date.now() - startedAt) : 0,
        };
      }

      case 'StartRecord': {
        const st = (await this.rpc('StreamingService', 'getModel')) as Record<string, unknown> | null;
        const status = String(st?.recordingStatus ?? 'offline').toLowerCase();
        if (status !== 'recording') await this.rpc('StreamingService', 'toggleRecording');
        return {};
      }

      case 'StopRecord': {
        const st = (await this.rpc('StreamingService', 'getModel')) as Record<string, unknown> | null;
        const status = String(st?.recordingStatus ?? 'offline').toLowerCase();
        if (status === 'recording') await this.rpc('StreamingService', 'toggleRecording');
        return {};
      }

      case 'GetVirtualCamStatus':
        return { outputActive: false };

      case 'GetInputList': {
        const sources = await this.getSources();
        return {
          inputs: sources
            .filter((s) => s.name)
            .map((s) => ({
              inputName: String(s.name),
              inputKind: String(s.type ?? ''),
              unversionedInputKind: String(s.type ?? ''),
            })),
        };
      }

      case 'GetSourceFilterList': {
        const sourceName = String(requestData.sourceName ?? '');
        const sources = await this.getSources();
        const src = sources.find((s) => s.name === sourceName);
        const sid = String(src?.sourceId ?? src?.id ?? '');
        if (!sid) return { filters: [] };
        const raw = await this.rpc('SourceFiltersService', 'getFilters', [sid]).catch(() => []);
        const list = Array.isArray(raw) ? (raw as Array<{ name?: string; visible?: boolean }>) : [];
        return { filters: list.map((f) => ({ filterName: String(f.name ?? ''), filterEnabled: Boolean(f.visible) })).filter((f) => f.filterName) };
      }

      case 'GetCurrentProgramScene': {
        const active = (await this.rpc('ScenesService', 'activeScene')) as { name?: string } | null;
        const name = String(active?.name ?? '');
        return { currentProgramSceneName: name, sceneName: name };
      }

      case 'SetCurrentProgramScene': {
        const sceneName = String(requestData.sceneName ?? '');
        const scenes = await this.getScenes();
        const scene = scenes.find((s) => s.name === sceneName);
        if (!scene?.id) throw new Error(`сцена «${sceneName}» не найдена`);
        await this.rpc('ScenesService', 'makeSceneActive', [scene.id]);
        return {};
      }

      case 'GetSceneItemId': {
        const { handle } = await this.findSceneItem(String(requestData.sceneName ?? ''), String(requestData.sourceName ?? ''));
        return { sceneItemId: handle };
      }

      case 'GetSceneItemEnabled': {
        const { item } = await this.resolveItemByHandle(String(requestData.sceneName ?? ''), Number(requestData.sceneItemId));
        return { sceneItemEnabled: Boolean(item.visible) };
      }

      case 'SetSceneItemEnabled': {
        const { ref } = await this.resolveItemByHandle(String(requestData.sceneName ?? ''), Number(requestData.sceneItemId));
        await this.rpc(ref.resourceId, 'setVisibility', [Boolean(requestData.sceneItemEnabled)]);
        return {};
      }

      case 'GetSceneItemTransform': {
        const { item, ref } = await this.resolveItemByHandle(String(requestData.sceneName ?? ''), Number(requestData.sceneItemId));
        const t = item.transform ?? {};
        let sw = Number(item.width) || ref.width || 0;
        let sh = Number(item.height) || ref.height || 0;
        if (!sw || !sh) {
          const src = (await this.getSources()).find((s) => (s.sourceId ?? s.id) === ref.sourceId);
          sw = sw || Number(src?.width) || 0;
          sh = sh || Number(src?.height) || 0;
        }
        return {
          sceneItemTransform: {
            positionX: Number(t.position?.x) || 0,
            positionY: Number(t.position?.y) || 0,
            rotation: Number(t.rotation) || 0,
            scaleX: Number(t.scale?.x ?? 1),
            scaleY: Number(t.scale?.y ?? 1),
            sourceWidth: sw,
            sourceHeight: sh,
            alignment: 5,
            boundsType: 'OBS_BOUNDS_NONE',
          },
        };
      }

      case 'SetSceneItemTransform': {
        const { ref } = await this.resolveItemByHandle(String(requestData.sceneName ?? ''), Number(requestData.sceneItemId));
        const xf = (requestData.sceneItemTransform ?? {}) as Record<string, unknown>;
        const patch: Record<string, unknown> = {};
        if (xf.positionX !== undefined || xf.positionY !== undefined) {
          patch.position = { x: Number(xf.positionX) || 0, y: Number(xf.positionY) || 0 };
        }
        if (xf.scaleX !== undefined || xf.scaleY !== undefined) {
          patch.scale = { x: Number(xf.scaleX ?? 1), y: Number(xf.scaleY ?? 1) };
        }
        if (xf.rotation !== undefined) patch.rotation = Number(xf.rotation) || 0;
        await this.rpc(ref.resourceId, 'setTransform', [patch]);
        return {};
      }

      case 'GetSourceFilter': {
        const src = await this.findSource(String(requestData.sourceName ?? ''));
        const sid = String(src.sourceId ?? src.id ?? '');
        const filterName = String(requestData.filterName ?? '');
        const raw = (await this.rpc('SourceFiltersService', 'getFilters', [sid])) as Array<{ name?: string; visible?: boolean }>;
        const f = Array.isArray(raw) ? raw.find((x) => x.name === filterName) : null;
        if (!f) throw new Error(`фильтр «${filterName}» не найден`);
        return { filterEnabled: Boolean(f.visible) };
      }

      case 'SetSourceFilterEnabled': {
        const src = await this.findSource(String(requestData.sourceName ?? ''));
        const sid = String(src.sourceId ?? src.id ?? '');
        await this.rpc('SourceFiltersService', 'setVisibility', [sid, String(requestData.filterName ?? ''), Boolean(requestData.filterEnabled)]);
        return {};
      }

      case 'GetInputMute': {
        const a = await this.findAudio(String(requestData.inputName ?? ''));
        return { inputMuted: Boolean(a.muted) };
      }

      case 'SetInputMute': {
        const a = await this.findAudio(String(requestData.inputName ?? ''));
        const resId = String(a.resourceId || `AudioSource["${a.sourceId}"]`);
        await this.rpc(resId, 'setMuted', [Boolean(requestData.inputMuted)]);
        return {};
      }

      case 'GetInputVolume': {
        const a = await this.findAudio(String(requestData.inputName ?? ''));
        const mul = Number(a.fader?.mul ?? a.fader?.deflection ?? 1);
        return { inputVolumeMul: Number.isFinite(mul) ? mul : 1 };
      }

      case 'SetInputVolume': {
        const a = await this.findAudio(String(requestData.inputName ?? ''));
        const resId = String(a.resourceId || `AudioSource["${a.sourceId}"]`);
        const mul = Math.max(0, Number(requestData.inputVolumeMul ?? 1));
        try {
          await this.rpc(resId, 'setMul', [mul]);
        } catch {
          const deflection = Math.pow(Math.min(1, mul), 1 / 3);
          await this.rpc(resId, 'setDeflection', [Math.round(deflection * 10000) / 10000]);
        }
        return {};
      }

      case 'GetInputSettings': {
        const src = await this.findSource(String(requestData.inputName ?? ''));
        const resId = String(src.resourceId || `Source["${src.sourceId ?? src.id}"]`);
        try {
          const s = (await this.rpc(resId, 'getSettings')) as Record<string, unknown> | null;
          return { inputSettings: s && typeof s === 'object' ? s : {} };
        } catch {
          const form = await this.rpc(resId, 'getPropertiesFormData').catch(() => []);
          const text = findFormValue(form, ['text']);
          return { inputSettings: { text: text !== undefined ? String(text) : '' } };
        }
      }

      case 'SetInputSettings': {
        const src = await this.findSource(String(requestData.inputName ?? ''));
        const resId = String(src.resourceId || `Source["${src.sourceId ?? src.id}"]`);
        const settings = (requestData.inputSettings ?? {}) as Record<string, unknown>;
        await this.rpc(resId, 'updateSettings', [settings]);
        return {};
      }

      case 'TriggerMediaInputAction': {
        const src = await this.findSource(String(requestData.inputName ?? ''));
        const resId = String(src.resourceId || `Source["${src.sourceId ?? src.id}"]`);
        await this.rpc(resId, 'refresh');
        return {};
      }

      case 'GetReplayBufferStatus': {
        const st = (await this.rpc('StreamingService', 'getModel')) as Record<string, unknown> | null;
        const status = String(st?.replayBufferStatus ?? 'offline').toLowerCase();
        return { outputActive: status === 'running' || status === 'saving' };
      }

      case 'StartReplayBuffer': {
        await this.rpc('StreamingService', 'startReplayBuffer');
        return {};
      }

      case 'StopReplayBuffer': {
        await this.rpc('StreamingService', 'stopReplayBuffer');
        return {};
      }

      case 'SaveReplayBuffer': {
        const st = (await this.rpc('StreamingService', 'getModel')) as Record<string, unknown> | null;
        const status = String(st?.replayBufferStatus ?? 'offline').toLowerCase();
        if (status !== 'running' && status !== 'saving') {
          throw new Error('replay buffer is not active');
        }
        const dir = this.resolveReplayFolder();
        this.replaySnapAt = Date.now();
        this.replaySnapFiles = new Set<string>();
        try {
          if (dir && fs.existsSync(dir)) {
            for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
              if (ent.isFile() && VIDEO_FILE_RE.test(ent.name)) this.replaySnapFiles.add(path.join(dir, ent.name));
            }
          }
        } catch { /* */ }
        await this.rpc('StreamingService', 'saveReplay');
        return {};
      }

      case 'GetLastReplayBufferReplay': {
        if (this.replaySnapAt > 0) {
          const found = findNewestVideo(this.resolveReplayFolder(), this.replaySnapAt, this.replaySnapFiles);
          if (found) this.lastReplayPath = found;
        }
        return { savedReplayPath: this.lastReplayPath };
      }

      default:
        throw new Error(`Неподдерживаемый запрос Streamlabs: ${requestType}`);
    }
  }
}
