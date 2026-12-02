import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { App } from '../src/app.ts';
import { makePaths } from '../src/config.ts';
import { MemoryStore } from '../src/secure-store.ts';
import { createServer } from '../src/server/http.ts';
import { Moments, cleanConfig, cleanShortOptions, topWord, DEFAULT_CFG, type MomentsDeps } from '../src/moments.ts';
import { Ffmpeg, shortFilter, shortArgs, parseDuration, wrapSubtitle, type ShortOptions } from '../src/ffmpeg.ts';
import { Whisper, parseWhisperJson } from '../src/whisper.ts';
import type { ObsLike } from '../src/actions.ts';
import type { ChatMessage } from '../src/chat.ts';
import type { Transport } from '../src/net/safe-download.ts';
import { readZip } from '../src/net/zip.ts';
import { standardTwitch, quietLogger, log, tmpDir, waitFor, delay } from './helpers.ts';

// 2.3.0: моменты стрима (чат, рейд, донаты, награды, кнопка), видео из буфера повтора OBS, метка, клип, шортсы.

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanup.length) { try { await cleanup.pop()!(); } catch { /* */ } } });

/** OBS с буфером повтора: SaveReplayBuffer создаёт файл в папке. */
class ReplayObs implements ObsLike {
  state = 'ok';
  active = true;
  last = '';
  saves = 0;
  started = 0;
  dir: string;
  constructor(dir: string) { this.dir = dir; }
  async request(type: string): Promise<Record<string, unknown>> {
    if (this.state !== 'ok') throw new Error('Нет связи с OBS');
    switch (type) {
      case 'GetReplayBufferStatus': return { outputActive: this.active };
      case 'StartReplayBuffer': this.active = true; this.started++; return {};
      case 'GetLastReplayBufferReplay': if (!this.last) throw new Error('no replay'); return { savedReplayPath: this.last };
      case 'SaveReplayBuffer': {
        if (!this.active) throw new Error('Replay buffer is not active.');
        this.saves++;
        const f = path.join(this.dir, `Replay ${this.saves}.mkv`);
        fs.writeFileSync(f, 'video');
        setTimeout(() => { this.last = f; }, 50);
        return {};
      }
    }
    return {};
  }
}

function setup(over: Partial<MomentsDeps> = {}) {
  const dir = tmpDir();
  const obs = new ReplayObs(dir);
  let now = Date.UTC(2026, 10, 22, 19, 0, 0);
  let live = true;
  let stored: string | null = null;
  const journal: string[] = [];
  const markers: string[] = [];
  let clips = 0;
  const deps: MomentsDeps = {
    log, journal: (_l, _t, m) => journal.push(m), dataDir: dir,
    load: () => stored, save: (j) => { stored = j; },
    isLive: () => live, stream: () => (live ? { id: 's1', startedAt: Date.UTC(2026, 10, 22, 18, 0, 0) } : null),
    obs: () => obs,
    marker: async (d) => { markers.push(d); return 3600; },
    clip: async () => { clips++; return { id: 'Clip1', url: 'https://clips.twitch.tv/Clip1' }; },
    channel: () => 'streamer',
    ffmpeg: new Ffmpeg({ dir: path.join(dir, 'ffmpeg'), log, pathDirs: [] }),
    saveDelayMs: 0, replayWaitMs: 2000,
    now: () => now,
    ...over,
  };
  const m = new Moments(deps);
  return { m, obs, dir, journal, markers, clips: () => clips, tick: (ms: number) => { now += ms; }, setLive: (v: boolean) => { live = v; }, stored: () => stored, deps };
}

const chat = (text: string, over: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id: crypto.randomUUID(), platform: 'twitch', userId: 'u', user: 'zritel', color: '', badges: [], parts: [], text, ts: Date.now(), kind: 'msg', ...over });

