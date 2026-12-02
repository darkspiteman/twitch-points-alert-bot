import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { App } from '../src/app.ts';
import { makePaths } from '../src/config.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import { Actions, allowed, cleanStep, obsInventory, flipTransform, type ObsLike, type ActionsDeps } from '../src/actions.ts';
import type { ChatMessage } from '../src/chat.ts';
import { standardTwitch, quietLogger, tmpDir, waitFor, delay } from './helpers.ts';

// 2.2.0: действия в OBS — цепочки шагов, возврат «как было», очередь зрителей, команды в чате, кнопки.

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

/** OBS в памяти: сцены с источниками, фильтры, звук, текст. Отвечает на запросы obs-websocket 5. */
class FakeObs implements ObsLike {
  state = 'ok';
  scene = 'Игра';
  scenes: Record<string, Array<{ source: string; id: number; enabled: boolean }>> = {
    'Скоро начнём': [{ source: 'Заставка', id: 1, enabled: true }],
    'Игра': [{ source: 'Захват игры', id: 2, enabled: true }, { source: 'Мем', id: 3, enabled: false }],
    'Перерыв': [{ source: 'Картинка', id: 4, enabled: true }],
  };
  filters: Record<string, Record<string, boolean>> = { 'Захват игры': { 'Переворот': false, 'Ч/б': false } };
  inputs: Record<string, { kind: string; muted: boolean; volume: number; text?: string }> = {
    'Микрофон': { kind: 'wasapi_input_capture', muted: false, volume: 1 },
    'Ник': { kind: 'text_gdiplus_v3', muted: false, volume: 1, text: 'старый' },
    'Захват игры': { kind: 'game_capture', muted: false, volume: 1 },
  };
  log: string[] = [];
  replay = false;
  /** Положение источников (sceneItemId → преобразование). */
  xf: Record<number, Record<string, unknown>> = { 2: { positionX: 0, positionY: 0, rotation: 0, scaleX: 1, scaleY: 1, alignment: 5, sourceWidth: 1920, sourceHeight: 1080, boundsType: 'OBS_BOUNDS_NONE' } };
  async request(type: string, d: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.state !== 'ok') throw new Error('Нет связи с OBS');
    this.log.push(type);
    const item = () => {
      const it = (this.scenes[String(d.sceneName)] ?? []).find((x) => x.id === Number(d.sceneItemId) || x.source === d.sourceName);
      if (!it) throw new Error('No scene items were found');
      return it;
    };
    switch (type) {
      case 'GetCurrentProgramScene': return { currentProgramSceneName: this.scene, sceneName: this.scene };
      case 'SetCurrentProgramScene': this.scene = String(d.sceneName); return {};
      case 'GetSceneList': return { scenes: Object.keys(this.scenes).reverse().map((sceneName) => ({ sceneName })) };
      case 'GetSceneItemList': return { sceneItems: [...(this.scenes[String(d.sceneName)] ?? [])].reverse().map((i) => ({ sourceName: i.source, sceneItemId: i.id, isGroup: false, inputKind: this.inputs[i.source]?.kind ?? null })) };
      case 'GetSceneItemId': return { sceneItemId: item().id };
      case 'GetSceneItemEnabled': return { sceneItemEnabled: item().enabled };
      case 'SetSceneItemEnabled': item().enabled = Boolean(d.sceneItemEnabled); return {};
      case 'GetSceneItemTransform': return { sceneItemTransform: { ...this.xf[item().id] } };
      case 'SetSceneItemTransform': Object.assign(this.xf[item().id], d.sceneItemTransform); return {};
      case 'GetSourceFilterList': return { filters: Object.keys(this.filters[String(d.sourceName)] ?? {}).map((filterName) => ({ filterName })) };
      case 'GetSourceFilter': return { filterEnabled: this.filters[String(d.sourceName)][String(d.filterName)] };
      case 'SetSourceFilterEnabled': this.filters[String(d.sourceName)][String(d.filterName)] = Boolean(d.filterEnabled); return {};
      case 'GetInputList': return { inputs: Object.entries(this.inputs).map(([inputName, i]) => ({ inputName, inputKind: i.kind, unversionedInputKind: i.kind })) };
      case 'GetInputMute': return { inputMuted: this.inputs[String(d.inputName)].muted };
      case 'SetInputMute': this.inputs[String(d.inputName)].muted = Boolean(d.inputMuted); return {};
      case 'GetInputVolume': return { inputVolumeMul: this.inputs[String(d.inputName)].volume };
      case 'SetInputVolume': this.inputs[String(d.inputName)].volume = Number(d.inputVolumeMul); return {};
      case 'GetInputSettings': return { inputSettings: { text: this.inputs[String(d.inputName)].text } };
      case 'SetInputSettings': this.inputs[String(d.inputName)].text = String((d.inputSettings as { text?: string }).text); return {};
      case 'TriggerMediaInputAction': return {};
      case 'SaveReplayBuffer': if (!this.replay) throw new Error('Replay buffer is not active.'); return {};
      default: return {};
    }
  }
}

