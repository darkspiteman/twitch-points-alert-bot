import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { safeDownload, type Transport } from './net/safe-download.ts';
import { readZip } from './net/zip.ts';
import type { ScopedLogger } from './logger.ts';

/**
 * ffmpeg (2.3.0) — для шортсов: кадр-превью, длительность видео, вертикальное видео 1080×1920.
 * Скачивается по кнопке с фиксированного адреса (сборка gyan.dev на GitHub) и проверяется по SHA-256,
 * из архива берётся только ffmpeg.exe. Если ffmpeg уже есть в PATH — используется он.
 */

export const FFMPEG_ZIP = {
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.0.2/ffmpeg-9.0.2-essentials_build.zip',
  sha256: '60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba', size: 114768076,
  entry: 'ffmpeg-9.0.2-essentials_build/bin/ffmpeg.exe',
};
export const FFMPEG_MB = Math.round(FFMPEG_ZIP.size / 1024 / 1024);

const ALLOW = (h: string) => h === 'github.com' || h.endsWith('.githubusercontent.com');
const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

export interface FfmpegStatus { installed: boolean; busy: boolean; step: string; error: string; sizeMb: number; source: 'bot' | 'path' | '' }

export interface FfmpegOptions {
  dir: string; log: ScopedLogger; transport?: Transport;
  zip?: typeof FFMPEG_ZIP;
  /** Где искать ffmpeg, кроме своей папки (тесты подставляют свой путь или пустой список). */
  pathDirs?: string[];
}

export class Ffmpeg extends EventEmitter {
  private o: FfmpegOptions;
  private busy = false;
  private step = '';
  private error = '';

  constructor(o: FfmpegOptions) { super(); this.o = o; }