test('момент кнопкой: видео из буфера повтора OBS, метка в записи, секунда стрима; без буфера — понятная причина', async () => {
  const s = setup();
  const mo = s.m.mark('manual', '', '');
  assert.equal(mo.offset, 3600, 'час от начала стрима');
  assert.equal(mo.videoState, 'pending');
  await waitFor(() => s.m.get(mo.id)!.videoState !== 'pending', 3000);
  const saved = s.m.get(mo.id)!;
  assert.equal(saved.videoState, 'ok');
  assert.equal(saved.video, path.join(s.dir, 'Replay 1.mkv'));
  assert.equal(saved.marker, true);
  assert.deepEqual(s.markers, ['вручную']);
  assert.equal(saved.clipUrl, '', 'клип по умолчанию выключен');
  assert.ok(s.journal.includes('Момент: вручную'));

  // Клип включён.
  s.m.setConfig({ clip: true });
  const c = s.m.mark('command', 'вот это поворот', 'Lisa_mod');
  await waitFor(() => s.m.get(c.id)!.videoState === 'ok', 3000);
  assert.equal(s.m.get(c.id)!.clipUrl, 'https://clips.twitch.tv/Clip1');
  assert.deepEqual(s.markers[1], 'команда !момент: вот это поворот');

  // Буфер повтора выключен — момент есть, видео нет, причина понятна.
  s.obs.active = false;
  const n = s.m.mark('manual', '', '');
  await waitFor(() => s.m.get(n.id)!.videoState === 'error', 3000);
  assert.match(s.m.get(n.id)!.note, /В OBS не включён буфер повтора/);
  // Нет связи с OBS — сразу.
  s.obs.state = 'connecting';
  assert.equal(s.m.mark('manual', '', '').note, 'Нет связи с OBS — видео не сохранено');
  // Кнопка выключена в настройках.
  s.m.setConfig({ manual: false });
  assert.throws(() => s.m.mark('manual', '', ''), /выключена/);
  // Сохранилось и загружается заново.
  const again = new Moments({ ...s.deps, load: () => s.stored() });
  assert.equal(again.all().length, 4);
  assert.equal(again.config().clip, true);
});

test('всплеск чата: в несколько раз быстрее обычного, самое частое слово; не чаще раза в 2 минуты; вне эфира — нет', async () => {
  const s = setup();
  // Обычный чат: сообщение раз в 10 секунд, 5 минут.
  for (let i = 0; i < 30; i++) { s.m.onChat(chat(`привет ${i}`)); s.tick(10_000); }
  assert.equal(s.m.all().length, 0);
  // Волна: 20 сообщений за 15 секунд.
  for (let i = 0; i < 20; i++) { s.m.onChat(chat(i % 2 ? 'КЕК ахаха' : 'кек')); s.tick(750); }
  await delay(20);
  const list = s.m.all();
  assert.equal(list.length, 1, 'один момент на всю волну');
  assert.equal(list[0].reason, 'chat');
  assert.match(list[0].detail, /^×\d+ · «кек»$/);
  // Через минуту — ещё волна: слишком рано.
  s.tick(60_000);
  for (let i = 0; i < 20; i++) { s.m.onChat(chat('ору')); s.tick(500); }
  assert.equal(s.m.all().length, 1);
  // Команды других ботов и сообщения из истории всплеском не считаются.
  assert.equal(topWord(['да да да', 'да нет', 'нет']), 'да');

  // Вне эфира всплеск не отмечается.
  const off = setup();
  off.setLive(false);
  for (let i = 0; i < 30; i++) { off.m.onChat(chat('a')); off.tick(10_000); }
  for (let i = 0; i < 20; i++) { off.m.onChat(chat('b')); off.tick(500); }
  assert.equal(off.m.all().length, 0);
});

