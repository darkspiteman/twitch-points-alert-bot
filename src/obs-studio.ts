import fs from 'node:fs';
import path from 'node:path';
import type { EventEmitter } from 'node:events';
import { MIC_KINDS, type ObsState } from './obs-ws.ts';
import type { StreamApp } from './stream-app.ts';
import type { ScopedLogger } from './logger.ts';

export interface StudioClientLike extends EventEmitter {
  readonly state: ObsState;
  readonly message: string;
  request(requestType: string, requestData?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  getAudioLevels(): Record<string, number>;
  getHiddenMixerSources?(): Promise<Set<string>>;
}

export interface StudioSource {
  id: number;
  name: string;
  enabled: boolean;
}

export interface StudioMixerChannel {
  name: string;
  kind: string;
  isMic: boolean;
  muted: boolean;
  volume: number;
  db: number;
  level: number;
}

export interface StudioState {
  ok: boolean;
  supported: boolean;
  streamApp: StreamApp;
  previewSupported: boolean;
  virtualCamMode: 'auto' | 'manual';
  state: string;
  message?: string;
  reason?: string;
  currentScene?: string;
  scenes?: string[];
  sources?: StudioSource[];
  streaming?: boolean;
  recording?: boolean;
  recordPaused?: boolean;
  recordDurationMs?: number;
  replayAvailable?: boolean;
  replayActive?: boolean;
  virtualCamActive?: boolean;
  mixer?: StudioMixerChannel[];
  micMuted?: boolean;
}

export interface StudioMeters {
  ok: boolean;
  levels: Record<string, number>;
  muted: Record<string, boolean>;
  micMuted: boolean;
}

interface CachedAudioInput {
  name: string;
  kind: string;
  isMic: boolean;
  muted: boolean;
  volume: number;
}

interface RawSceneItem {
  sceneItemId?: number;
  sourceName?: string;
  sceneItemEnabled?: boolean;
  isGroup?: boolean;
  sourceType?: string;
}

export class ObsStudioController {
  private obs: StudioClientLike;
  private getStreamApp: () => StreamApp;
  private getObsConfigDir: () => string;
  private log: ScopedLogger;
  private audioCache: CachedAudioInput[] = [];
  private audioCacheAt = 0;
  private audioCacheKey = '';
  private hiddenMixerCache: Set<string> = new Set();
  private hiddenMixerCacheAt = 0;
  private previewCache: { buf: Buffer; at: number } | null = null;
  private previewInFlight: Promise<Buffer | null> | null = null;

  constructor(opts: { obs: StudioClientLike; getStreamApp: () => StreamApp; getObsConfigDir?: () => string; log: ScopedLogger }) {
    this.obs = opts.obs;
    this.getStreamApp = opts.getStreamApp;
    this.getObsConfigDir = opts.getObsConfigDir ?? (() => '');
    this.log = opts.log;
    this.obs.on('state', () => {
      this.audioCache = [];
      this.audioCacheAt = 0;
      this.audioCacheKey = '';
      this.hiddenMixerCache = new Set();
      this.hiddenMixerCacheAt = 0;
      this.previewCache = null;
    });
  }

  private ensureReady(): void {
    if (this.obs.state !== 'ok') {
      throw new Error(this.getStreamApp() === 'streamlabs'
        ? 'Нет связи со Streamlabs Desktop'
        : 'Нет связи с OBS WebSocket');
    }
  }

  private mulToDb(mul: number): number {
    if (!Number.isFinite(mul) || mul <= 1e-6) return -60;
    return Math.max(-60, Math.min(6, Math.round(20 * Math.log10(mul) * 10) / 10));
  }

  private async collectEnabledSceneSources(sceneName: string): Promise<{ topLevelSources: StudioSource[]; enabledNames: string[] }> {
    const topLevelSources: StudioSource[] = [];
    const enabledNames: string[] = [];
    const seenNames = new Set<string>();
    const visited = new Set<string>();

    const walk = async (containerName: string, isGroup: boolean, depth: number, isRoot: boolean): Promise<void> => {
      if (!containerName || depth > 6) return;
      const visitKey = `${isGroup ? 'g' : 's'}:${containerName}`;
      if (visited.has(visitKey)) return;
      visited.add(visitKey);
      let rawItems: RawSceneItem[] = [];
      try {
        const res = await this.obs.request(
          isGroup ? 'GetGroupSceneItemList' : 'GetSceneItemList',
          { sceneName: containerName },
        );
        rawItems = (res.sceneItems as RawSceneItem[]) ?? [];
      } catch (e) {
        this.log.debug(`Студия: источники сцены: ${(e as Error).message}`);
        return;
      }
      for (const it of rawItems) {
        const id = Number(it.sceneItemId) || 0;
        const name = String(it.sourceName ?? '');
        const enabled = Boolean(it.sceneItemEnabled);
        if (isRoot && id > 0 && name) {
          topLevelSources.push({ id, name, enabled });
        }
        if (!enabled || !name) continue;
        if (it.isGroup) {
          await walk(name, true, depth + 1, false);
        } else if (it.sourceType === 'OBS_SOURCE_TYPE_SCENE') {
          await walk(name, false, depth + 1, false);
        } else if (!seenNames.has(name)) {
          seenNames.add(name);
          enabledNames.push(name);
        }
      }
    };

    await walk(sceneName, false, 0, true);
    return { topLevelSources, enabledNames };
  }

