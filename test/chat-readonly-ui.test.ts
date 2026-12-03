import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

class Element {
  children: Element[] = [];
  style = {};
  dataset: Record<string, string> = {};
  textContent = '';
  title = '';
  attributes: Record<string, string> = {};
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  appendChild(child: Element) { this.children.push(child); }
}

test('dock and overlay label read-only messages and keep platform-specific IDs', () => {
  const document = { createElement: () => new Element(), createElementNS: () => new Element(), createTextNode: (text: string) => text };
  const window = {} as { TABChat: { messageEl: (message: object, options: object) => Element } };
  vm.runInNewContext(readFileSync(new URL('../public/chat/chat.js', import.meta.url), 'utf8'), { document, window });
  for (const [platform, title] of [['vk', 'VK Video Live'], ['kick', 'Kick']]) {
    for (const badges of [true, false]) {
      const row = window.TABChat.messageEl({ platform, id: '1', user: 'viewer', kind: 'msg', text: 'hello' }, { badges });
      assert.equal(row.dataset.id, platform + ':1');
      assert.equal(row.children[0].title, title);
      assert.equal(row.children[0].attributes['aria-label'], title);
      assert.ok(row.children[0].children[0].children[0].attributes.d);
    }
  }
});

test('platform cards bind each channel and switch to its own settings and report connection state', () => {
  const panel = readFileSync(new URL('../public/panel/app.js', import.meta.url), 'utf8');
  const start = panel.indexOf('  function appendReadOnlyPlatforms');
  const renderer = panel.slice(start, panel.indexOf('  function renderChatPlatforms', start));
  for (const [status, label] of [['off', 'Выключено'], ['connecting', 'Подключение…'], ['connected', 'Подключено'], ['error', 'Ошибка']]) {
    const settings: string[] = [];
    const cards: unknown[] = [];
    const source = { enabled: status !== 'off', chat: { status, detail: 'test detail' } };
    vm.runInNewContext(renderer + '\nappendReadOnlyPlatforms(box, c)', {
      box: { appendChild: (node: unknown) => cards.push(node) },
      c: { kick: source, vk: source },
      T: (key: string) => key,
      h: (...args: unknown[]) => args,
      settingField: (_label: string, key: string) => settings.push(key),
    });
    assert.deepEqual(settings, ['kickChannel', 'chatKick', 'vkChannel', 'chatVk']);
    assert.equal(cards.length, 2);
    for (const card of cards) assert.ok(JSON.stringify(card).includes(label));
  }
});
