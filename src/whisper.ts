import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { safeDownload, DownloadError, type Transport } from './net/safe-download.ts';
import { readZip } from './net/zip.ts';
import type { ScopedLogger } from './logger.ts';

/**
 * Распознавание речи для субтитров шортсов (2.3.0): whisper.cpp (MIT) и модель Whisper small (q5_1, MIT) — работают
 * на компьютере стримера, без интернета. Скачиваются по кнопке с фиксированных адресов и проверяются по SHA-256.
 * Из архива программы берутся только whisper-cli.exe и его библиотеки.
 */

export const WHISPER_ZIP = {
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip',
  sha256: '6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb', size: 8928640,
};
const HF_REV = '5359861c739e955e79d9a303bcbc70fb988958b1';
export const WHISPER_MODEL = {
  name: 'ggml-small-q5_1.bin',
  urls: [
    `https://huggingface.co/ggerganov/whisper.cpp/resolve/${HF_REV}/ggml-small-q5_1.bin`,
    `https://hf-mirror.com/ggerganov/whisper.cpp/resolve/${HF_REV}/ggml-small-q5_1.bin`,
  ],
  sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb', size: 190085487,
};
export const WHISPER_MB = Math.round((WHISPER_ZIP.size + WHISPER_MODEL.size) / 1024 / 1024);

/** Нужные файлы из архива: программа и библиотеки ggml (под разные процессоры). */
const WANT = /^Release\/(whisper-cli\.exe|whisper\.dll|ggml(-base|-cpu-[a-z0-9]+)?\.dll)$/;
const ALLOW = (h: string) => h === 'github.com' || h.endsWith('.githubusercontent.com') || h === 'huggingface.co' || h.endsWith('.huggingface.co') || h.endsWith('.hf.co') || h === 'hf-mirror.com' || h.endsWith('.hf-mirror.com');
const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

export interface WhisperStatus { installed: boolean; busy: boolean; step: string; error: string; sizeMb: number }
export interface Segment { from: number; to: number; text: string }

export interface WhisperOptions {
  dir: string; log: ScopedLogger; transport?: Transport;
  zip?: typeof WHISPER_ZIP; model?: typeof WHISPER_MODEL;
}

export class Whisper extends EventEmitter {
  private o: WhisperOptions;
  private busy = false;
  private step = '';
  private error = '';

  constructor(o: WhisperOptions) { super(); this.o = o; }

  get exe(): string { return path.join(this.o.dir, 'bin', 'whisper-cli.exe'); }
  get modelPath(): string { return path.join(this.o.dir, 'models', (this.o.model ?? WHISPER_MODEL).name); }
  installed(): boolean { return fs.existsSync(this.exe) && fs.existsSync(this.modelPath); }

  status(): WhisperStatus { return { installed: this.installed(), busy: this.busy, step: this.step, error: this.error, sizeMb: WHISPER_MB }; }
  private set(step: string): void { this.step = step; this.emit('status', this.status()); }
  async idle(): Promise<void> { while (this.busy) await new Promise((r) => setTimeout(r, 20)); }

  install(): void {
    if (this.busy) return;
    if (process.platform !== 'win32' && !this.o.transport) { this.error = 'Распознавание речи работает только в Windows'; this.emit('status', this.status()); return; }
    this.busy = true; this.error = '';
    this.run().catch((e) => { this.error = (e as Error).message; this.o.log.warn('Распознавание речи: установка не удалась', e); })
      .finally(() => { this.busy = false; this.set(''); });
  }

