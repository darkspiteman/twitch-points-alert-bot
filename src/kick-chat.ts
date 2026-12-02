import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { ChatMessage } from './chat.ts';

type Options = {
  channel: () => string;
  enabled: () => boolean;
  onMessage: (message: ChatMessage) => void;
  onState: () => void;
};
type State = { status: 'off' | 'connecting' | 'connected' | 'error'; detail?: string };

export class KickChat {
  state: State = { status: 'off' };
  private options: Options;
  private running = false;
  private channel = '';
  private attempt?: AbortController;
  private retry?: NodeJS.Timeout;
  private delay = 2000;
  private seen = new Set<string>();

  private openSocket: (url: string) => WebSocket;

  constructor(options: Options, openSocket = (url: string) => new WebSocket(url, {
    handshakeTimeout: 10000, maxPayload: 1048576,
  })) {
    this.options = options;
    this.openSocket = openSocket;
  }

  private update(state: State) {
    this.state = state;
    this.options.onState();
  }

  start() { this.running = true; this.kick(); }

  stop() { this.running = false; this.kick(); }

  kick() {
    const channel = this.running && this.options.enabled() ? this.options.channel().trim().toLowerCase() : '';
    if (channel === this.channel && (this.attempt || this.retry || !channel)) return;
    this.channel = channel;
    this.attempt?.abort();
    clearTimeout(this.retry);
    this.retry = undefined;
    this.seen.clear();
    this.delay = 2000;
    if (!channel) this.update({ status: 'off' });
    else if (!/^[a-z0-9_-]{1,64}$/.test(channel)) this.update({ status: 'error', detail: 'Некорректное имя канала Kick' });
    else void this.connect(channel);
  }

  private async connect(channel: string) {
    const attempt = new AbortController();
    this.attempt = attempt;
    const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(15000)]);
    this.update({ status: 'connecting' });
    let watchdog: NodeJS.Timeout | undefined;
    const fail = (detail: string) => {
      if (attempt.signal.aborted) return;
      attempt.abort();
      this.retry = setTimeout(() => { this.retry = undefined; void this.connect(channel); }, this.delay);
      this.delay = Math.min(120000, this.delay * 2);
      this.update({ status: 'error', detail });
    };
    try {
      const room = await fetch('https://kick.com/api/v2/channels/' + channel, { signal, redirect: 'error' });
      if (!room.ok) throw Error('Kick HTTP ' + room.status);
      const id = ((await room.json()) as { chatroom?: { id: number } }).chatroom?.id;
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw Error('Kick: chatroom.id');
      const config = await fetch('https://web.kick.com/api/v1/realtime/connection', {
        method: 'POST', signal, redirect: 'error', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client: { id: randomUUID(), type: 'web' }, capabilities: { accepted_providers: [{ provider: 'pusher' }] } }),
      });
      if (!config.ok) throw Error('Kick HTTP ' + config.status);
      const credentials = ((await config.json()) as { data?: { connections?: { provider: string, credentials?: { cluster?: string, app_key?: string } }[] } }).data?.connections?.find((c: { provider?: string }) => c?.provider === 'pusher')?.credentials;
      const { cluster, app_key } = credentials ?? {};
      if (typeof cluster !== 'string' || !/^[a-z0-9-]{2,20}$/.test(cluster) ||
          typeof app_key !== 'string' || !/^[a-zA-Z0-9]{8,64}$/.test(app_key)) throw Error('Kick: Pusher credentials');
      if (attempt.signal.aborted) return;
      const topic = 'chatrooms.' + id + '.v2';
      const socket = this.openSocket('wss://ws-' + cluster + '.pusher.com/app/' + app_key + '?protocol=7&client=js&version=8.4.0');
      const arm = (ms: number) => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => fail('Kick: тайм-аут соединения'), ms);
      };
      const ping = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN && this.state.status === 'connected') {
          socket.send(JSON.stringify({ event: 'pusher:ping', data: {} }));
        }
      }, 60000);
      attempt.signal.addEventListener('abort', () => {
        clearInterval(ping);
        clearTimeout(watchdog);
        socket.terminate();
      }, { once: true });
      socket.on('error', e => fail(e.message));
      socket.on('close', () => fail('Kick: соединение закрыто'));
      arm(20000);
      socket.on('message', raw => {
        if (attempt.signal.aborted) return;
        let frame, data;
        try {
          frame = JSON.parse(raw.toString());
          data = typeof frame.data === 'string' ? JSON.parse(frame.data) : frame.data;
        } catch { return; }
        if (this.state.status === 'connected') arm(180000);
        if (frame.event === 'pusher:connection_established') {
          socket.send(JSON.stringify({ event: 'pusher:subscribe', data: { channel: topic } }));
        } else if (frame.event === 'pusher:ping') {
          socket.send(JSON.stringify({ event: 'pusher:pong', data: {} }));
        } else if (frame.event === 'pusher:error') fail('Kick: Pusher ' + (data?.code ?? 'error'));
        else if (frame.channel === topic && frame.event === 'pusher_internal:subscription_succeeded') {
          this.delay = 2000;
          arm(180000);
          this.update({ status: 'connected' });
        } else if (frame.channel === topic && this.state.status === 'connected' && frame.event === 'App\\Events\\ChatMessageEvent') {
          const message = kickMessage(data);
          if (!message || this.seen.has(message.id)) return;
          this.seen.add(message.id);
          if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value!);
          this.options.onMessage(message);
        }
      });
    } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
  }
}

export function kickMessage(data: any): ChatMessage | undefined {
  if (typeof data?.id !== 'string' || !data.id || typeof data.content !== 'string' ||
      typeof data.sender?.username !== 'string' || !data.sender.username || !Number.isSafeInteger(data.sender.id)) return;
  const identity = data.sender.identity;
  const badges = Array.isArray(identity?.badges) ? identity.badges.flatMap((b: { type?: string }) =>
    b && ['broadcaster', 'moderator', 'vip', 'subscriber'].includes(b.type ?? '') ? [b.type] : []) : [];
  const content: string = data.content;
  const parts: ChatMessage['parts'] = [];
  let end = 0;
  for (const match of content.matchAll(/\[emote:([0-9]+):([^\s:\[\]]+)\]/g)) {
    if (match.index > end) parts.push({ t: content.slice(end, match.index) });
    parts.push({ t: match[2], e: `https://files.kick.com/emotes/${match[1]}/fullsize` });
    end = match.index + match[0].length;
  }
  if (end < content.length || !parts.length) parts.push({ t: content.slice(end) });
  return {
    id: data.id, platform: 'kick', userId: String(data.sender.id), user: data.sender.username,
    badges, color: /^#[0-9a-f]{6}$/i.test(identity?.color) ? identity.color : '',
    parts, text: parts.map(part => part.t).join(''), kind: 'msg', ts: Date.parse(data.created_at) || Date.now(),
  };
}
