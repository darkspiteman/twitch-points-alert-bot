import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { App } from '../app.ts';
import { PUBLIC_DIR } from '../config.ts';
import { HttpError, serveStatic } from './http.ts';
import { tr } from '../i18n.ts';
const REMOTE_DIR = path.join(PUBLIC_DIR, 'remote');
const BODY_MAX = 16 * 1024;
const FAIL_LIMIT = 10;
const FAIL_WINDOW_MS = 10 * 60_000;
const BLOCK_MS = 15 * 60_000;
const VIRTUAL = /vethernet|virtualbox|vbox|vmware|vmnet|hyper-v|docker|wsl|loopback|pseudo|bluetooth|teredo/i;

type Adapter = { ip: string; name: string };
export function privateAdapters(physical: Set<string>, interfaces = os.networkInterfaces()): Adapter[] {
  const out: Adapter[] = [];
  for (const [name, list] of Object.entries(interfaces)) {
    if (!physical.has(name) || VIRTUAL.test(name)) continue;
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(a.address)) {
        out.push({ ip: a.address, name });
      }
    }
  }
  return out;
}

async function lanAddresses(): Promise<Adapter[]> {
  if (process.platform !== 'win32') return [];
  try {
    const script = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Get-NetAdapter -Physical -ErrorAction Stop | Where-Object { $_.Status -eq 'Up' -and $_.InterfaceType -in 6,71 } | Select-Object -ExpandProperty Name";
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 8000 });
    return privateAdapters(new Set(stdout.trim().split(/\r?\n/)));
  } catch { return []; }
}

// ---------------- ограничение неверных ключей ----------------

export class FailLimiter {
  private fails = new Map<string, number[]>();
  private blocked = new Map<string, number>();
  private now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }

  isBlocked(ip: string): boolean {
    const until = this.blocked.get(ip);
    if (until === undefined) return false;
    if (until > this.now()) return true;
    this.blocked.delete(ip);
    return false;
  }

  /** Записать неверную попытку. true — именно эта попытка включила блок (в журнал — один раз). */
  fail(ip: string): boolean {
    const now = this.now();
    if (this.fails.size > 500) for (const [k, v] of this.fails) if (!v.some((t) => now - t < FAIL_WINDOW_MS)) this.fails.delete(k);
    const list = (this.fails.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
    list.push(now);
    this.fails.set(ip, list);
    if (list.length >= FAIL_LIMIT && !this.isBlocked(ip)) { this.blocked.set(ip, now + BLOCK_MS); this.fails.delete(ip); return true; }
    return false;
  }

  retryAfterSec(ip: string): number { return Math.max(1, Math.ceil(((this.blocked.get(ip) ?? 0) - this.now()) / 1000)); }
}

export interface LanStatus { running: boolean; host: string; port: number; error: string }

const remoteIp = (req: IncomingMessage): string => String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
const reply = (res: ServerResponse, status: number, data: unknown, extra: Record<string, string> = {}): void => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(data));
};

export class RemoteLan {
  private app: App;
  private server: http.Server | null = null;
  private limiter = new FailLimiter();
  private chain = Promise.resolve();
  private running = { host: '', port: 0, wanted: '' };
  private error = '';
  private discover: () => Promise<Adapter[]>;
  ips: Adapter[] = [];
  constructor(app: App, discover = lanAddresses) { this.app = app; this.discover = discover; }
  async refreshAddresses(): Promise<void> { this.ips = await this.discover(); }
  wantedPort(): number {
    const o = this.app.opts.remotePort;
    if (o !== undefined) return o;
    const env = process.env.TAB_REMOTE_PORT;
    if (env && /^\d{1,5}$/.test(env)) return Number(env);
    return this.app.port + 1;
  }

  status(): LanStatus { return { running: !!this.server, host: this.running.host, port: this.running.port, error: this.error }; }
  /** Привести сервер в соответствие с настройками: включён — слушать, выключен — закрыть. Вызовы выстраиваются по очереди. */
  apply(): Promise<void> {
    this.chain = this.chain.then(() => this.applyNow()).catch((e) => this.app.log.warn('Пульт: ошибка применения настроек', e));
    return this.chain;
  }