  private isAllMicsMuted(list: Array<{ isMic: boolean; muted: boolean; volume: number }>): boolean {
    const mics = list.filter((c) => c.isMic);
    return mics.length > 0 && mics.every((c) => c.muted || c.volume <= 0.0005);
  }

  private async readHiddenMixerSources(): Promise<Set<string>> {
    const now = Date.now();
    if (this.hiddenMixerCacheAt > 0 && now - this.hiddenMixerCacheAt < 15000) {
      return this.hiddenMixerCache;
    }
    let hidden = new Set<string>();
    if (this.getStreamApp() === 'streamlabs') {
      if (this.obs.getHiddenMixerSources) {
        hidden = await this.obs.getHiddenMixerSources().catch(() => new Set<string>());
      }
    } else {
      const cfgDir = this.getObsConfigDir();
      if (cfgDir) {
        try {
          const scenesDir = path.join(cfgDir, 'basic', 'scenes');
          if (fs.existsSync(scenesDir)) {
            let activeCol = '';
            try {
              const colRes = await this.obs.request('GetSceneCollectionList');
              activeCol = String(colRes.currentSceneCollectionName ?? '');
            } catch { /* fallback to filename scan */ }
            const files = fs.readdirSync(scenesDir).filter((f) => f.toLowerCase().endsWith('.json'));
            let matchedSources: Array<{ name?: string; private_settings?: { mixer_hidden?: boolean } }> | null = null;
            let fallbackSources: Array<{ name?: string; private_settings?: { mixer_hidden?: boolean } }> | null = null;
            for (const f of files) {
              try {
                const raw = JSON.parse(fs.readFileSync(path.join(scenesDir, f), 'utf8')) as {
                  name?: string;
                  sources?: Array<{ name?: string; private_settings?: { mixer_hidden?: boolean } }>;
                };
                const list = Array.isArray(raw.sources) ? raw.sources : null;
                if (!list) continue;
                if (activeCol && raw.name === activeCol) { matchedSources = list; break; }
                if (activeCol && f.replace(/\.json$/i, '').toLowerCase() === activeCol.toLowerCase().replace(/[^a-z0-9а-яё_-]/gi, '_')) {
                  fallbackSources = list;
                }
              } catch { /* ignore unreadable json */ }
            }
            for (const s of (matchedSources ?? fallbackSources ?? [])) {
              if (s?.name && s.private_settings?.mixer_hidden === true) hidden.add(String(s.name));
            }
          }
        } catch { /* best-effort only */ }
      }
    }
    this.hiddenMixerCache = hidden;
    this.hiddenMixerCacheAt = now;
    return hidden;
  }

  private async refreshAudioInputs(enabledNames: string[], force = false): Promise<CachedAudioInput[]> {
    const now = Date.now();
    const key = enabledNames.join('\0');
    if (!force && this.audioCacheAt > 0 && this.audioCacheKey === key && now - this.audioCacheAt < 5000) {
      return this.audioCache;
    }
    if (!enabledNames.length) {
      this.audioCache = [];
      this.audioCacheKey = key;
      this.audioCacheAt = now;
      return this.audioCache;
    }
    const [listRes, hiddenInMixer] = await Promise.all([
      this.obs.request('GetInputList'),
      this.readHiddenMixerSources(),
    ]);
    const rawInputs = (listRes.inputs as Array<{ inputName?: string; inputKind?: string; unversionedInputKind?: string }>) ?? [];
    const inputMap = new Map<string, string>();
    for (const inp of rawInputs) {
      const name = String(inp.inputName ?? '');
      const kind = String(inp.unversionedInputKind ?? inp.inputKind ?? '');
      if (name) inputMap.set(name, kind);
    }
    const out: CachedAudioInput[] = [];
    for (const name of enabledNames) {
      if (hiddenInMixer.has(name)) continue;
      const kind = inputMap.get(name);
      if (!kind) continue;
      try {
        const [volRes, muteRes] = await Promise.all([
          this.obs.request('GetInputVolume', { inputName: name }),
          this.obs.request('GetInputMute', { inputName: name }),
        ]);
        const volume = Math.max(0, Math.min(2, Number(volRes.inputVolumeMul ?? 1) || 0));
        out.push({
          name,
          kind,
          isMic: MIC_KINDS.has(kind),
          muted: Boolean(muteRes.inputMuted),
          volume: Math.round(volume * 1000) / 1000,
        });
      } catch {
        // Источник без звука (картинка, браузер без звука и т.п.) — пропускаем.
      }
    }
    this.audioCache = out;
    this.audioCacheKey = key;
    this.audioCacheAt = now;
    return out;
  }