function engine(over: Partial<ActionsDeps> = {}) {
  const obs = new FakeObs();
  const journal: string[] = [];
  const sent: Array<{ text: string; to: { twitch: boolean; youtube: boolean } }> = [];
  let stored: string | null = null;
  let live = true;
  const deps: ActionsDeps = {
    log: quietLogger().child('actions'),
    journal: (_l, _t, m) => journal.push(m),
    obs: () => obs,
    isLive: () => live,
    sendChat: async (text, to) => { sent.push({ text, to }); return { results: [{ platform: 'twitch', ok: true }] }; },
    playMedia: () => ({ ok: true }),
    load: () => stored,
    save: (j) => { stored = j; },
    ...over,
  };
  const a = new Actions(deps);
  cleanup.push(() => { void a.stopAll(); });
  return { a, obs, journal, sent, setLive: (v: boolean) => { live = v; }, stored: () => stored, deps };
}

const FLIP = [{ type: 'filter_on', source: 'Захват игры', filter: 'Переворот' }, { type: 'wait', seconds: 0.15 }];
const msg = (text: string, badges: string[] = [], user = 'zritel'): ChatMessage =>
  ({ id: Math.random().toString(36), platform: 'twitch', userId: user, user, color: '', badges, parts: [], text, ts: Date.now(), kind: 'msg' });

test('действие: шаги по порядку, в конце всё возвращается как было; журнал и история', async () => {
  const { a, obs, journal } = engine();
  const act = a.create({ name: 'Перевернуть', steps: [...FLIP, { type: 'hide', scene: 'Игра', source: 'Захват игры' }, { type: 'mute', source: 'Микрофон' }, { type: 'text', source: 'Ник', text: 'Спасибо, {user}!' }, { type: 'wait', seconds: 0.1 }] });
  const r = a.trigger(act.id, { source: 'reward', by: 'Вася', reward: 'Переворот' });
  assert.deepEqual(r, { ok: true, queued: false });
  await waitFor(() => obs.inputs['Ник'].text === 'Спасибо, Вася!');
  assert.equal(obs.filters['Захват игры']['Переворот'], true);
  assert.equal(obs.scenes['Игра'][0].enabled, false);
  assert.equal(obs.inputs['Микрофон'].muted, true);
  assert.equal(a.runsView()[0].state, 'running');
  await waitFor(() => !a.runsView().length, 3000);
  assert.equal(obs.filters['Захват игры']['Переворот'], false, 'фильтр выключен обратно');
  assert.equal(obs.scenes['Игра'][0].enabled, true, 'источник снова виден');
  assert.equal(obs.inputs['Микрофон'].muted, false);
  assert.equal(obs.inputs['Ник'].text, 'старый');
  assert.equal(a.historyView()[0].result, 'done');
  assert.ok(journal.some((m) => m === 'Действие «Перевернуть» (Вася)'), journal.join('\n'));
  assert.equal(a.busy, false);
});

