import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { translateLocal } from '../src/local-translate.ts';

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
test('installed offline models translate both directions', { skip: process.env.TAB_TEST_REAL_TRANSLATE !== '1' }, async () => {
  const english = await translateLocal('Спасибо за помощь!', 'ru', 'en');
  const russian = await translateLocal('Thank you for your help!', 'en', 'ru');
  assert.match(english, /thank/i);
  assert.match(english, /help/i);
  assert.match(russian, /спасибо|благодар/i);
  assert.match(russian, /помощ/i);
});