  async getState(): Promise<StudioState> {
    const streamApp = this.getStreamApp();
    const isSlobs = streamApp === 'streamlabs';
    const previewSupported = !isSlobs;
    const virtualCamMode: 'auto' | 'manual' = isSlobs ? 'manual' : 'auto';

    if (this.obs.state !== 'ok') {
      return {
        ok: false,
        supported: true,
        streamApp,
        previewSupported,
        virtualCamMode,
        state: this.obs.state,
        message: this.obs.message || (isSlobs ? 'Нет связи со Streamlabs Desktop' : 'Нет связи с OBS WebSocket'),
      };
    }

    const [sceneRes, streamRes, recordRes, replayRes, virtualCamActive] = await Promise.all([
      this.obs.request('GetSceneList'),
      this.obs.request('GetStreamStatus'),
      this.obs.request('GetRecordStatus').catch(() => ({ outputActive: false, outputPaused: false, outputDuration: 0 })),
      this.obs.request('GetReplayBufferStatus').then(
        (r) => ({ available: true, active: Boolean(r.outputActive) }),
        () => ({ available: false, active: false }),
      ),
      this.obs.request('GetVirtualCamStatus').then(
        (r) => Boolean(r.outputActive),
        () => false,
      ),
    ]);

    const currentScene = String(sceneRes.currentProgramSceneName ?? '');
    const scenes = ((sceneRes.scenes as Array<{ sceneName?: string }>) ?? [])
      .map((s) => String(s.sceneName ?? ''))
      .filter(Boolean);
    const orderedScenes = isSlobs ? scenes.reverse() : scenes;

    let sources: StudioSource[] = [];
    let enabledNames: string[] = [];
    if (currentScene) {
      const collected = await this.collectEnabledSceneSources(currentScene);
      sources = collected.topLevelSources;
      enabledNames = collected.enabledNames;
    }

    const audioInputs = await this.refreshAudioInputs(enabledNames).catch(() => this.audioCache);
    const levels = this.obs.getAudioLevels();
    const mixer: StudioMixerChannel[] = audioInputs.map((a) => ({
      name: a.name,
      kind: a.kind,
      isMic: a.isMic,
      muted: a.muted,
      volume: a.volume,
      db: this.mulToDb(a.volume),
      level: levels[a.name] ?? 0,
    }));
    const micMuted = this.isAllMicsMuted(mixer);

    return {
      ok: true,
      supported: true,
      streamApp,
      previewSupported,
      virtualCamMode,
      state: 'ok',
      currentScene,
      scenes: orderedScenes,
      sources,
      streaming: Boolean(streamRes.outputActive),
      recording: Boolean(recordRes.outputActive),
      recordPaused: Boolean(recordRes.outputPaused),
      recordDurationMs: Number(recordRes.outputDuration) || 0,
      replayAvailable: replayRes.available,
      replayActive: replayRes.active,
      virtualCamActive,
      mixer,
      micMuted,
    };
  }

  getMeters(): StudioMeters {
    if (this.obs.state !== 'ok') {
      return { ok: false, levels: {}, muted: {}, micMuted: false };
    }
    const levels = this.obs.getAudioLevels();
    const muted: Record<string, boolean> = {};
    for (const c of this.audioCache) {
      muted[c.name] = c.muted;
    }
    return { ok: true, levels, muted, micMuted: this.isAllMicsMuted(this.audioCache) };
  }

  async getPreviewJpeg(): Promise<Buffer | null> {
    if (this.getStreamApp() !== 'obs' || this.obs.state !== 'ok') return null;
    const now = Date.now();
    if (this.previewCache && now - this.previewCache.at < 180) return this.previewCache.buf;
    if (this.previewInFlight) return this.previewInFlight;

    this.previewInFlight = (async () => {
      try {
        const sceneRes = await this.obs.request('GetCurrentProgramScene', undefined, 2500);
        const sceneName = String(sceneRes.currentProgramSceneName ?? sceneRes.sceneName ?? '');
        if (!sceneName) return null;
        const shot = await this.obs.request('GetSourceScreenshot', {
          sourceName: sceneName,
          imageFormat: 'jpg',
          imageWidth: 640,
          imageHeight: 360,
          imageCompressionQuality: 65,
        }, 3500);
        const raw = String(shot.imageData ?? '');
        if (!raw) return null;
        const idx = raw.indexOf(',');
        const b64 = idx >= 0 ? raw.slice(idx + 1) : raw;
        const buf = Buffer.from(b64, 'base64');
        if (buf.length < 4) return null;
        this.previewCache = { buf, at: Date.now() };
        return buf;
      } catch (e) {
        this.log.debug(`Студия: кадр превью: ${(e as Error).message}`);
        return null;
      } finally {
        this.previewInFlight = null;
      }
    })();

    return this.previewInFlight;
  }

