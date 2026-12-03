import { execFile, spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { translationPython, translationRoot, translationWorker } from './local-translate.ts';

const setup = fileURLToPath(new URL('./translation-setup.ts', import.meta.url));
const steps = ['checking', 'waiting', 'python', 'libraries', 'ru_en', 'en_ru', 'unpack'] as const;
type Step = typeof steps[number];
interface Status {
  state: 'missing' | 'busy' | 'ready' | 'failed' | 'unsupported';
  step?: Step;
  downloaded?: number;
  total?: number;
}

function fingerprint(root: string) {
  const files = [translationPython(root)];
  for (const pair of ['ru_en', 'en_ru']) {
    for (const file of ['sentencepiece.model', 'model/model.bin', 'model/config.json', 'model/shared_vocabulary.json']) {
      files.push(path.join(root, 'models', pair, file));
    }
  }
  const stamps = [];
  try {
    for (const file of files) {
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || !stat.size) return '';
      stamps.push(stat.size + '/' + stat.mtimeMs);
    }
  } catch { return ''; } // A disk or permission error must not interrupt the bot.
  return stamps.join(',');
}

export class TranslationInstaller {
  private current: Status = { state: 'missing' };
  private checked: string | undefined;
  private warn: (message: string) => void;
  constructor(warn: (message: string) => void) { this.warn = warn; }

  status(): Status {
    if (process.platform !== 'win32' || process.arch !== 'x64') return { state: 'unsupported' };
    if (this.current.state === 'busy') return this.current;
    const root = translationRoot();
    const stamp = fingerprint(root);
    if (stamp === this.checked) return this.current;
    this.checked = stamp;
    if (!stamp) return this.current = { state: 'missing' };
    this.current = { state: 'busy', step: 'checking' };
    // Older manually installed models have no installation receipt. Test them offline.
    execFile(translationPython(root), ['-I', translationWorker, 'check'], { windowsHide: true, timeout: 60_000 }, error => {
      this.current = error ? { state: 'failed', step: 'checking' } : { state: 'ready' };
    });
    return this.current;
  }

  start(): Status {
    const status = this.status();
    if (status.state !== 'missing' && status.state !== 'failed') return status;
    const root = translationRoot();
    this.current = { state: 'busy', step: 'checking' };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', setup], {
      windowsHide: true, env: { ...process.env, TAB_TRANSLATE_DIR: root }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let diagnostic = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1800); });
    child.once('error', error => { diagnostic = error.message; });
    createInterface({ input: child.stdout }).on('line', line => {
      try {
        const { step, downloaded, total } = JSON.parse(line);
        if (steps.includes(step)) this.current = { state: 'busy', step, downloaded, total };
      } catch { /* Only structured progress from the local installer goes to the panel. */ }
    });
    child.once('close', code => {
      this.checked = fingerprint(root);
      if (code === 0 && this.checked) this.current = { state: 'ready' };
      else {
        this.warn('Local translator installation failed: ' + diagnostic);
        this.current = { state: 'failed', step: this.current.step };
      }
    });
    return this.current;
  }
}
