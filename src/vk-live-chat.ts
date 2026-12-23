import type { ChatMessage, ChatPart } from './chat.ts';

interface Options {
  channel: () => string;
  enabled: () => boolean;
  onMessage: (message: ChatMessage) => void;
  onState: () => void;
}

type State = { status: 'off' | 'connecting' | 'connected' | 'error'; detail?: string };

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

function blockText(value: unknown): string {
  const block = record(value);
  if (block.type === 'space') return ' ';
  if (block.type === 'mention' && typeof block.displayName === 'string') return '@' + block.displayName;
  if (block.type !== 'text' || typeof block.content !== 'string') return '';
  try {
    const parts: unknown = JSON.parse(block.content);
    return Array.isArray(parts) && typeof parts[0] === 'string' ? parts[0] : '';
  } catch { return ''; }
}

function chatParts(blocks: unknown[]): ChatPart[] {
  const parts: ChatPart[] = [];
  for (const value of blocks) {
    const block = record(value);
    if (block.type === 'smile') {
      const t = typeof block.name === 'string' && block.name ? block.name : '☺';
      const e = [block.mediumUrl, block.smallUrl, block.largeUrl].find((url): url is string =>
        typeof url === 'string' && /^https:\/\/images\.live\.vkvideo\.ru\/smile\//.test(url));
      parts.push(e ? { t, e } : { t });
    } else {
      const t = blockText(value);
      if (t) parts.push({ t });
    }
  }
  return parts;
}

export class VkLiveChat {
  private options: Options;
  private active = false;
  private timer?: ReturnType<typeof setTimeout>;
  private request?: AbortController;
  private channel = '';
  private cursor?: number;
  private delay = 3000;
  state: State = { status: 'off' };

  constructor(options: Options) { this.options = options; }

  private update(status: State['status'], detail?: string) {
    if (this.state.status === status && this.state.detail === detail) return;
    this.state = detail ? { status, detail } : { status };
    this.options.onState();
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.kick();
  }

  private cancel() {
    clearTimeout(this.timer);
    this.request?.abort();
    this.request = undefined;
  }

  stop() {
    this.active = false;
    this.cancel();
    this.cursor = undefined;
    this.update('off');
  }

  kick() {
    this.cancel();
    if (!this.active) return;
    const channel = this.options.channel().trim().toLowerCase();
    if (channel !== this.channel || !this.options.enabled()) this.cursor = undefined;
    this.channel = channel;
    this.delay = 3000;
    if (!channel || !this.options.enabled()) return this.update('off');
    if (!/^[a-z0-9_-]+$/.test(channel)) return this.update('error', 'Некорректное имя канала VK');
    this.update('connecting');
    void this.poll(channel);
  }

  private async poll(channel: string) {
    const request = new AbortController();
    this.request = request;
    try {
      const response = await fetch('https://api.live.vkvideo.ru/v1/blog/' + channel + '/public_video_stream/chat', {
        redirect: 'error', signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)])
      });
      if (!response.ok) throw new Error('VK HTTP ' + response.status);
      const page = record(await response.json()).data;
      if (request.signal.aborted) return;
      if (!Array.isArray(page)) throw new Error('Неизвестный формат истории VK');
      const initial = this.cursor === undefined;
      this.cursor ??= 0;
      for (const row of page.map(record).sort((a,b) => Number(a.id) - Number(b.id))) {
        if (request.signal.aborted) return;
        const id = Number(row.id);
        if (!Number.isSafeInteger(id) || id <= this.cursor!) continue;
        this.cursor = id;
        if (initial || row.isDeleted || row.isPrivate || !Array.isArray(row.data)) continue;
        const author = record(row.author);
        const parts = chatParts(row.data);
        const text = parts.map(p => p.t).join('');
        if (!text.trim() || typeof author.displayName !== 'string') continue;
        this.options.onMessage({
          id: 'vk:' + channel + ':' + id, platform: 'vk', userId: String(author.id ?? ''),
          user: author.displayName, color: '', badges: [], text, parts,
          kind: 'msg', ts: Number(row.createdAt) * 1000 || Date.now()
        });
      }
      if (request.signal.aborted) return;
      this.delay = 3000;
      this.update('connected');
    } catch (error) {
      if (request.signal.aborted) return;
      this.delay = Math.min(60000, this.delay * 2);
      this.update('error', error instanceof Error ? error.message : 'Ошибка подключения VK');
    }
    if (this.active && !request.signal.aborted) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.poll(channel), this.delay);
      this.timer.unref();
    }
  }
}