test('действие: «Стоп — вернуть всё» посреди ожидания; без возврата — изменения остаются, у зрителей — до автовозврата', async () => {
  const { a, obs } = engine();
  const act = a.create({ name: 'Долго', steps: [{ type: 'filter_on', source: 'Захват игры', filter: 'Ч/б' }, { type: 'wait', seconds: 60 }] });
  a.trigger(act.id, { source: 'button', by: 'кнопка' });
  await waitFor(() => obs.filters['Захват игры']['Ч/б'] === true);
  assert.ok(a.runsView()[0].waitUntil! > Date.now() + 50_000);
  const n = await a.stopAll();
  assert.equal(n, 1);
  assert.equal(obs.filters['Захват игры']['Ч/б'], false);
  assert.equal(a.historyView()[0].result, 'stopped');

  // Без возврата: кнопка стримера — изменения остаются насовсем.
  const pause = a.create({ name: 'Перерыв', revert: false, steps: [{ type: 'scene', scene: 'Перерыв' }, { type: 'mute', source: 'Микрофон' }] });
  a.trigger(pause.id, { source: 'button', by: 'кнопка' });
  await waitFor(() => !a.runsView().length);
  assert.equal(obs.scene, 'Перерыв');
  assert.equal(obs.inputs['Микрофон'].muted, true);
  assert.equal(a.busy, false, 'кнопке стримера возвращать нечего');
  obs.scene = 'Игра'; obs.inputs['Микрофон'].muted = false;

  // Без возврата от зрителя: держится до автовозврата, «Стоп» возвращает сразу.
  const meme = a.create({ name: 'Мем навсегда', revert: false, steps: [{ type: 'show', scene: 'Игра', source: 'Мем' }] });
  a.trigger(meme.id, { source: 'command', by: 'zritel' });
  await waitFor(() => obs.scenes['Игра'][1].enabled === true && !a.runsView().length);
  assert.equal(a.busy, true, 'ждёт автовозврата через 10 минут');
  await a.stopAll();
  assert.equal(obs.scenes['Игра'][1].enabled, false);
});

test('действия зрителей — по очереди; «пропустить», «продлить», только в эфире, защищённая сцена', async () => {
  const { a, obs, setLive } = engine();
  const flip = a.create({ name: 'Флип', steps: FLIP });
  const meme = a.create({ name: 'Мем', busy: 'skip', steps: [{ type: 'show', scene: 'Игра', source: 'Мем' }, { type: 'wait', seconds: 0.15 }] });
  assert.equal(a.trigger(flip.id, { source: 'reward', by: 'A' }).ok, true);
  const second = a.trigger(meme.id, { source: 'reward', by: 'B' });
  assert.deepEqual(second, { ok: true, queued: true }, 'второе действие зрителя ждёт первое');
  assert.deepEqual(a.trigger(meme.id, { source: 'reward', by: 'C' }), { ok: false, error: 'Действие «Мем» уже идёт' });
  assert.equal(obs.scenes['Игра'][1].enabled, false, 'мем ещё не показан');
  await waitFor(() => obs.scenes['Игра'][1].enabled === true, 3000);
  assert.equal(obs.filters['Захват игры']['Переворот'], false, 'флип уже закончился и вернул фильтр');
  await waitFor(() => !a.runsView().length, 3000);

  // Продлить: повтор во время ожидания начинает ожидание заново.
  const ext = a.update(flip.id, { busy: 'extend', steps: [{ type: 'filter_on', source: 'Захват игры', filter: 'Переворот' }, { type: 'wait', seconds: 0.4 }] });
  a.trigger(ext.id, { source: 'reward', by: 'A' });
  await waitFor(() => a.runsView()[0]?.waitUntil !== null && a.runsView()[0]?.waitUntil !== undefined);
  const until1 = a.runsView()[0].waitUntil!;
  await delay(150);
  assert.deepEqual(a.trigger(ext.id, { source: 'reward', by: 'B' }), { ok: true, queued: false, extended: true });
  assert.ok(a.runsView()[0].waitUntil! > until1 + 100, 'ожидание продлено');
  assert.equal(a.runsView().length, 1, 'второй запуск не встал в очередь');
  await waitFor(() => !a.runsView().length, 3000);

  // Только в эфире: зрители — нет, кнопка и тест — да.
  setLive(false);
  assert.deepEqual(a.trigger(flip.id, { source: 'command', by: 'A' }), { ok: false, error: 'Действие «Флип» работает только в эфире' });
  assert.equal(a.trigger(flip.id, { source: 'test', by: 'тест' }).ok, true);
  await waitFor(() => !a.runsView().length, 3000);
  setLive(true);

  // Защищённая сцена: зритель не уводит с заставки, стример — может.
  a.setSafety({ protectedScenes: ['Скоро начнём'] });
  obs.scene = 'Скоро начнём';
  const sc = a.create({ name: 'Сцена', steps: [{ type: 'scene', scene: 'Перерыв' }] });
  a.trigger(sc.id, { source: 'reward', by: 'A' });
  await waitFor(() => !a.runsView().length);
  assert.equal(obs.scene, 'Скоро начнём');
  a.trigger(sc.id, { source: 'button', by: 'кнопка' });
  await waitFor(() => !a.runsView().length);
  assert.equal(obs.scene, 'Скоро начнём', 'возврат сцены после действия стримера');
  // Стример сам переключил сцену во время действия — бот не уводит его обратно.
  const sc2 = a.update(sc.id, { steps: [{ type: 'scene', scene: 'Перерыв' }, { type: 'wait', seconds: 0.15 }] });
  obs.scene = 'Игра';
  a.trigger(sc2.id, { source: 'button', by: 'кнопка' });
  await waitFor(() => obs.scene === 'Перерыв');
  obs.scene = 'Скоро начнём';
  await waitFor(() => !a.runsView().length);
  assert.equal(obs.scene, 'Скоро начнём');
});