test('рейд, донаты, подарочные подписки, награды, команда !момент — по настройкам и правам', async () => {
  const s = setup();
  s.m.setConfig({ gapMin: 0, rewardIds: ['rw1'] });
  s.m.onEvent('channel.raid', { from_broadcaster_user_name: 'GoodGamer', viewers: 5 });
  assert.equal(s.m.all().length, 0, 'рейд меньше 10 зрителей');
  s.m.onEvent('channel.raid', { from_broadcaster_user_name: 'GoodGamer', viewers: 120 });
  s.m.onChat(chat('Cheer100', { kind: 'paid', amount: '100 bits' }));
  s.m.onChat(chat('Cheer1000 ура', { kind: 'paid', amount: '1000 bits', user: 'bitsman' }));
  s.m.onChat(chat('С днём рождения!', { kind: 'paid', amount: 'RUB 50.00', platform: 'youtube', user: 'Masha_play' }));
  s.m.onEvent('channel.subscription.gift', { total: 2, user_name: 'Gifter' });
  s.m.onEvent('channel.subscription.gift', { total: 10, user_name: 'Gifter' });
  s.m.onRedemption('rw2', 'Другая', 'A');
  s.m.onRedemption('rw1', 'Переверни экран', 'zritel_42');
  s.m.onChat(chat('!момент вот это да'));
  s.m.onChat(chat('!момент смотрите', { badges: ['moderator'], user: 'Lisa_mod' }));
  s.m.onChat(chat('!clip', { badges: ['broadcaster'], user: 'streamer' }));
  await delay(30);
  const got = s.m.all().reverse().map((x) => [x.reason, x.detail, x.by]);
  assert.deepEqual(got, [
    ['raid', 'GoodGamer · 120', 'GoodGamer'],
    ['paid', 'Twitch · 1000 bits · «Cheer1000 ура»', 'bitsman'],
    ['paid', 'YouTube · RUB 50.00 · «С днём рождения!»', 'Masha_play'],
    ['gift', '10', 'Gifter'],
    ['reward', 'Переверни экран', 'zritel_42'],
    ['command', 'смотрите', 'Lisa_mod'],
    ['command', '', 'streamer'],
  ]);
  // Выключенные виды не отмечаются.
  s.m.setConfig({ raid: false, paid: false, rewards: false });
  s.m.onEvent('channel.raid', { from_broadcaster_user_name: 'X', viewers: 500 });
  s.m.onChat(chat('Cheer5000', { kind: 'paid', amount: '5000 bits' }));
  s.m.onRedemption('rw1', 'Переверни экран', 'B');
  assert.equal(s.m.all().length, 7);
});

