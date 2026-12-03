import { spawn } from 'node:child_process';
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

export async function translateLocal(text: string, from: Language, to: Language): Promise<string> {
  if (![from, to].every(lang => lang === 'ru' || lang === 'en')) throw new Error('Unsupported translation language');
  if (from === to || !text.trim()) return text;
  if (text.length > 10000) throw new Error('Message too long for local translation');
  const root = translationRoot();
  return new Promise((resolve, reject) => {
    const child = spawn(translationPython(root), ['-I', translationWorker, from + '_' + to],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let size = 0;
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('Local translation timed out'));
    }, 30000);
    child.once('error', () => {
      clearTimeout(timeout);
      reject(new Error('Local translator unavailable. See docs/LOCAL-TRANSLATION.md'));
    });
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 128 * 1024) child.kill();
      else chunks.push(chunk);
    });
    child.once('close', code => {
      clearTimeout(timeout);
      const result = Buffer.concat(chunks).toString('utf8').trim();
      if (code === 0 && result && size <= 128 * 1024) resolve(result);
      else reject(new Error('Local translation failed. See docs/LOCAL-TRANSLATION.md'));
    });
    child.stdin.on('error', () => { /* close/error reports the process outcome */ });
    child.stdin.end(text, 'utf8');
  });
}