test('два действия держат один фильтр: он вернётся, только когда закончатся оба', async () => {
  const { a, obs } = engine();
  const long = a.create({ name: 'Долгий', steps: [{ type: 'filter_on', source: 'Захват игры', filter: 'Переворот' }, { type: 'wait', seconds: 0.5 }] });
  const short = a.create({ name: 'Короткий', steps: [{ type: 'filter_on', source: 'Захват игры', filter: 'Переворот' }, { type: 'wait', seconds: 0.1 }] });
  a.trigger(long.id, { source: 'button', by: 'кнопка' });
  await waitFor(() => obs.filters['Захват игры']['Переворот']);
  a.trigger(short.id, { source: 'button', by: 'кнопка' });
  await waitFor(() => a.runsView().length === 1);
  assert.equal(obs.filters['Захват игры']['Переворот'], true, 'долгий ещё идёт');
  await waitFor(() => !a.runsView().length, 3000);
  assert.equal(obs.filters['Захват игры']['Переворот'], false);
});

test('команды в чате: права, перезарядка, текст зрителя; сообщение в чат и звук бота', async () => {
  const { a, obs, sent } = engine();
  const act = a.create({ name: 'Мем', commandOn: true, command: 'МЕМ', who: 'subs', cooldownSec: 60,
    steps: [{ type: 'chat', text: '{user} показал мем: {input}', to: 'all' }, { type: 'text', source: 'Ник', text: '{input}' }], revert: false });
  assert.equal(act.command, '!мем', 'команда — с «!» и строчными');
  a.onChat(msg('!мем котик', []));
  await delay(30);
  assert.equal(sent.length, 0, 'зритель без подписки — нет прав');
  a.onChat(msg('!мем котик', ['subscriber'], 'sub1'));
  await waitFor(() => sent.length === 1);
  assert.deepEqual(sent[0], { text: 'sub1 показал мем: котик', to: { twitch: true, youtube: true } });
  await waitFor(() => obs.inputs['Ник'].text === 'котик');
  a.onChat(msg('!мем ещё', ['subscriber'], 'sub2'));
  await delay(30);
  assert.equal(sent.length, 1, 'перезарядка 60 с');
  a.onChat(msg('!мем стример', ['broadcaster'], 'me'));
  await waitFor(() => sent.length === 2, 2000);
  a.onChat({ ...msg('!мем из истории', ['broadcaster']), history: true });
  a.onChat(msg('!другое', ['broadcaster']));
  await delay(30);
  assert.equal(sent.length, 2);
  assert.throws(() => a.create({ name: 'Дубль', commandOn: true, command: '!мем' }), /уже есть у другого действия/);

  assert.equal(allowed('vip', ['moderator']), true);
  assert.equal(allowed('vip', ['subscriber']), false);
  assert.equal(allowed('subs', ['member']), true, 'спонсор YouTube = подписчик');
  assert.equal(allowed('me', ['moderator']), false);

  // Звук бота и ошибки шагов.
  const played: string[] = [];
  const e2 = engine({ playMedia: (id) => { played.push(id); return id === 'ok' ? { ok: true } : { ok: false, error: 'Файл удалён из медиатеки' }; } });
  const snd = e2.a.create({ name: 'Звук', steps: [{ type: 'sound', mediaId: 'ok', percent: 50 }, { type: 'sound', mediaId: 'bad' }, { type: 'mute', source: 'Микрофон' }] });
  e2.a.trigger(snd.id, { source: 'button', by: 'кнопка' });
  await waitFor(() => !e2.a.runsView().length);
  assert.deepEqual(played, ['ok', 'bad']);
  assert.equal(e2.obs.inputs['Микрофон'].muted, false, 'после ошибки остальные шаги не выполняются');
  assert.match(e2.a.historyView()[0].message, /^шаг 2 «Звук бота»: Файл удалён из медиатеки$/);
  // Буфер повтора не запущен — понятная ошибка.
  const rep = e2.a.create({ name: 'Повтор', steps: [{ type: 'replay' }] });
  e2.a.trigger(rep.id, { source: 'button', by: 'кнопка' });
  await waitFor(() => e2.a.historyView()[0].name === 'Повтор');
  assert.match(e2.a.historyView()[0].message, /Буфер повтора/);
});