  private get own(): string { return path.join(this.o.dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'); }

  /** Путь к ffmpeg: свой (скачанный ботом) или из PATH; '' — нет. */
  exe(): { file: string; source: 'bot' | 'path' | '' } {
    if (fs.existsSync(this.own)) return { file: this.own, source: 'bot' };
    const dirs = this.o.pathDirs ?? String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
    for (const d of dirs) {
      for (const n of process.platform === 'win32' ? ['ffmpeg.exe'] : ['ffmpeg']) {
        const f = path.join(d, n);
        try { if (fs.statSync(f).isFile()) return { file: f, source: 'path' }; } catch { /* нет */ }
      }
    }
    return { file: '', source: '' };
  }

  status(): FfmpegStatus {
    const e = this.exe();
    return { installed: !!e.file, busy: this.busy, step: this.step, error: this.error, sizeMb: FFMPEG_MB, source: e.source };
  }

  private set(step: string): void { this.step = step; this.emit('status', this.status()); }

  async idle(): Promise<void> { while (this.busy) await new Promise((r) => setTimeout(r, 20)); }

  install(): void {
    if (this.busy) return;
    this.busy = true; this.error = '';
    this.run().catch((e) => { this.error = (e as Error).message; this.o.log.warn('ffmpeg: установка не удалась', e); })
      .finally(() => { this.busy = false; this.set(''); });
  }

  private async run(): Promise<void> {
    const def = this.o.zip ?? FFMPEG_ZIP;
    this.set('Скачиваю ffmpeg…');
    const r = await safeDownload(def.url, { maxBytes: def.size + 1024, timeoutMs: 900_000, transport: this.o.transport, allowHost: ALLOW });
    if (sha256(r.data) !== def.sha256) throw new Error('Файл ffmpeg не совпадает с ожидаемым — установка отменена');
    this.set('Распаковываю ffmpeg…');
    const entries = readZip(r.data, { maxTotalBytes: 300 * 1024 * 1024, want: (n) => n === def.entry });
    const exe = entries.find((e) => e.name === def.entry);
    if (!exe) throw new Error('В архиве нет ffmpeg.exe');
    fs.mkdirSync(this.o.dir, { recursive: true });
    fs.writeFileSync(this.own + '.tmp', exe.data);
    fs.renameSync(this.own + '.tmp', this.own);
    this.o.log.info('ffmpeg установлен');
  }

  remove(): void {
    if (this.busy) throw new Error('Идёт установка — подождите');
    fs.rmSync(this.own, { force: true });
    this.emit('status', this.status());
  }

  /** Запустить ffmpeg. onTime — сколько секунд видео уже готово (для процента). */
  runFfmpeg(args: string[], opts: { cwd?: string; timeoutMs?: number; onTime?: (sec: number) => void } = {}): Promise<{ stderr: string }> {
    const exe = this.exe().file;
    if (!exe) return Promise.reject(new Error('Не установлен ffmpeg: «Моменты» → «Как ловить моменты» → «Установить ffmpeg»'));
    return new Promise((resolve, reject) => {
      const p = spawn(exe, ['-hide_banner', '-nostdin', ...args], { cwd: opts.cwd, windowsHide: true });
      let err = '';
      const timer = setTimeout(() => { p.kill(); reject(new Error('ffmpeg работает слишком долго — остановлено')); }, opts.timeoutMs ?? 300_000);
      timer.unref();
      p.stderr.on('data', (d: Buffer) => {
        const s = d.toString();
        err = (err + s).slice(-20_000);
        const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(s);
        if (m && opts.onTime) opts.onTime(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
      });
      p.on('error', (e) => { clearTimeout(timer); reject(e); });
      p.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve({ stderr: err });
        else {
          const last = err.trim().split(/\r?\n/).filter((l) => !/^\s*(frame|size)=/.test(l)).slice(-2).join(' ').slice(0, 300);
          reject(new Error(`ffmpeg не справился: ${last || `код ${code}`}`));
        }
      });
    });
  }

  /** Длительность видео, с (из вывода «ffmpeg -i»). */
  async duration(file: string): Promise<number> {
    const r = await this.runFfmpeg(['-i', file, '-f', 'null', '-t', '0', '-']).catch((e: Error) => ({ stderr: e.message }));
    return parseDuration(r.stderr);
  }

  /** Звук куска видео для распознавания речи: WAV 16 кГц, моно. */
  async extractAudio(file: string, start: number, dur: number, out: string): Promise<void> {
    await this.runFfmpeg(['-y', '-ss', String(Math.max(0, start)), '-t', String(Math.max(0.5, dur)), '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out], { timeoutMs: 120_000 });
  }

  /** Кадр из видео в JPG (ширина 640). */
  async thumb(file: string, out: string, atSec: number): Promise<void> {
    await this.runFfmpeg(['-y', '-ss', String(Math.max(0, atSec)), '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', out], { timeoutMs: 60_000 });
  }
}

export function parseDuration(stderr: string): number {
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  return m ? Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 10) / 10 : 0;
}

// ---------------------------------------------------------------------------------------------
// Шортс: вертикальное видео 1080×1920
// ---------------------------------------------------------------------------------------------

export type ShortLayout = 'split' | 'blur' | 'full' | 'cam';
export interface CamRect { x: number; y: number; w: number; h: number }
export interface ShortOptions {
  layout: ShortLayout;
  start: number;
  end: number;
  title: string;
  sub: string;
  /** Ник канала в углу (пусто — не показывать). */
  tag: string;
  /** Где вебка на экране — доли кадра (0–1). */
  cam: CamRect;
  /** Субтитры: секунды от начала шортса. Тексты — в файлах s0.txt, s1.txt… рядом. */
  subs: Array<{ from: number; to: number; text: string }>;
}

/** Строки субтитра (не длиннее ~24 символов, не больше 3 строк) — drawtext сам строки не переносит. */
export function wrapSubtitle(text: string, max = 24): string {
  const lines: string[] = [];
  let cur = '';
  for (const w of text.split(/\s+/).filter(Boolean)) {
    if (cur && [...(cur + ' ' + w)].length > max) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) lines.push(cur);
  if (lines.length > 3) { const tail = lines.slice(2).join(' '); lines.length = 2; lines.push([...tail].length > max ? [...tail].slice(0, max - 1).join('') + '…' : tail); }
  return lines.join('\n');
}

const r4 = (x: number) => Math.round(x * 10000) / 10000;

/** Граф фильтров ffmpeg. Тексты — из файлов title.txt / sub.txt / tag.txt рядом (без экранирования), шрифт — font.ttf. */
export function shortFilter(o: ShortOptions, font: boolean, preview = false): string {
  const c = o.cam;
  const camCrop = `crop=w=iw*${r4(c.w)}:h=ih*${r4(c.h)}:x=iw*${r4(c.x)}:y=ih*${r4(c.y)}`;
  let g: string;
  switch (o.layout) {
    case 'split':
      g = `[0:v]split=2[a][b];[a]${camCrop},scale=1080:768:force_original_aspect_ratio=increase,crop=1080:768[cam];`
        + '[b]crop=w=ih*1080/1152:h=ih,scale=1080:1152[game];[cam][game]vstack=inputs=2,setsar=1[v0]';
      break;
    case 'blur':
      g = '[0:v]split=2[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:2,eq=brightness=-0.08[bg];'
        + '[b]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v0]';
      break;
    case 'full':
      g = `[0:v]split=2[a][b];[a]crop=w=ih*9/16:h=ih,scale=1080:1920[g];[b]${camCrop},scale=480:270:force_original_aspect_ratio=increase,crop=480:270[c];`
        + '[g][c]overlay=W-w-40:H-h-360,setsar=1[v0]';
      break;
    default:
      g = `[0:v]${camCrop},scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[v0]`;
  }
  const parts: string[] = [];
  if (font && o.title) {
    const size = Math.max(48, Math.min(84, Math.round(1900 / Math.max(1, [...o.title].length))));
    parts.push(`drawtext=fontfile=font.ttf:textfile=title.txt:fontsize=${size}:fontcolor=white:borderw=6:bordercolor=black@0.85:x=(w-text_w)/2:y=170`);
  }
  if (font && o.sub) parts.push('drawtext=fontfile=font.ttf:textfile=sub.txt:fontsize=46:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=18:x=(w-text_w)/2:y=h-320');
  if (font && o.tag) parts.push('drawtext=fontfile=font.ttf:textfile=tag.txt:fontsize=34:fontcolor=white@0.9:borderw=3:bordercolor=black@0.7:x=w-text_w-40:y=h-130');
  if (font && o.subs.length) {
    const sub = (i: number, enable: string) => `drawtext=fontfile=font.ttf:textfile=s${i}.txt:fontsize=60:fontcolor=white:borderw=7:bordercolor=black:line_spacing=10:text_align=center:x=(w-text_w)/2:y=h*0.64-text_h/2${enable}`;
    if (preview) {
      // Кадр-превью — из середины куска: показываем субтитр, который идёт в этот момент (или первый).
      const mid = (o.end - o.start) / 2;
      const i = Math.max(0, o.subs.findIndex((s) => s.from <= mid && s.to >= mid));
      parts.push(sub(i, ''));
    } else {
      o.subs.forEach((s, i) => parts.push(sub(i, `:enable='between(t,${r4(s.from)},${r4(s.to)})'`)));
    }
  }

  if (preview) parts.push('scale=540:960');
  return g + ';' + (parts.length ? `[v0]${parts.join(',')}[v]` : '[v0]null[v]');
}

/** Аргументы ffmpeg для шортса (или кадра-превью). */
export function shortArgs(input: string, o: ShortOptions, out: string, font: boolean, preview = false): string[] {
  const dur = Math.max(1, o.end - o.start);
  if (preview) {
    return ['-y', '-ss', String(r4(o.start + dur / 2)), '-i', input, '-filter_complex', shortFilter(o, font, true), '-map', '[v]', '-frames:v', '1', '-q:v', '3', out];
  }
  return ['-y', '-ss', String(r4(o.start)), '-t', String(r4(dur)), '-i', input, '-filter_complex', shortFilter(o, font), '-map', '[v]', '-map', '0:a?',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out];
}

/** Шрифт с кириллицей из Windows (жирный). '' — не найден. */
export function findFont(): string {
  const dir = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts');
  for (const f of ['arialbd.ttf', 'segoeuib.ttf', 'calibrib.ttf', 'arial.ttf']) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) return p;
  }
  return '';
}
