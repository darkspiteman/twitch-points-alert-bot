const el = id => document.getElementById(id);
const incoming = new URLSearchParams(location.hash.slice(1)).get('t');
if (incoming) {
  history.replaceState(null, '', location.pathname);
  localStorage.setItem('remoteToken', incoming);
}
const token = localStorage.getItem('remoteToken');
let en = navigator.language.startsWith('en');
const t = (ru, english) => en ? english : ru;
let busy = false;
async function request(path, method = 'GET') {
  const res = await fetch('/r/api/' + path, { method, headers: { authorization: 'Bearer ' + token, 'x-tab-request': '1' } });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}
function button(node, label, command) {
  node.textContent = label;
  node.onclick = () => update(command);
}
async function update(command) {
  if (busy) return;
  busy = true;
  try {
    if (!token) throw new Error(t('Откройте ссылку из панели бота.', 'Open the link from the bot panel.'));
    if (command) await request(command, 'POST');
    const state = await request('state');
    en = state.lang === 'en';
    document.documentElement.lang = en ? 'en' : 'ru';
    document.title = el('title').textContent = t('Пульт', 'Remote');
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
    el('controls').hidden = false;
  } catch (error) {
    el('status').textContent = error.message;
    el('controls').hidden = !command;
  } finally { busy = false; }
}
update();
setInterval(() => { if (!document.hidden && token) update(); }, 5000);