test('проверка действий: шаги, название, команда; хранение и награда', () => {
  assert.throws(() => cleanStep({ type: 'boom' }), /Неизвестный шаг/);
  assert.throws(() => cleanStep({ type: 'show', scene: 'Игра' }), /Шаг «Показать источник»: выберите источник/);
  assert.throws(() => cleanStep({ type: 'chat', text: '!ban всех' }), /не может начинаться с «!»/);
  assert.deepEqual(cleanStep({ type: 'wait', seconds: 5000 }), { type: 'wait', seconds: 600 });
  assert.deepEqual(cleanStep({ type: 'volume', source: 'Микрофон', percent: 140, extra: 1 }), { type: 'volume', source: 'Микрофон', percent: 100 });
  assert.equal(cleanStep({ type: 'text', source: 'Ник', text: 'a\u0000b' }).text, 'a b');

  const e = engine();
  assert.throws(() => e.a.create({ name: 'X', commandOn: true, command: '' }), /Введите команду/);
  const x = e.a.create({ name: '  Флип  ', steps: FLIP });
  assert.equal(x.name, 'Флип');
  assert.throws(() => e.a.update(x.id, { name: '' }), /Введите название/);
  assert.throws(() => e.a.update(x.id, { steps: new Array(21).fill({ type: 'replay' }) }), /Шагов не больше 20/);
  e.a.setRewardAction('rw1', x.id, 'now');
  assert.deepEqual(e.a.forReward('rw1'), { id: x.id, when: 'now', name: 'Флип' });
  const y = e.a.create({ name: 'Другое' });
  e.a.setRewardAction('rw1', y.id);
  assert.equal(e.a.get(x.id)!.rewardId, '', 'у награды одно действие');
  e.a.update(y.id, { enabled: false });
  assert.equal(e.a.forReward('rw1'), null, 'выключенное действие награда не запускает');
  assert.deepEqual(e.a.trigger(y.id, { source: 'button', by: 'кнопка' }), { ok: false, error: 'Действие «Другое» выключено' });
  // Сохранилось и загружается заново.
  const again = new Actions({ ...e.deps, load: () => e.stored() });
  assert.equal(again.all().length, 2);
  assert.equal(again.get(x.id)!.steps.length, 2);
  assert.equal(again.needsObs(), true);
  // Нет связи с OBS — понятная ошибка сразу (у награды бота баллы вернутся).
  e.obs.state = 'connecting';
  assert.deepEqual(e.a.trigger(x.id, { source: 'reward', by: 'A' }), { ok: false, error: 'Нет связи с OBS' });
  const noObs = engine({ obs: () => null });
  const z = noObs.a.create({ name: 'Z', steps: FLIP });
  assert.deepEqual(noObs.a.trigger(z.id, { source: 'button', by: 'кнопка' }), { ok: false, error: 'Действия в OBS работают только с OBS Studio' });
});

