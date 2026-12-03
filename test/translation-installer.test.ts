import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TranslationInstaller } from '../src/translation-installer.ts';
import { tmpDir, waitFor } from './helpers.ts';

const windows = process.platform === 'win32' && process.arch === 'x64';

test('duplicate clicks join the same setup, and a failed setup can be retried', { skip: !windows }, async t => {
  const root = tmpDir('translator-test-');
  const previous = process.env.TAB_TRANSLATE_DIR;
  process.env.TAB_TRANSLATE_DIR = root;
  t.after(() => {
    if (previous === undefined) delete process.env.TAB_TRANSLATE_DIR;
    else process.env.TAB_TRANSLATE_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  // A directory in place of the lock database deterministically fails before any network call.
  fs.mkdirSync(path.join(root, 'installation.sqlite'));
  const errors: string[] = [];
  const setup = new TranslationInstaller(message => errors.push(message));
  assert.equal(setup.status().state, 'missing');
  for (let attempt = 1; attempt <= 2; attempt++) {
    const started = setup.start();
    assert.equal(started.state, 'busy');
    assert.equal(setup.start(), started);
    await waitFor(() => setup.status().state === 'failed', 15000);
    assert.equal(errors.length, attempt);
  }
});

test('recognizes a working installation after restart and skips repeat setup', { skip: process.env.TAB_TEST_REAL_TRANSLATE !== '1' }, async () => {
  const setup = new TranslationInstaller(message => assert.fail(message));
  await waitFor(() => setup.status().state === 'ready', 60_000);
  assert.equal(setup.start().state, 'ready');
});