  private async run(): Promise<void> {
    const zipDef = this.o.zip ?? WHISPER_ZIP;
    const model = this.o.model ?? WHISPER_MODEL;
    if (!fs.existsSync(this.exe)) {
      this.set('Скачиваю программу распознавания речи…');
      const r = await safeDownload(zipDef.url, { maxBytes: zipDef.size + 1024, timeoutMs: 300_000, transport: this.o.transport, allowHost: ALLOW });
      if (sha256(r.data) !== zipDef.sha256) throw new Error('Файл программы распознавания речи не совпадает с ожидаемым — установка отменена');
      const files = readZip(r.data, { maxTotalBytes: 100 * 1024 * 1024, want: (n) => WANT.test(n) });
      if (!files.some((f) => f.name === 'Release/whisper-cli.exe')) throw new Error('В архиве нет whisper-cli.exe');
      const tmp = path.join(this.o.dir, 'bin.tmp');
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
      for (const f of files) fs.writeFileSync(path.join(tmp, path.basename(f.name)), f.data);
      fs.rmSync(path.join(this.o.dir, 'bin'), { recursive: true, force: true });
      fs.renameSync(tmp, path.join(this.o.dir, 'bin'));
    }
    if (!fs.existsSync(this.modelPath)) {
      this.set(`Скачиваю модель речи (≈ ${Math.round(model.size / 1024 / 1024)} МБ)…`);
      let data: Buffer | null = null;
      let last: unknown = null;
      for (const url of model.urls) {
        try { data = (await safeDownload(url, { maxBytes: model.size + 1024, timeoutMs: 1_200_000, transport: this.o.transport, allowHost: ALLOW })).data; break; } catch (e) {
          last = e;
          this.o.log.warn(`Распознавание речи: ${new URL(url).host} недоступен: ${(e as Error).message}`);
          if (!(e instanceof DownloadError) || !['network', 'timeout', 'http'].includes(e.code)) throw e;
        }
      }
      if (!data) throw new Error(last instanceof DownloadError && (last.code === 'network' || last.code === 'timeout')
        ? 'Сайт с моделью (Hugging Face) недоступен — возможно, его блокирует провайдер. Включите VPN и нажмите «Установить» ещё раз.'
        : (last as Error)?.message ?? 'Модель не скачалась');
      if (sha256(data) !== model.sha256) throw new Error('Файл модели речи не совпадает с ожидаемым — установка отменена');
      fs.mkdirSync(path.dirname(this.modelPath), { recursive: true });
      fs.writeFileSync(this.modelPath + '.tmp', data);
      fs.renameSync(this.modelPath + '.tmp', this.modelPath);
    }
    this.o.log.info('Распознавание речи установлено');
  }

  remove(): void {
    if (this.busy) throw new Error('Идёт установка — подождите');
    fs.rmSync(path.join(this.o.dir, 'bin'), { recursive: true, force: true });
    fs.rmSync(path.join(this.o.dir, 'models'), { recursive: true, force: true });
    this.emit('status', this.status());
  }

  /** Распознать WAV (16 кГц, моно): фразы с временем (с). lang — ru, en или auto. */
  transcribe(wav: string, lang: string): Promise<Segment[]> {
    if (!this.installed()) return Promise.reject(new Error('Не установлено распознавание речи: «Моменты» → «Как ловить моменты»'));
    const out = wav.replace(/\.wav$/i, '');
    const args = ['-m', this.modelPath, '-f', wav, '-l', ['ru', 'en', 'auto'].includes(lang) ? lang : 'ru', '-oj', '-of', out,
      '-ml', '42', '-sow', '-np', '-t', String(Math.max(1, Math.min(8, os.cpus().length)))];
    return new Promise((resolve, reject) => {
      const p = spawn(this.exe, args, { cwd: path.dirname(this.exe), windowsHide: true });
      let err = '';
      const timer = setTimeout(() => { p.kill(); reject(new Error('Распознавание речи работает слишком долго — остановлено')); }, 600_000);
      timer.unref();
      p.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-4000); });
      p.on('error', (e) => { clearTimeout(timer); reject(e); });
      p.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) { reject(new Error(`Распознавание речи не удалось: ${err.trim().split(/\r?\n/).slice(-1)[0] || `код ${code}`}`)); return; }
        try { resolve(parseWhisperJson(fs.readFileSync(out + '.json', 'utf8'))); } catch (e) { reject(new Error(`Распознавание речи: не прочитан результат (${(e as Error).message})`)); }
      });
    });
  }
}

/** Результат whisper-cli -oj → фразы; служебные пометки ([музыка], (смех), [BLANK_AUDIO]) убираются. */
export function parseWhisperJson(json: string): Segment[] {
  const j = JSON.parse(json) as { transcription?: Array<{ offsets?: { from?: number; to?: number }; text?: string }> };
  const out: Segment[] = [];
  for (const s of j.transcription ?? []) {
    const text = String(s.text ?? '').replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text || !/[\p{L}\p{N}]/u.test(text)) continue;
    const from = (Number(s.offsets?.from) || 0) / 1000, to = (Number(s.offsets?.to) || 0) / 1000;
    if (to <= from) continue;
    out.push({ from: Math.round(from * 100) / 100, to: Math.round(to * 100) / 100, text });
  }
  return out;
}