test('настройки моментов и шортса проверяются; буфер повтора включается в начале эфира; удаление и старые моменты', async () => {
  const c = cleanConfig({ chatFactor: 5, raidMin: -3, layout: 'boom', cam: { x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, gapMin: 1000, video: 0 }, DEFAULT_CFG);
  assert.equal(c.chatFactor, 4);
  assert.equal(c.raidMin, 1);
  assert.equal(c.layout, 'split');
  assert.deepEqual(c.cam, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, 'рамка вебки не выходит за кадр');
  assert.equal(c.gapMin, 60);
  assert.equal(c.video, false);
  assert.throws(() => cleanConfig({ rewardIds: 'x' }, DEFAULT_CFG), /Неверный список наград/);
  const o = cleanShortOptions({ start: 40, end: 30, title: 'Нас 120!\u0000', tag: true }, DEFAULT_CFG, 45, 'streamer');
  assert.deepEqual(o, { subs: [], layout: 'split', start: 40, end: 41, title: 'Нас 120!', sub: '', tag: 'twitch.tv/streamer', cam: DEFAULT_CFG.cam });
  assert.equal(cleanShortOptions({ tag: true }, DEFAULT_CFG, 45, '').tag, '', 'без входа в Twitch ника нет');
  assert.equal(cleanShortOptions({}, DEFAULT_CFG, 45, 'x').start, 10, 'по умолчанию — 30 с ближе к концу');

  const s = setup();
  s.obs.active = false;
  await s.m.ensureReplay();
  assert.equal(s.obs.started, 1);
  await s.m.ensureReplay();
  assert.equal(s.obs.started, 1, 'уже включён — второй раз не включаем');
  assert.deepEqual(await s.m.replayStatus(), { ok: true, active: true, error: '' });

  const mo = s.m.mark('manual', '', '');
  await waitFor(() => s.m.get(mo.id)!.videoState === 'ok', 3000);
  const file = s.m.get(mo.id)!.video;
  assert.ok(fs.existsSync(file));
  assert.equal(s.m.remove(mo.id, true), true);
  assert.equal(fs.existsSync(file), false, 'видео удалено вместе с моментом');
  // Старые моменты — через keepDays.
  const old = s.m.mark('manual', '', '');
  await waitFor(() => s.m.get(old.id)!.videoState === 'ok', 3000);
  s.tick(15 * 86_400_000);
  assert.equal(s.m.cleanup(), 1);
  assert.equal(s.m.all().length, 0);
  // Шортс без ffmpeg — понятная ошибка.
  const x = s.m.mark('manual', '', '');
  await waitFor(() => s.m.get(x.id)!.videoState === 'ok', 3000);
  assert.throws(() => s.m.make(x.id, {}), /Не установлен ffmpeg/);
  assert.throws(() => s.m.make('nope', {}), /Момент не найден/);
});

test('шортс: граф фильтров ffmpeg для каждой раскладки, текст из файлов, предпросмотр; длительность из вывода ffmpeg', () => {
  const o: ShortOptions = { layout: 'split', start: 8, end: 42, title: 'Нас 120!', sub: 'GoodGamer', tag: 'twitch.tv/streamer', cam: { x: 0.72, y: 0.68, w: 0.26, h: 0.3 }, subs: [] };
  const split = shortFilter(o, true);
  assert.match(split, /crop=w=iw\*0\.26:h=ih\*0\.3:x=iw\*0\.72:y=ih\*0\.68,scale=1080:768/);
  assert.match(split, /\[cam\]\[game\]vstack=inputs=2/);
  assert.match(split, /drawtext=fontfile=font\.ttf:textfile=title\.txt/);
  assert.match(split, /textfile=sub\.txt/);
  assert.match(split, /textfile=tag\.txt/);
  assert.ok(split.endsWith('[v]'));
  assert.doesNotMatch(split, /Нас 120/, 'текст — только из файла, без экранирования');
  assert.match(shortFilter({ ...o, layout: 'blur' }, true), /boxblur/);
  assert.match(shortFilter({ ...o, layout: 'full' }, true), /crop=w=ih\*9\/16:h=ih,scale=1080:1920/);
  assert.match(shortFilter({ ...o, layout: 'cam' }, false), /^\[0:v\]crop=w=iw\*0\.26.*,setsar=1\[v0\];\[v0\]null\[v\]$/);
  assert.match(shortFilter({ ...o, title: '', sub: '', tag: '' }, true), /\[v0\]null\[v\]$/);
  const args = shortArgs('C:\\Видео\\Replay.mkv', o, 'out.mp4', true);
  assert.deepEqual(args.slice(0, 6), ['-y', '-ss', '8', '-t', '34', '-i']);
  assert.ok(args.includes('libx264') && args.includes('+faststart') && args.includes('0:a?'));
  const pv = shortArgs('in.mkv', o, 'p.jpg', true, true);
  assert.deepEqual(pv.slice(0, 3), ['-y', '-ss', '25']);
  assert.ok(pv.includes('-frames:v') && pv[pv.indexOf('-filter_complex') + 1].includes('scale=540:960'));
  assert.equal(parseDuration('Input #0, matroska\n  Duration: 00:00:45.03, start: 0.000000'), 45);
  assert.equal(parseDuration('нет'), 0);
});

/** ZIP без сжатия (как в test/piper.test.ts). */
function makeZip(files: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = []; const cens: Buffer[] = []; let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8'); const crc = zlib.crc32(data);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(0x800, 6);
    loc.writeUInt32LE(crc, 14); loc.writeUInt32LE(data.length, 18); loc.writeUInt32LE(data.length, 22); loc.writeUInt16LE(nameBuf.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x800, 8);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(offset, 42);
    locals.push(loc, nameBuf, data); cens.push(cen, nameBuf); offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(cens); const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

test('ffmpeg: установка с проверкой SHA-256, из архива — только ffmpeg.exe; подменённый архив не ставится; ffmpeg из PATH', async () => {
  const entry = 'ffmpeg-x/bin/ffmpeg.exe';
  const zip = makeZip({ [entry]: Buffer.from('MZ ffmpeg'), 'ffmpeg-x/bin/ffplay.exe': Buffer.from('MZ ffplay'), 'ffmpeg-x/doc/readme.txt': Buffer.from('doc') });
  assert.deepEqual(readZip(zip, { want: (n) => n === entry }).map((e) => e.name), [entry], 'остальное не распаковывается');
  let body = zip;
  const transport: Transport = async () => ({ status: 200, headers: {}, body: Readable.from([body]) });
  const dir = tmpDir();
  const sha = crypto.createHash('sha256').update(zip).digest('hex');
  const ff = new Ffmpeg({ dir: path.join(dir, 'ff'), log, transport, pathDirs: [], zip: { url: 'https://github.com/x/ff.zip', sha256: sha, size: zip.length, entry } });
  assert.equal(ff.status().installed, false);
  ff.install();
  await ff.idle();
  assert.equal(ff.status().error, '');
  assert.equal(ff.status().installed, true);
  assert.equal(ff.status().source, 'bot');
  assert.equal(fs.readFileSync(ff.exe().file, 'utf8'), 'MZ ffmpeg');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'ff')), [process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg']);
  ff.remove();
  assert.equal(ff.status().installed, false);
  body = Buffer.concat([zip, Buffer.from('x')]).subarray(0, zip.length);
  body = Buffer.from(zip); body[40] ^= 1;
  ff.install();
  await ff.idle();
  assert.match(ff.status().error, /не совпадает с ожидаемым/);
  assert.equal(ff.status().installed, false);
  // Уже установлен в системе — находится в PATH.
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'), 'x');
  const sys = new Ffmpeg({ dir: path.join(dir, 'none'), log, pathDirs: [path.join(dir, 'nope'), bin] });
  assert.deepEqual(sys.status().source, 'path');
});

test('субтитры: результат распознавания, перенос строк, время от начала шортса, drawtext по времени, кадр-превью', () => {
  const json = JSON.stringify({ transcription: [
    { offsets: { from: 0, to: 1200 }, text: ' [Музыка]' },
    { offsets: { from: 1200, to: 3400 }, text: ' Ну всё, нас 120 человек!' },
    { offsets: { from: 3400, to: 5000 }, text: ' (смех) Спасибо за рейд' },
    { offsets: { from: 5000, to: 5000 }, text: ' пусто' },
  ] });
  assert.deepEqual(parseWhisperJson(json), [{ from: 1.2, to: 3.4, text: 'Ну всё, нас 120 человек!' }, { from: 3.4, to: 5, text: 'Спасибо за рейд' }]);
  assert.equal(wrapSubtitle('Ну всё, нас сто двадцать человек, спасибо за рейд!'), 'Ну всё, нас сто двадцать\nчеловек, спасибо за\nрейд!');
  assert.equal(wrapSubtitle('раз два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать', 10).split('\n').length, 3, 'не больше трёх строк');

  // Время субтитров — от начала видео момента → от начала шортса; вне куска — отбрасываются.
  const o = cleanShortOptions({ start: 10, end: 20, subs: [{ from: 5, to: 9, text: 'до' }, { from: 9, to: 12, text: 'край' }, { from: 15, to: 16.5, text: 'Привет!' }, { from: 19, to: 25, text: 'конец' }, { from: 16, to: 17, text: '  ' }] }, DEFAULT_CFG, 45, '');
  assert.deepEqual(o.subs, [{ from: 0, to: 2, text: 'край' }, { from: 5, to: 6.5, text: 'Привет!' }, { from: 9, to: 10, text: 'конец' }]);
  assert.throws(() => cleanShortOptions({ subs: 'x' }, DEFAULT_CFG, 45, ''), /Неверный список субтитров/);
  const f = shortFilter(o, true);
  assert.match(f, /textfile=s0\.txt:fontsize=60.*text_align=center.*enable='between\(t,0,2\)'/);
  assert.match(f, /textfile=s2\.txt.*enable='between\(t,9,10\)'/);
  const pv = shortFilter(o, true, true);
  assert.match(pv, /textfile=s1\.txt/, 'на кадре-превью (середина куска, 5 с) — субтитр, который идёт в этот момент');
  assert.doesNotMatch(pv, /enable=/);
  assert.doesNotMatch(shortFilter(o, false), /textfile=s0/, 'без шрифта текста нет');
});

test('распознавание речи: установка с проверкой SHA-256, из архива — только программа и библиотеки; модель — с зеркала, если основной сайт недоступен', async () => {
  const zip = makeZip({
    'Release/whisper-cli.exe': Buffer.from('MZ cli'), 'Release/whisper.dll': Buffer.from('dll'), 'Release/ggml.dll': Buffer.from('g'),
    'Release/ggml-base.dll': Buffer.from('gb'), 'Release/ggml-cpu-haswell.dll': Buffer.from('h'), 'Release/SDL2.dll': Buffer.from('sdl'),
    'Release/wchess.exe': Buffer.from('chess'), 'Release/llama.dll': Buffer.from('llama'),
  });
  const model = Buffer.from('fake whisper model');
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
  const asked: string[] = [];
  let mainDown = true;
  const transport: Transport = async (url) => {
    asked.push(url.href);
    if (url.href === 'https://github.com/w/whisper.zip') return { status: 200, headers: {}, body: Readable.from([zip]) };
    if (url.host === 'huggingface.co' && mainDown) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    if (url.pathname.endsWith('/model.bin')) return { status: 200, headers: {}, body: Readable.from([model]) };
    return { status: 404, headers: {}, body: Readable.from([]) };
  };
  const dir = tmpDir();
  const w = new Whisper({ dir, log, transport,
    zip: { url: 'https://github.com/w/whisper.zip', sha256: sha(zip), size: zip.length },
    model: { name: 'model.bin', urls: ['https://huggingface.co/m/model.bin', 'https://hf-mirror.com/m/model.bin'], sha256: sha(model), size: model.length } });
  await assert.rejects(w.transcribe('a.wav', 'ru'), /Не установлено распознавание речи/);
  w.install();
  await w.idle();
  assert.equal(w.status().error, '');
  assert.equal(w.status().installed, true);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'bin')).sort(), ['ggml-base.dll', 'ggml-cpu-haswell.dll', 'ggml.dll', 'whisper-cli.exe', 'whisper.dll']);
  assert.ok(asked.includes('https://hf-mirror.com/m/model.bin'), 'модель — с зеркала');
  w.remove();
  assert.equal(w.status().installed, false);
  // Подменённая модель не ставится.
  mainDown = false;
  const bad = new Whisper({ dir: tmpDir(), log, transport,
    zip: { url: 'https://github.com/w/whisper.zip', sha256: sha(zip), size: zip.length },
    model: { name: 'model.bin', urls: ['https://huggingface.co/m/model.bin'], sha256: sha(Buffer.from('другая')), size: model.length } });
  bad.install();
  await bad.idle();
  assert.match(bad.status().error, /Файл модели речи не совпадает/);
  assert.equal(bad.status().installed, false);
});

