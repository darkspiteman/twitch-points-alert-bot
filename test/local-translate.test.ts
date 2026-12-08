import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { LocalTranslatorPool, translateLocal } from '../src/local-translate.ts';
import { tmpDir } from './helpers.ts';

test('same-language and empty messages preserve the original', async () => {
  assert.equal(await translateLocal(' Привет! ', 'ru', 'ru'), ' Привет! ');
  assert.equal(await translateLocal('  ', 'ru', 'en'), '  ');
});
test('oversized messages and unsupported directions fail before starting the engine', async () => {
  await assert.rejects(translateLocal('x'.repeat(10001), 'ru', 'en'), /too long/);
  await assert.rejects(translateLocal('hello', 'de' as 'ru', 'en'), /Unsupported/);
});
test('missing engine gives installation guidance without echoing chat', async () => {
  const previous = process.env.TAB_TRANSLATE_DIR;
  process.env.TAB_TRANSLATE_DIR = path.join(os.tmpdir(), randomUUID());
  try {
    await assert.rejects(translateLocal('private message', 'en', 'ru'), /unavailable.*LOCAL-TRANSLATION/);
  } finally {
    if (previous === undefined) delete process.env.TAB_TRANSLATE_DIR;
    else process.env.TAB_TRANSLATE_DIR = previous;
  }
});
test('LocalTranslatorPool reuses one persistent worker across consecutive messages and restarts cleanly after stop', async (t) => {
  const dir = tmpDir();
  const fakePy = path.join(dir, 'python-3.14.10', 'python.exe');
  fs.mkdirSync(path.dirname(fakePy), { recursive: true });
  fs.writeFileSync(fakePy, 'stub');
  const workerScript = path.join(dir, 'stub-worker.mjs');
  fs.writeFileSync(workerScript, `
    import readline from 'node:readline';
    let count = 0;
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      count++;
      process.stdout.write(JSON.stringify({ id: req.id, text: req.pair + ':' + count + ':' + req.text }) + String.fromCharCode(10));
    });
  `);
  let spawns = 0;
  const pool = new LocalTranslatorPool({
    idleMs: 60_000,
    requestMs: 5000,
    workerScript,
    spawnFn: ((_exe: string, args: readonly string[], options: Record<string, unknown>) => {
      spawns++;
      return spawn(process.execPath, [args[1]], options);
    }) as unknown as typeof spawn,
  });
  t.after(() => pool.stop());
  const results = await Promise.all([
    pool.translate('Привет', 'ru', 'en', dir),
    pool.translate('Hello', 'en', 'ru', dir),
    pool.translate('How are you?', 'en', 'ru', dir),
  ]);
  assert.deepEqual(results, ['ru_en:1:Привет', 'en_ru:2:Hello', 'en_ru:3:How are you?']);
  assert.equal(spawns, 1);
  pool.stop();
  assert.equal(await pool.translate('Снова', 'ru', 'en', dir), 'ru_en:1:Снова');
  assert.equal(spawns, 2);
});
test('installed offline models translate both directions', { skip: process.env.TAB_TEST_REAL_TRANSLATE !== '1' }, async () => {
  const english = await translateLocal('Спасибо за помощь!', 'ru', 'en');
  const russian = await translateLocal('Thank you for your help!', 'en', 'ru');
  assert.match(english, /thank/i);
  assert.match(english, /help/i);
  assert.match(russian, /спасибо|благодар/i);
  assert.match(russian, /помощ/i);
});