  private async applyNow(): Promise<void> {
    const st = this.app.remote;

    if (!st.wifiOn) {
      const was = !!this.server;
      await this.closeServer();
      this.error = '';
      if (was) this.app.journal('info', 'remote', 'Пульт по Wi-Fi выключен');
      this.changed();
      return;
    }
    await this.refreshAddresses();
    const host = st.bindIp === 'auto' ? this.ips[0]?.ip : this.ips.find(x => x.ip === st.bindIp)?.ip;
    const wanted = `${host}:${this.wantedPort()}`;
    if (this.server && this.running.wanted === wanted) return;
    await this.closeServer();
    this.error = '';
    try {
      if (!host) throw new Error('Не найден адрес компьютера в домашней сети. Проверьте, что компьютер подключён к роутеру.');
      await this.listen(host, this.wantedPort());
      this.running.wanted = wanted;
      this.app.journal('info', 'remote', `Пульт по Wi-Fi включён (порт ${this.running.port})`);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      this.error = code === 'EADDRINUSE' ? `Порт пульта ${this.wantedPort()} занят другой программой. Закройте её или измените порт бота: пульт использует следующий за ним порт.`
        : code === 'EADDRNOTAVAIL' ? `Адрес ${host} не найден на этом компьютере. Выберите другой адрес или «Авто».`
        : `Пульт не запущен: ${(e as Error).message}`;
      this.app.journal('warn', 'remote', this.error);
    }
    this.changed();
  }

  private changed(): void { this.app.pushRemote(); }

