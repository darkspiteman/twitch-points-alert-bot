import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Language = 'ru' | 'en';
export const translationWorker = fileURLToPath(new URL('../scripts/local-translate.py', import.meta.url));
export const managedPython = 'python-3.14.10';

export function translationRoot(): string {
  const root = process.env.TAB_TRANSLATE_DIR || path.join(process.env.LOCALAPPDATA || '', 'TwitchAlertBot', 'translation');
  if (!path.isAbsolute(root)) throw new Error('Local translation directory must be absolute');
  return root;
}

export function translationPython(root: string): string {
  const portable = path.join(root, managedPython, 'python.exe');
  return existsSync(portable) ? portable : path.join(root, 'venv', 'Scripts', 'python.exe');
}

interface PendingJob {
  id: number;
  resolve: (text: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const MAX_RESPONSE_BYTES = 128 * 1024;
const DEFAULT_IDLE_MS = 180_000;
const DEFAULT_REQUEST_MS = 30_000;

/**
 * Один фоновый процесс Python (режим `serve`) с выгрузкой модели по простою.
 * Убирает перезапуск Python и перечитывание 150–200 МБ модели на каждое сообщение и гарантирует чистую остановку при выходе.
 */
export class LocalTranslatorPool {
  private child: ChildProcess | null = null;
  private workerKey = '';
  private nextId = 1;
  private pending = new Map<number, PendingJob>();
  private buffer = '';
  private stderrTail = '';
  private idleTimer: NodeJS.Timeout | null = null;
  private idleMs: number;
  private requestMs: number;
  private spawnFn: typeof spawn;
  private workerScript: string;

  constructor(opts: { idleMs?: number; requestMs?: number; spawnFn?: typeof spawn; workerScript?: string } = {}) {
    this.idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
    this.requestMs = opts.requestMs ?? DEFAULT_REQUEST_MS;
    this.spawnFn = opts.spawnFn ?? spawn;
    this.workerScript = opts.workerScript ?? translationWorker;
  }

  private clearIdle(): void {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
  }

  private armIdle(): void {
    this.clearIdle();
    if (!this.child || this.pending.size > 0) return;
    this.idleTimer = setTimeout(() => { this.stop(); }, this.idleMs);
    this.idleTimer.unref();
  }

  private failAll(message: string): void {
    const jobs = [...this.pending.values()];
    this.pending.clear();
    for (const job of jobs) {
      clearTimeout(job.timer);
      job.reject(new Error(message));
    }
  }

  private ensureWorker(root: string, pythonExe: string): ChildProcess {
    const key = `${root}\0${pythonExe}`;
    if (this.child && this.workerKey === key && this.child.exitCode === null && !this.child.killed) {
      return this.child;
    }
    this.stop();
    this.workerKey = key;
    this.buffer = '';
    this.stderrTail = '';
    const child = this.spawnFn(pythonExe, ['-I', this.workerScript, 'serve'], {
      windowsHide: true,
      env: { ...process.env, TAB_TRANSLATE_DIR: root },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-600);
    });
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (this.child !== child) return;
      this.buffer += chunk;
      if (Buffer.byteLength(this.buffer, 'utf8') > MAX_RESPONSE_BYTES * 2) {
        this.stop('Local translation response too large');
        return;
      }
      let nl = this.buffer.indexOf('\n');
      while (nl >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line) this.handleLine(line);
        nl = this.buffer.indexOf('\n');
      }
    });
    child.once('error', () => {
      if (this.child !== child) return;
      this.child = null;
      this.clearIdle();
      this.failAll('Local translator unavailable. See docs/LOCAL-TRANSLATION.md');
    });
    child.once('close', () => {
      if (this.child !== child) return;
      this.child = null;
      this.clearIdle();
      const detail = this.stderrTail.trim();
      this.failAll(detail ? `Local translation failed (${detail.slice(0, 160)})` : 'Local translation failed. See docs/LOCAL-TRANSLATION.md');
    });
    child.stdin?.on('error', () => { /* close/error handles failures */ });
    return child;
  }

  private handleLine(line: string): void {
    let parsed: { id?: unknown; text?: unknown; error?: unknown };
    try { parsed = JSON.parse(line) as { id?: unknown; text?: unknown; error?: unknown }; }
    catch { return; }
    if (typeof parsed.id !== 'number') return;
    const job = this.pending.get(parsed.id);
    if (!job) return;
    this.pending.delete(parsed.id);
    clearTimeout(job.timer);
    if (typeof parsed.text === 'string' && parsed.text.trim() && Buffer.byteLength(parsed.text, 'utf8') <= MAX_RESPONSE_BYTES) {
      job.resolve(parsed.text.trim());
    } else {
      const msg = typeof parsed.error === 'string' && parsed.error ? parsed.error : 'Local translation failed. See docs/LOCAL-TRANSLATION.md';
      job.reject(new Error(msg));
    }
    this.armIdle();
  }

  async translate(text: string, from: Language, to: Language, overrideRoot?: string): Promise<string> {
    if (![from, to].every((lang) => lang === 'ru' || lang === 'en')) throw new Error('Unsupported translation language');
    if (from === to || !text.trim()) return text;
    if (text.length > 10000) throw new Error('Message too long for local translation');
    const root = overrideRoot ?? translationRoot();
    const pythonExe = translationPython(root);
    if (!existsSync(pythonExe)) throw new Error('Local translator unavailable. See docs/LOCAL-TRANSLATION.md');
    this.clearIdle();
    const child = this.ensureWorker(root, pythonExe);
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.stop('Local translation timed out');
      }, this.requestMs);
      timer.unref();
      this.pending.set(id, { id, resolve, reject, timer });
      try {
        const payload = JSON.stringify({ id, pair: `${from}_${to}`, text }) + '\n';
        child.stdin?.write(payload, 'utf8');
      } catch {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error('Local translator unavailable. See docs/LOCAL-TRANSLATION.md'));
        this.stop();
      }
    });
  }

  /** Немедленно останавливает фоновый процесс переводчика (при закрытии бота или переустановке). */
  stop(reason = 'Local translator stopped'): void {
    this.clearIdle();
    const child = this.child;
    this.child = null;
    this.workerKey = '';
    this.buffer = '';
    if (child) {
      try { child.stdin?.end(); child.stdin?.destroy(); } catch { /* */ }
      try { child.stdout?.destroy(); child.stderr?.destroy(); } catch { /* */ }
      try { child.kill(); } catch { /* */ }
    }
    this.failAll(reason);
  }
}

const defaultPool = new LocalTranslatorPool();

export function translateLocal(text: string, from: Language, to: Language): Promise<string> {
  return defaultPool.translate(text, from, to);
}

export function stopLocalTranslator(): void {
  defaultPool.stop();
}
