import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const dock = new URL('../public/stats/', import.meta.url);
const script = readFileSync(new URL('dock.js', dock), 'utf8');
const markup = readFileSync(new URL('dock.html', dock), 'utf8');

function openDock(storage: Map<string, string>) {
  const sections = Array.from(markup.matchAll(/<details data-fold="([^"]+)"[^>]*>\s*<summary\b/g), ([, fold]) =>
    Object.assign(new EventTarget(), { dataset: { fold }, open: true }));
  runInNewContext(script, {
    window: { TABStats: { t: String, connect() {} } },
    document: {
      querySelectorAll: () => sections,
      getElementById: () => new EventTarget(),
    },
    localStorage: { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k, v) },
    URLSearchParams, location: { search: '' }, setInterval() {},
  });
  return sections;
}

test('dock disclosure controls restore independent choices after reopening', () => {
  const storage = new Map([['tab-dock-collapsed', '{}']]);
  const sections = openDock(storage);
  assert.deepEqual(sections.map(s => s.dataset.fold), ['held', 'tiles', 'moments', 'actions', 'counters', 'summary', 'queue', 'feed', 'chat']);
  assert.ok(sections.every(s => s.open));
  for (const section of sections.filter(s => ['actions', 'feed', 'chat'].includes(s.dataset.fold))) {
    section.open = false;
    section.dispatchEvent(new Event('toggle'));
  }
  const reopened = openDock(storage);
  assert.deepEqual(reopened.filter(s => !s.open).map(s => s.dataset.fold), ['actions', 'feed', 'chat']);
  const feed = reopened.find(s => s.dataset.fold === 'feed')!;
  feed.open = true;
  feed.dispatchEvent(new Event('toggle'));
  assert.deepEqual(openDock(storage).filter(s => !s.open).map(s => s.dataset.fold), ['actions', 'chat']);
});
