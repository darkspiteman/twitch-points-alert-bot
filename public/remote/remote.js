const el = id => document.getElementById(id);
const incoming = new URLSearchParams(location.hash.slice(1)).get('t');
if (incoming) {
  history.replaceState(null, '', location.pathname);
  localStorage.setItem('remoteToken', incoming);
}
let token = localStorage.getItem('remoteToken');
let en = navigator.language.startsWith('en');
const t = (ru, english) => en ? english : ru;
let view = 'remote';
let ready = false;
let reading = false;
let sending = false;
let updating = false;
let lastFeed;

async function request(path, method = 'GET', data) {
  const headers = { authorization: 'Bearer ' + token, 'x-tab-request': '1' };
  if (data) headers['content-type'] = 'application/json';
  const res = await fetch('/r/api/' + path, { method, headers, body: JSON.stringify(data) });
  if (res.status === 401 && token) {
    if (localStorage.getItem('remoteToken') === token) localStorage.removeItem('remoteToken');
    token = null;
    ready = false;
    showView();
    el('messages').replaceChildren();
    el('status').textContent = t('Ссылка отключена. Откройте новую ссылку из панели бота.', 'Link revoked. Open a new link from the bot panel.');
  }
  if (!token) throw new Error();
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || 'HTTP ' + res.status);
  return body;
}

function showView() {
  const chat = view === 'chat';
  el('views').hidden = !ready;
  el('controls').hidden = !ready || chat;
  el('chat').hidden = !ready || !chat;
  el('remote-view').setAttribute('aria-pressed', String(!chat));
  el('chat-view').setAttribute('aria-pressed', String(chat));
  document.title = el('title').textContent = chat ? t('Чат', 'Chat') : t('Пульт', 'Remote');
}
function selectView(next) {
  view = next;
  showView();
  refresh();
}
el('remote-view').onclick = () => selectView('remote');
el('chat-view').onclick = () => selectView('chat');

function button(node, label, command) {
  node.textContent = label;
  node.onclick = () => update(command);
}
async function update(command) {
  if (updating || !token) return;
  updating = true;
  try {
    if (command) await request(command, 'POST');
    const state = await request('state');
    if (!token) return;
    en = state.lang === 'en';
    document.documentElement.lang = en ? 'en' : 'ru';
    el('remote-view').textContent = t('Пульт', 'Remote');
    el('chat-view').textContent = t('Чат', 'Chat');
    el('draft-label').textContent = t('Сообщение', 'Message');
    el('destination-label').textContent = t('Куда отправить', 'Send to');
    el('send').textContent = t('Отправить', 'Send');
    button(el('moment'), t('Отметить момент', 'Mark moment'), 'moment');
    el('queue').textContent = t('В очереди', 'Queued') + ' · ' + state.count;
    button(el('pause'), state.paused ? t('Продолжить', 'Resume') : t('Приостановить', 'Pause'), state.paused ? 'queue/resume' : 'queue/pause');
    button(el('skip'), t('Пропустить', 'Skip'), 'queue/skip');
    el('obs').textContent = t('Действия OBS', 'OBS actions');
    el('actions').replaceChildren(...state.actions.map(action => {
      const node = document.createElement('button');
      button(node, action.name, 'action/' + encodeURIComponent(action.id) + '/run');
      return node;
    }));
    button(el('stop'), t('Остановить все действия', 'Stop all actions'), 'actions/stop-all');
    el('status').textContent = command ? t('Готово', 'Done') : '';
    ready = true;
    showView();
  } catch (error) {
    if (token) el('status').textContent = t('Не удалось обновить пульт. ', 'Could not update the remote. ') + error.message;
  } finally { updating = false; }
}

const platformName = platform => ({ twitch: 'Twitch', youtube: 'YouTube', kick: 'Kick', vk: 'VK' })[platform] || platform;
async function readChat() {
  if (reading || document.hidden || !token || view !== 'chat') return;
  reading = true;
  try {
    const { messages } = await request('chat');
    if (!token || view !== 'chat' || document.hidden) return;
    const feed = el('messages');
    const snapshot = JSON.stringify(messages);
    if (lastFeed !== snapshot) {
      const atEnd = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 16;
      feed.replaceChildren(...messages.map(message => {
        const row = document.createElement('li');
        const author = document.createElement('strong');
        author.textContent = platformName(message.platform) + ' · ' + message.name;
        row.append(author, ' — ');
        for (const part of message.parts?.length ? message.parts : [{ t: message.text }]) {
          if (!/^https:\/\/(?:files\.kick\.com\/emotes\/|images\.live\.vkvideo\.ru\/smile\/|static-cdn\.jtvnw\.net\/)/.test(part.e || '')) {
            row.append(part.t);
            continue;
          }
          const image = document.createElement('img');
          image.className = 'emote';
          image.alt = image.title = part.t;
          image.referrerPolicy = 'no-referrer';
          image.addEventListener('error', () => image.replaceWith(part.t), { once: true });
          image.src = part.e;
          row.append(image);
        }
        return row;
      }));
      if (atEnd) feed.scrollTop = feed.scrollHeight;
      lastFeed = snapshot;
    }
    el('read-status').textContent = messages.length ? '' : t('Сообщений пока нет.', 'No messages yet.');
  } catch (error) {
    if (token) el('read-status').textContent = t('Не удалось обновить чат. ', 'Could not refresh chat. ') + error.message;
  } finally { reading = false; }
}
el('compose').onsubmit = async event => {
  event.preventDefault();
  if (sending || !token) return;
  const draft = el('draft');
  const text = draft.value.trim();
  const targets = ['twitch', 'youtube'].filter(key => el(key).checked);
  const status = el('send-status');
  if (!text || !targets.length) {
    status.textContent = t('Введите сообщение и выберите площадку.', 'Enter a message and choose a platform.');
    return;
  }
  sending = true;
  el('send').disabled = el('destinations').disabled = draft.readOnly = true;
  status.textContent = t('Отправка…', 'Sending…');
  try {
    const { results } = await request('chat/send', 'POST', { text, twitch: el('twitch').checked, youtube: el('youtube').checked });
    if (!token) return;
    const failed = [];
    status.textContent = targets.map(key => {
      const result = results.find(item => item.platform === key);
      if (!result?.ok) failed.push(key);
      return platformName(key) + ' — ' + (result?.ok ? t('отправлено', 'sent') : result?.error || t('нет подтверждения', 'unconfirmed'));
    }).join(' · ');
    if (!failed.length) draft.value = '';
    else targets.forEach(key => { el(key).checked = failed.includes(key); });
    readChat();
  } catch (error) {
    if (token) status.textContent = t('Отправка не подтверждена. ', 'Delivery unconfirmed. ') + error.message;
  } finally {
    sending = false;
    el('send').disabled = el('destinations').disabled = draft.readOnly = false;
  }
};

function refresh() {
  if (document.hidden || !token) return;
  if (view === 'chat' && ready) readChat();
  else update();
}
if (!token) el('status').textContent = t('Откройте ссылку из панели бота.', 'Open the link from the bot panel.');
document.addEventListener('visibilitychange', refresh);
refresh();
setInterval(refresh, 5000);