test('перевернуть или отразить источник: центр остаётся на месте, в конце — как было', async () => {
  const full = { positionX: 0, positionY: 0, rotation: 0, scaleX: 1, scaleY: 1, alignment: 5, sourceWidth: 1920, sourceHeight: 1080, boundsType: 'OBS_BOUNDS_NONE' };
  assert.deepEqual(flipTransform(full, 'flip'), { positionX: 1920, positionY: 1080, rotation: 180, scaleX: 1, scaleY: 1 });
  assert.deepEqual(flipTransform(full, 'mirror_h'), { positionX: 1920, positionY: 0, rotation: 0, scaleX: -1, scaleY: 1 }, 'как «Отразить по горизонтали» в OBS');
  assert.deepEqual(flipTransform(full, 'mirror_v'), { positionX: 0, positionY: 1080, rotation: 0, scaleX: 1, scaleY: -1 });
  // Вебка 640×360 в масштабе 0,5, привязка по центру — позиция не меняется.
  const cam = { positionX: 1700, positionY: 900, rotation: 0, scaleX: 0.5, scaleY: 0.5, alignment: 0, sourceWidth: 640, sourceHeight: 360 };
  assert.deepEqual(flipTransform(cam, 'flip'), { positionX: 1700, positionY: 900, rotation: 180, scaleX: 0.5, scaleY: 0.5 });
  // Рамка (bounds): размер — у рамки, отражение не сдвигает её.
  const bnd = { positionX: 100, positionY: 50, rotation: 0, scaleX: 1, scaleY: 1, alignment: 5, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsWidth: 800, boundsHeight: 600 };
  assert.deepEqual(flipTransform(bnd, 'flip'), { positionX: 900, positionY: 650, rotation: 180, scaleX: 1, scaleY: 1 });
  assert.deepEqual(flipTransform(bnd, 'mirror_h'), { positionX: 100, positionY: 50, rotation: 0, scaleX: -1, scaleY: 1 });
  // Дважды вверх ногами — снова как было.
  const twice = flipTransform({ ...full, ...flipTransform(full, 'flip') }, 'flip');
  assert.deepEqual(twice, { positionX: 0, positionY: 0, rotation: 0, scaleX: 1, scaleY: 1 });

  assert.deepEqual(cleanStep({ type: 'transform', scene: 'Игра', source: 'Захват игры', mode: 'boom' }), { type: 'transform', scene: 'Игра', source: 'Захват игры', mode: 'flip' });
  assert.throws(() => cleanStep({ type: 'transform', scene: 'Игра' }), /выберите источник/);
  const { a, obs } = engine();
  const act = a.create({ name: 'Перевернуть экран', steps: [{ type: 'transform', scene: 'Игра', source: 'Захват игры', mode: 'flip' }, { type: 'wait', seconds: 0.15 }] });
  a.trigger(act.id, { source: 'reward', by: 'A' });
  await waitFor(() => obs.xf[2].rotation === 180);
  assert.equal(obs.xf[2].positionX, 1920);
  await waitFor(() => !a.runsView().length, 3000);
  assert.equal(obs.xf[2].rotation, 0);
  assert.equal(obs.xf[2].positionX, 0);
  assert.equal(obs.xf[2].positionY, 0);
});