// ---------------------------------------------------------------------------------------------
// С ботом: API, файлы, док
// ---------------------------------------------------------------------------------------------

async function startApp() {
  const dir = tmpDir();
  const twitch = standardTwitch();
  const app = new App({
    paths: makePaths(dir), logger: quietLogger(), store: new MemoryStore(), port: 0, fetchFn: twitch.fetch as typeof fetch,
    idBase: 'https://id.test', helixBase: 'https://api.test/helix', eventsubUrl: 'ws://127.0.0.1:1/ws', noAutoUpdateCheck: true,
    ffmpegPathDirs: [], momentSaveDelayMs: 0, momentReplayWaitMs: 500,
  });
  const server: http.Server = createServer(app, { onShutdown: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  app.port = (server.address() as AddressInfo).port;
  app.db.updateSettings({ obsConfigDir: dir, obsWsPort: 1 });
  await app.start();
  cleanup.push(async () => { await app.stop().catch(() => {}); server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });
  return { app, port: app.port, dir };
}

const api = (port: number, method: string, p: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-tab-request': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, j: await r.json().catch(() => ({})) as Record<string, any> })); // eslint-disable-line @typescript-eslint/no-explicit-any

test('бот: «Момент!» без эфира и без OBS, настройки, файлы моментов и шортсов только по своим номерам, кнопка в доке', async () => {
  const { app, port } = await startApp();
  assert.equal(app.stats.obs.state, 'off', 'вне эфира к OBS ради моментов не подключаемся');
  const mk = await api(port, 'POST', '/api/moments/mark');
  assert.equal(mk.status, 200);
  assert.equal(mk.j.reason, 'manual');
  assert.equal(mk.j.note, 'Нет связи с OBS — видео не сохранено');
  const v = await api(port, 'GET', '/api/moments');
  assert.equal(v.j.list.length, 1);
  assert.deepEqual(v.j.streams.map((s: { id: string }) => s.id), [''], 'вне эфира');
  assert.equal(v.j.ffmpeg.installed, false);
  const st = await api(port, 'GET', '/api/state');
  assert.equal(st.j.moments.cfg.manual, true);

  const cfg = await api(port, 'POST', '/api/moments/config', { clip: true, chatFactor: 6 });
  assert.equal(cfg.j.clip, true);
  assert.equal(cfg.j.chatFactor, 6);
  const bad = await api(port, 'POST', `/api/moments/${mk.j.id}/short`, {});
  assert.equal(bad.status, 400);
  assert.equal(bad.j.error, 'У этого момента нет видео');
  assert.equal((await api(port, 'POST', `/api/moments/${mk.j.id}/preview`, {})).status, 400);

  // Файлы: только по номерам моментов и шортсов; чужие пути не открываются.
  for (const p of [`/moments/${mk.j.id}/video`, `/moments/${mk.j.id}/thumb.jpg`, '/moments/../../bot.sqlite', '/shorts/deadbeef.mp4', '/shorts/preview/deadbeef.jpg', '/shorts/..%2fbot.sqlite']) {
    const r = await fetch(`http://127.0.0.1:${port}${p}`);
    assert.equal(r.status, 404, p);
  }
  // Кнопка «Момент!» в доке.
  const dock = app.statsPayload() as { moments: { button: boolean; count: number } };
  assert.deepEqual(dock.moments.button, true);
  assert.equal((await api(port, 'POST', `/api/moments/${mk.j.id}/delete`, { file: true })).j.removed, true);
  // По-английски.
  app.db.updateSettings({ language: 'en' });
  const en = await api(port, 'POST', '/api/moments/mark');
  assert.equal(en.j.note, 'No connection to OBS — the video wasn’t saved');
  await api(port, 'POST', '/api/moments/config', { manual: false });
  const off = await api(port, 'POST', '/api/moments/mark');
  assert.equal(off.status, 400);
  assert.equal(off.j.error, 'The “Moment!” button is turned off in the moment settings');
});

test('подделанная резервная копия: чужие id, имена шортсов и пути видео отбрасываются, ничего постороннего не удаляется', () => {
  const dir = tmpDir();
  const victim = path.join(dir, 'victim.mp4');
  fs.writeFileSync(victim, 'x');
  const outside = path.join(dir, 'outside.mp4');
  fs.writeFileSync(outside, 'x');
  const base = { at: 1, stream: '', offset: null, reason: 'manual', detail: '', by: '', videoState: 'ok', note: '', duration: 0, thumb: false, marker: false, clipUrl: '' };
  const goodVideo = path.join(dir, 'obs', 'replay.mkv');
  fs.mkdirSync(path.dirname(goodVideo), { recursive: true });
  fs.writeFileSync(goodVideo, 'x');
  const stored = JSON.stringify({
    list: [
      { ...base, id: '../../evil', video: victim },
      { ...base, id: 'aaaaaaaa', video: dir + '/obs/../victim.mp4' },
      { ...base, id: 'bbbbbbbb', video: path.join(dir, 'notes.txt') },
      { ...base, id: 'cccccccc', video: 'relative/clip.mp4' },
      { ...base, id: 'dddddddd', video: goodVideo },
    ],
    shorts: [
      { id: 'eeeeeeee', moment: 'dddddddd', file: '..\..\victim.mp4' },
      { id: '../x', moment: 'dddddddd', file: 'short-2026-11-22-190000.mp4' },
      { id: 'ffffffff', moment: 'dddddddd', file: 'short-2026-11-22-190000.mp4' },
    ],
  });
  const s = setup({ dataDir: dir, load: () => stored });
  assert.deepEqual(s.m.all().map((m) => m.id), ['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd']);
  assert.equal(s.m.get('aaaaaaaa')!.video, '');
  assert.equal(s.m.get('bbbbbbbb')!.video, '');
  assert.equal(s.m.get('cccccccc')!.video, '');
  assert.equal(s.m.get('dddddddd')!.video, goodVideo);
  assert.deepEqual(s.m.allShorts().map((x) => x.id), ['ffffffff']);
  for (const id of ['aaaaaaaa', 'bbbbbbbb', 'cccccccc']) s.m.remove(id, true);
  assert.ok(fs.existsSync(victim) && fs.existsSync(outside), 'чужие файлы не тронуты');
  assert.equal(s.m.removeShort('eeeeeeee'), false);
});

test('два экспорта за одну секунду сохраняются раздельно и переживают перезапуск', async () => {
  const s = setup();
  const moment = s.m.mark('manual', '', '');
  const source = s.m.get(moment.id)!;
  source.video = path.join(s.dir, 'clip.mp4');
  fs.writeFileSync(source.video, 'source');
  source.videoState = 'ok';
  source.duration = 10;
  s.deps.ffmpeg.exe = () => ({ file: 'ffmpeg', source: 'bot' });
  let count = 0;
  s.deps.ffmpeg.runFfmpeg = async (args) => {
    fs.writeFileSync(args.at(-1)!, String(++count));
    return { stderr: '' };
  };
  for (let i = 1; i <= 2; i++) {
    s.m.make(moment.id, {});
    await waitFor(() => s.m.allShorts().length === i);
  }
  const restored = setup({ dataDir: s.dir, load: s.stored }).m;
  const [second, first] = restored.allShorts();
  assert.notEqual(first.file, second.file);
  assert.equal(fs.readFileSync(path.join(restored.dirShorts, first.file), 'utf8'), '1');
  assert.ok(restored.removeShort(first.id));
  assert.equal(fs.readFileSync(path.join(restored.dirShorts, second.file), 'utf8'), '2');
});