  private listen(host: string, port: number): Promise<void> {
    const server = http.createServer((req, res) => { void this.onRequest(req, res); });
    server.keepAliveTimeout = 5000;
    server.headersTimeout = 10_000;
    server.requestTimeout = 15_000;
    server.maxConnections = 100;
    return new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        server.on('error', (e) => this.app.log.warn('Пульт: ошибка сервера', e));
        this.server = server;
        this.running.host = host;
        this.running.port = (server.address() as AddressInfo).port;
        resolve();
      });
    });
  }

  private async closeServer(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.running = { host: '', port: 0, wanted: '' };
    if (!server) return;
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  }

  async close(): Promise<void> {
    await this.chain.catch(() => {});
    await this.closeServer();
  }

  /** Host — только «IPv4:порт» этого сервера. */
  private hostOf(req: IncomingMessage): string | null {
    const h = String(req.headers.host ?? '').toLowerCase();
    const m = /^([0-9.]{7,15}):(\d{1,5})$/.exec(h);
    if (!m || m[1] !== this.running.host || Number(m[2]) !== this.running.port) return null;
    return h;
  }

  /** Запрос только с этой же страницы: чужой сайт или другая страница в сети отклоняются. */
  private sameOrigin(req: IncomingMessage, host: string): void {
    const site = String(req.headers['sec-fetch-site'] ?? '');
    if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'Запрос с чужого сайта отклонён');
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}`) throw new HttpError(403, 'Запрос с чужого сайта отклонён');
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const host = this.hostOf(req);
      if (!host) throw new HttpError(403, 'Доступ запрещён: неверный заголовок Host');
      res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https://static-cdn.jtvnw.net https://cdn.7tv.app/emote/ https://cdn.betterttv.net/emote/ https://cdn.frankerfacez.com/emote/ https://files.kick.com/emotes/ https://images.live.vkvideo.ru/smile/; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const method = req.method ?? 'GET';
      // Адрес разбираем вручную: «//хост/путь» не должен превращаться в чужой хост, а строка запроса не читается вовсе.
      const rawUrl = req.url ?? '';
      const p = rawUrl.split('?')[0].split('#')[0];
      if (!p.startsWith('/') || p.startsWith('//')) throw new HttpError(400, 'Неверный адрес');
      if (p.startsWith('/r/api/')) return await this.api(req, res, host, method, p.slice('/r/api/'.length));
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Метод не поддерживается');
      if (p === '/') { res.writeHead(302, { Location: '/r' }); res.end(); return; }
      if (p === '/r' || p === '/r/') return serveStatic(res, REMOTE_DIR, 'index.html', req);
      if (p.startsWith('/r/') && p !== '/r/ws') return serveStatic(res, REMOTE_DIR, p.slice('/r/'.length), req);
      throw new HttpError(404, 'Страница не найдена');
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status >= 500) this.app.log.error(`Пульт HTTP ${req.method}: ${(e as Error).message}`);
      if (!res.headersSent) reply(res, status, { error: tr((e as Error).message || 'Внутренняя ошибка', this.app.lang) });
      else res.end();
    }
  }

  private async api(req: IncomingMessage, res: ServerResponse, host: string, method: string, sub: string): Promise<void> {
    this.sameOrigin(req, host);
    if (req.headers['x-tab-request'] !== '1') throw new HttpError(403, 'Запрос отклонён (защита от подделки запросов)');
    const ip = remoteIp(req);
    if (this.limiter.isBlocked(ip)) { res.setHeader('Retry-After', String(this.limiter.retryAfterSec(ip))); throw new HttpError(429, 'Слишком много неверных попыток. Подождите и попробуйте снова.'); }
    const m = /^Bearer ([A-Za-z0-9_-]{20,128})$/.exec(String(req.headers.authorization ?? ''));
    if (!m) throw new HttpError(401, 'Нужна ссылка пульта: откройте её заново');
    const dev = this.app.remote.authenticate(m[1], ip);
    if (!dev) { this.authFailed(ip); throw new HttpError(401, 'Ссылка пульта недействительна или отключена'); }


    const body = method === 'POST' ? await readSmallBody(req) : null;
    if (!this.app.remote.wifiOn || !this.app.remote.authenticate(m[1], ip)) throw new HttpError(401, 'Ссылка пульта недействительна или отключена');
    const a = this.app;
    if (method === 'GET' && sub === 'chat') {
      res.setHeader('Cache-Control', 'no-store');
      const messages = a.chat.list().slice(-50).map(({ platform, id, user, text, parts, translation }) => ({
        platform, id, name: user, text, ...(translation ? { translation } : {}), ...(parts?.some(part => part.e) ? { parts } : {}),
      }));
      reply(res, 200, { messages });
      return;
    }
    if (method === 'POST' && (sub === 'chat/send' || sub === 'chat/translate')) {
      let payload;
      try { payload = JSON.parse(body!.toString('utf8')); }
      catch { throw new HttpError(400, 'Пустое сообщение'); }
      if (typeof payload?.text !== 'string') throw new HttpError(400, 'Пустое сообщение');
      try {
        if (sub === 'chat/translate') { reply(res, 200, await a.translateChatDraft(payload.text)); return; }
        const result = await a.sendChat(payload.text, { twitch: payload.twitch === true, youtube: payload.youtube === true });
        reply(res, 200, { results: result.results.map(r => r.error ? { ...r, error: tr(r.error, a.lang) } : r) });
      } catch (e) { throw new HttpError(400, (e as Error).message); }
      return;
    }
    if (method === 'GET' && sub === 'state') {
      const actions = a.actions.all().filter(x => x.enabled && x.button).map(x => ({ id: x.id, name: x.name }));
      const { current, items, paused } = a.queue.snapshot();
      a.stats.touchPhone();
      const { obs, viewers, chatters, sessionStart } = a.stats.view();
      const s = a.db?.getSettings?.();
      reply(res, 200, {
        lang: a.lang, paused, count: a.queue.length, actions: s?.modules?.actions === false ? [] : actions,
        ...(s?.modules ? { modules: s.modules } : {}),
        current: current ? { title: current.rewardTitle, user: current.userName } : null,
        next: items.slice(0, 5).map(item => ({ title: item.rewardTitle, user: item.userName })),
        stream: { live: a.stats.isLive(), ...(sessionStart !== undefined ? { sessionStart } : {}), viewers, chatters, bitrateKbps: obs.bitrateKbps,
          droppedPct: obs.droppedPct, health: obs.health },
      });
      return;
    }
    if (method !== 'POST') throw new HttpError(404, 'Нет такого метода');
    if (sub === 'moment') a.moments.mark('manual', '', dev.name);
    else if (sub === 'queue/pause' || sub === 'queue/resume') a.queue.setPaused(sub === 'queue/pause');
    else if (sub === 'queue/skip') a.queue.skip();
    else if (sub === 'actions/stop-all') await a.actions.stopAll();
    else {
      const id = /^action\/([^/]+)\/run$/.exec(sub)?.[1];
      if (!id || !a.actions.all().some(x => x.id === id && x.enabled && x.button)) throw new HttpError(404, 'Нет такого метода');
      const result = a.actions.trigger(id, { source: 'button', by: dev.name });
      if (!result.ok) throw new HttpError(400, result.error);
    }
    reply(res, 200, { ok: true });
  }
  private authFailed(ip: string): void {
    if (this.limiter.fail(ip)) this.app.journal('warn', 'remote', `Пульт: слишком много неверных ключей с адреса ${ip} — адрес заблокирован на 15 минут`);
  }

}
function readSmallBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > BODY_MAX) { reject(new HttpError(413, 'Слишком большой запрос')); req.resume(); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > BODY_MAX) { reject(new HttpError(413, 'Слишком большой запрос')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