  async setScene(sceneName: string): Promise<{ ok: true }> {
    this.ensureReady();
    const s = String(sceneName ?? '').trim();
    if (!s) throw new Error('Не указана сцена');
    await this.obs.request('SetCurrentProgramScene', { sceneName: s });
    this.audioCacheAt = 0;
    this.audioCacheKey = '';
    this.hiddenMixerCacheAt = 0;
    this.previewCache = null;
    return { ok: true };
  }

  async setSourceEnabled(sceneName: string, sceneItemId: number, enabled: boolean): Promise<{ ok: true }> {
    this.ensureReady();
    const s = String(sceneName ?? '').trim();
    const id = Math.round(Number(sceneItemId));
    if (!s || !Number.isFinite(id) || id <= 0) throw new Error('Неверный источник сцены');
    await this.obs.request('SetSceneItemEnabled', { sceneName: s, sceneItemId: id, sceneItemEnabled: Boolean(enabled) });
    this.audioCacheAt = 0;
    this.audioCacheKey = '';
    this.hiddenMixerCacheAt = 0;
    this.previewCache = null;
    return { ok: true };
  }

  async controlVirtualCam(action: 'start' | 'stop'): Promise<{ ok: true; manual?: boolean; message?: string }> {
    this.ensureReady();
    if (action !== 'start' && action !== 'stop') throw new Error('Неверное действие виртуальной камеры');
    if (this.getStreamApp() === 'streamlabs') {
      return {
        ok: true,
        manual: true,
        message: 'Включите «Виртуальную веб-камеру» внутри Streamlabs Desktop (Настройки → Виртуальная веб-камера).',
      };
    }
    await this.obs.request(action === 'start' ? 'StartVirtualCam' : 'StopVirtualCam');
    return { ok: true };
  }

  async setInputMute(inputName: string, muted: boolean): Promise<{ ok: true }> {
    this.ensureReady();
    const name = String(inputName ?? '').trim();
    if (!name) throw new Error('Не указан аудио-источник');
    const flag = Boolean(muted);
    await this.obs.request('SetInputMute', { inputName: name, inputMuted: flag });
    const cached = this.audioCache.find((c) => c.name === name);
    if (cached) cached.muted = flag;
    return { ok: true };
  }

  async setInputVolume(inputName: string, volumeMul: number): Promise<{ ok: true; db: number }> {
    this.ensureReady();
    const name = String(inputName ?? '').trim();
    const v = Number(volumeMul);
    if (!name || !Number.isFinite(v)) throw new Error('Неверная громкость аудио-источника');
    const clamped = Math.max(0, Math.min(1, v));
    await this.obs.request('SetInputVolume', { inputName: name, inputVolumeMul: clamped });
    const cached = this.audioCache.find((c) => c.name === name);
    if (cached) cached.volume = Math.round(clamped * 1000) / 1000;
    return { ok: true, db: this.mulToDb(clamped) };
  }

  async controlStream(action: 'start' | 'stop'): Promise<{ ok: true }> {
    this.ensureReady();
    if (action !== 'start' && action !== 'stop') throw new Error('Неверное действие эфира');
    await this.obs.request(action === 'start' ? 'StartStream' : 'StopStream');
    return { ok: true };
  }

  async controlRecord(action: 'start' | 'stop' | 'togglePause'): Promise<{ ok: true }> {
    this.ensureReady();
    if (action === 'start') await this.obs.request('StartRecord');
    else if (action === 'stop') await this.obs.request('StopRecord');
    else if (action === 'togglePause') await this.obs.request('ToggleRecordPause');
    else throw new Error('Неверное действие записи');
    return { ok: true };
  }

  async controlReplay(action: 'start' | 'stop' | 'save'): Promise<{ ok: true }> {
    this.ensureReady();
    if (action === 'start') await this.obs.request('StartReplayBuffer');
    else if (action === 'stop') await this.obs.request('StopReplayBuffer');
    else if (action === 'save') await this.obs.request('SaveReplayBuffer');
    else throw new Error('Неверное действие буфера повтора');
    return { ok: true };
  }
}