test('список сцен, источников и фильтров OBS — как в OBS (сверху вниз)', async () => {
  const inv = await obsInventory(new FakeObs());
  assert.deepEqual(inv.scenes.map((s) => s.name), ['Скоро начнём', 'Игра', 'Перерыв']);
  assert.deepEqual(inv.scenes[1].items.map((i) => i.source), ['Захват игры', 'Мем']);
  assert.deepEqual(inv.filters, { 'Захват игры': ['Переворот', 'Ч/б'] });
  assert.equal(inv.inputs.find((i) => i.name === 'Ник')!.text, true);
  assert.equal(inv.inputs.find((i) => i.name === 'Микрофон')!.audio, true);
});

// ---------------------------------------------------------------------------------------------
// Вместе с ботом: OBS WebSocket (мок), награды, API, док
// ---------------------------------------------------------------------------------------------

async function mockObsServer(fake: FakeObs) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.5.0', rpcVersion: 1 } }));
    ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as { op: number; d: Record<string, unknown> };
      if (m.op === 1) { ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } })); return; }
      if (m.op !== 6) return;
      const type = String(m.d.requestType);
      fake.request(type, (m.d.requestData ?? {}) as Record<string, unknown>).then(
        (data) => ws.send(JSON.stringify({ op: 7, d: { requestType: type, requestId: m.d.requestId, requestStatus: { result: true, code: 100 }, responseData: data } })),
        (e: Error) => ws.send(JSON.stringify({ op: 7, d: { requestType: type, requestId: m.d.requestId, requestStatus: { result: false, code: 600, comment: e.message } } })),
      );
    });
  });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  const port = (wss.address() as AddressInfo).port;
  cleanup.push(() => { for (const c of wss.clients) c.terminate(); return new Promise((r) => wss.close(() => r(undefined))); });
  return port;
}

async function startApp(obsPort: number) {
  const dir = tmpDir();
  const twitch = standardTwitch();
  const app = new App({
    paths: makePaths(dir), logger: quietLogger(), store: new MemoryStore(), port: 0, fetchFn: twitch.fetch as typeof fetch,
    idBase: 'https://id.test', helixBase: 'https://api.test/helix', eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true, obsPollMs: 200,
  });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  app.db.updateSettings({ streamApp: 'obs', obsWsPort: obsPort, obsConfigDir: dir });
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });
  return { app, port: app.port };
}

const api = (port: number, method: string, p: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, j: await r.json() as Record<string, any> })); // eslint-disable-line @typescript-eslint/no-explicit-any

