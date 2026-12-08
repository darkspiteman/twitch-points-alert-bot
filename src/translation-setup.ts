// Runs in a separate Node process so archive extraction never stalls alerts.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { readZip } from './net/zip.ts';
import { managedPython, translationPython, translationRoot, translationWorker } from './local-translate.ts';

const root = translationRoot();
const stage = (step: string) => console.log(JSON.stringify({ step }));

async function openPackage(url: string) {
  const request = () => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(300_000) });
  try { return await request(); }
  catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code !== 'UND_ERR_CONNECT_TIMEOUT' && code !== 'ECONNRESET' && code !== 'EAI_AGAIN') throw error;
    return request();
  }
}

async function download(step: string, url: string, hash: string, size: number): Promise<Buffer> {
  stage(step);
  // Only pinned publisher URLs are passed here. Keep HTTPS verification and reject redirects.
  const response = await openPackage(url);
  if (!response.ok || !response.body) throw new Error('Runtime download HTTP ' + response.status);
  const data = Buffer.alloc(size);
  let received = 0;
  let last = 0;
  for await (const chunk of response.body) {
    if (chunk.length > size - received) throw new Error('Invalid runtime size');
    data.set(chunk, received);
    received += chunk.length;
    if (Date.now() - last >= 300 || received === size) {
      console.log(JSON.stringify({ step, downloaded: received, total: size }));
      last = Date.now();
    }
  }
  if (received !== size || createHash('sha256').update(data).digest('hex') !== hash) throw new Error('Invalid runtime download');
  return data;
}

function works(exe: string, args: string[]): boolean {
  if (!fs.existsSync(exe)) return false;
  try {
    execFileSync(exe, ['-I', ...args], { windowsHide: true, stdio: 'ignore', timeout: 60_000 });
    return true;
  } catch { return false; }
}

async function runPython(exe: string, command: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(exe, ['-I', translationWorker, command], { windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Translation setup failed: ' + command)));
  });
}

const importEngine = ['-c', 'import ctranslate2, sentencepiece'];

async function installRuntime(): Promise<string> {
  const scratch = path.join(root, '.install-runtime');
  fs.rmSync(scratch, { recursive: true, force: true });
  const staged = path.join(scratch, 'new');
  try {
    const python = await download('python', 'https://api.nuget.org/v3-flatcontainer/python/3.14.10/python.3.14.10.nupkg',
      'f54ba67c9951c3d773ea47d2bb095150c037c399f0423a968bcda22809241784', 15589216);
    for (const entry of readZip(python, { want: name => name.startsWith('tools/') })) {
      const file = path.join(staged, entry.name.slice('tools/'.length));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, entry.data);
    }
    const libraries = await download('libraries', 'https://download.microsoft.com/download/4/7/c/47c6134b-d61f-4024-83bd-b9c9ea951c25/Microsoft.VCLibs.x64.14.00.Desktop.appx',
      'b56a9101f706f9d95f815f5b7fa6efbac972e86573d378b96a07cff5540c5961', 6764349);
    fs.writeFileSync(path.join(scratch, 'vclibs.appx'), libraries);
    stage('libraries');
    const stagedExe = path.join(staged, 'python.exe');
    await runPython(stagedExe, 'deps');
    if (!works(stagedExe, importEngine)) throw new Error('Cannot load translation libraries');
    const final = path.join(root, managedPython);
    const previous = path.join(scratch, 'previous');
    if (fs.existsSync(final)) fs.renameSync(final, previous);
    try { fs.renameSync(staged, final); }
    catch (e) { if (fs.existsSync(previous)) fs.renameSync(previous, final); throw e; }
    return path.join(final, 'python.exe');
  } finally { try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* locked old file on Windows */ } }
}

async function install() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 required');
  fs.mkdirSync(root, { recursive: true });
  // Both editions share the runtime. Windows releases this SQLite lock even after a crash.
  const lock = new DatabaseSync(path.join(root, 'installation.sqlite'));
  try {
    const lockDeadline = Date.now() + 600_000;
    for (;;) {
      try { lock.exec('BEGIN IMMEDIATE'); break; }
      catch (e) {
        if ((e as { errcode?: number }).errcode !== 5) throw e;
        if (Date.now() >= lockDeadline) throw new Error('Timed out waiting for another translation installation');
        stage('waiting');
        await delay(1000);
      }
    }
    stage('checking');
    let exe = translationPython(root);
    if (!works(exe, importEngine)) exe = await installRuntime();
    await runPython(exe, 'models');
    stage('checking');
    if (!works(exe, [translationWorker, 'check'])) throw new Error('Translation self-test failed');
  } finally { lock.close(); }
}

install().catch(e => { console.error(e.message, e.cause?.message ?? ''); process.exitCode = 1; });