test('бот: страница «Действия» подключает OBS, награда без звука запускает действие, кнопка в доке, возврат при остановке бота', async () => {
  const fake = new FakeObs();
  const obsPort = await mockObsServer(fake);
  const { app, port } = await startApp(obsPort);
  assert.equal(app.stats.obs.state, 'off', 'действий нет — к OBS не подключаемся');

  // Страница «Действия» открыта — бот подключается к OBS и отдаёт списки.
  await api(port, 'GET', '/api/actions/obs');
  await waitFor(() => app.stats.obs.state === 'ok', 5000);
  const inv = await api(port, 'GET', '/api/actions/obs');
  assert.equal(inv.j.ok, true);
  assert.deepEqual(inv.j.inventory.scenes.map((s: { name: string }) => s.name), ['Скоро начнём', 'Игра', 'Перерыв']);

  // Действие и награда без медиафайла.
  const created = await api(port, 'POST', '/api/actions', { name: 'Флип', steps: [{ type: 'filter_on', source: 'Захват игры', filter: 'Переворот' }, { type: 'wait', seconds: 0.3 }] });
  assert.equal(created.status, 200, JSON.stringify(created.j));
  const bad = await api(port, 'POST', `/api/actions/${created.j.id}`, { steps: [{ type: 'scene' }] });
  assert.equal(bad.status, 400);
  assert.match(bad.j.error, /выберите сцену/);
  const rw = await api(port, 'POST', '/api/rewards/local', { title: 'Переверни экран' });
  await api(port, 'POST', `/api/rewards/${rw.j.id}`, { bot_enabled: true });
  assert.equal((await api(port, 'POST', `/api/rewards/${rw.j.id}/action`, { actionId: created.j.id, when: 'after' })).status, 200);
  const state = await api(port, 'GET', '/api/state');
  assert.equal(state.j.actions.list[0].rewardId, rw.j.id);

  // Тест награды: звука нет — только действие.
  assert.equal((await api(port, 'POST', `/api/rewards/${rw.j.id}/test`)).status, 200);
  await waitFor(() => fake.filters['Захват игры']['Переворот'] === true, 3000);
  await waitFor(() => fake.filters['Захват игры']['Переворот'] === false, 3000);

  // Погашение зрителем вне эфира: действие только в эфире → ошибка, баллы (у наград бота) возвращаются.
  const sim = await api(port, 'POST', `/api/rewards/${rw.j.id}/simulate`, { user: 'viewer' });
  assert.equal(sim.j.result, 'failed');
  await api(port, 'POST', `/api/actions/${created.j.id}`, { onlyLive: false });
  app.db.updateSettings({ mode: 'observe' });
  const observed = await api(port, 'POST', `/api/rewards/${rw.j.id}/simulate`, { user: 'viewer' });
  assert.equal(observed.j.result, 'observed');
  assert.equal(app.actions.runsView().length, 0);
  app.db.updateSettings({ mode: 'active' });
  const sim2 = await api(port, 'POST', `/api/rewards/${rw.j.id}/simulate`, { user: 'viewer2' });
  assert.equal(sim2.j.result, 'queued');
  await waitFor(() => fake.filters['Захват игры']['Переворот'] === true, 3000);
  assert.equal(app.actions.runsView()[0].by, 'viewer2');

  // Кнопка в доке: в данных статистики.
  const payload = app.statsPayload() as { actions: { buttons: Array<{ id: string; name: string }>; runs: unknown[] } };
  assert.deepEqual(payload.actions.buttons, [{ id: created.j.id, name: 'Флип', color: 'violet' }]);
  assert.equal(payload.actions.runs.length, 1);

  // Кнопка (без Twitch, сразу) и «Стоп — вернуть всё».
  await waitFor(() => !app.actions.runsView().length, 3000);
  const long = await api(port, 'POST', '/api/actions', { name: 'Мем', steps: [{ type: 'show', scene: 'Игра', source: 'Мем' }, { type: 'wait', seconds: 30 }] });
  assert.equal((await api(port, 'POST', `/api/actions/${long.j.id}/run`)).status, 200);
  await waitFor(() => fake.scenes['Игра'][1].enabled === true, 3000);
  const stop = await api(port, 'POST', '/api/action-runs/stop-all');
  assert.equal(stop.j.stopped, 1);
  assert.equal(fake.scenes['Игра'][1].enabled, false);

  // Бот закрывается посреди действия — возвращает всё перед выходом.
  await api(port, 'POST', `/api/actions/${long.j.id}/run`);
  await waitFor(() => fake.scenes['Игра'][1].enabled === true, 3000);
  await app.stop();
  assert.equal(fake.scenes['Игра'][1].enabled, false, 'вернули при остановке бота');
});

test('бот: Streamlabs Desktop — действия OBS не запускаются, понятная ошибка (и по-английски)', async () => {
  const fake = new FakeObs();
  const obsPort = await mockObsServer(fake);
  const { app, port } = await startApp(obsPort);
  app.db.updateSettings({ streamApp: 'streamlabs' });
  const inv = await api(port, 'GET', '/api/actions/obs');
  assert.deepEqual(inv.j, { ok: false, error: 'Действия в OBS работают только с OBS Studio' });
  const a = await api(port, 'POST', '/api/actions', { name: 'Флип', steps: FLIP });
  const r = await api(port, 'POST', `/api/actions/${a.j.id}/run`);
  assert.equal(r.status, 400);
  assert.equal(r.j.error, 'Действия в OBS работают только с OBS Studio');
  // Английский язык панели — ошибка по-английски.
  app.db.updateSettings({ language: 'en' });
  const en = await api(port, 'POST', `/api/actions/${a.j.id}/run`);
  assert.equal(en.j.error, 'OBS actions work only with OBS Studio');
});
