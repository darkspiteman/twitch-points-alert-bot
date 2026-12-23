// Общий чат на экране стрима. Демо получает те же настройки, но рисует только локальные примеры.
(function () {
  'use strict';
  var C = window.TABChat;
  var list = document.getElementById('list');
  var query = new URLSearchParams(location.search);
  var demo = query.get('demo') === '1';
  var defaults = { mode: 'off', style: 'dark', scale: 100, hideSec: 30, badges: true, platformIcon: 'auto', max: 15 };
  var view = defaults;
  var expiryTimer;
  if (demo && query.get('embed') !== '1') document.body.classList.add('demo-window');

  var DEMO_EMOTE = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="%232e104d" stroke="%23ff3dd0" stroke-width="4"/><circle cx="23" cy="26" r="4" fill="%232ee6d6"/><circle cx="41" cy="26" r="4" fill="%232ee6d6"/><path d="M20 39 Q32 50 44 39" fill="none" stroke="%23ffc83d" stroke-width="4" stroke-linecap="round"/></svg>');

  function samples() {
    var en = C.lang() === 'en';
    var multi = view.mode === 'all' || (view.mode === 'off' && view.platformIcon === 'always');
    var hostLine = en ? 'Just in time. One boss left! ' : 'Как раз вовремя. Остался один босс! ';
    return [
      { user: 'pixel_fox', color: '#5BC8FF', text: en ? 'Did I make it in time for the last trophy?' : 'Я успела на последний трофей?' },
      { user: 'Streamer', color: '#FF3DD0', badges: ['broadcaster'], text: hostLine + 'neonSmile',
        parts: [{ t: hostLine }, { t: 'neonSmile', e: DEMO_EMOTE }] },
      { user: 'savepoint', color: '#2EE6D6', badges: ['moderator'], text: en ? 'Let’s save the hints for after the fight.' : 'Подсказки прибережём до конца боя.' },
      { user: 'luna.exe', color: '#FF8AD8', badges: ['vip'], text: en ? 'Tea is ready. Holding my breath.' : 'Чай заварен. Дышать перестала.' },
      { user: 'kot_v_kadre', color: '#B58CFF', badges: ['subscriber'], text: en ? 'My cat heard the boss music from the kitchen and came to watch. You have one more fan now.' : 'Мой кот услышал музыку босса с кухни и пришёл смотреть. Теперь за победу болеют на одного кота больше.' },
      { user: 'bitshift', color: '#FFC83D', platform: multi ? 'youtube' : 'twitch', badges: multi ? ['member'] : [], kind: 'paid',
        amount: multi ? '250 ₽' : '500 Bits', text: en ? 'For the victory lap!' : 'На победный круг!' },
      { user: 'quiet_loot', color: '#7BD88F', kind: 'event', text: en ? 'Gifted a subscription to pixel_fox.' : 'Дарит подписку для pixel_fox.' },
    ].map(function (m, i) { return Object.assign({ platform: 'twitch', kind: 'msg', id: 'demo-' + i }, m); });
  }

  // У всей колонки один таймер. Удалённые и вытесненные строки не ждут своего тайм-аута.
  function expire() {
    clearTimeout(expiryTimer);
    var now = Date.now();
    var next = Infinity;
    Array.from(list.children).forEach(function (row) {
      var until = Number(row.dataset.until);
      if (!until) return;
      if (now >= until + 240) { row.remove(); return; }
      if (now >= until) row.classList.add('out');
      next = Math.min(next, now < until ? until : until + 240);
    });
    if (Number.isFinite(next)) expiryTimer = setTimeout(expire, Math.max(0, next - now));
  }

  function add(m, ts) {
    var until = !demo && view.hideSec ? ts + view.hideSec * 1000 : 0;
    if (until && until <= Date.now()) return;
    var row = C.messageEl(m, {
      overlay: true, badges: view.badges,
      platformIcon: view.platformIcon === 'always' || (view.platformIcon === 'auto' && view.mode === 'all'),
    });
    if (until) row.dataset.until = String(until);
    list.appendChild(row);
    if (list.childElementCount > view.max) list.firstElementChild.remove();
  }

  function init(m) {
    view = Object.assign({}, defaults, m.view);
    list.className = 'list ' + (['neon', 'dark', 'light', 'clear'].includes(view.style) ? view.style : 'dark');
    document.documentElement.lang = C.lang();
    document.documentElement.style.setProperty('--scale', String(view.scale / 100));
    list.replaceChildren();
    var messages = demo ? samples() : view.mode === 'off' ? [] : m.messages || [];
    messages.slice(-view.max).forEach(function (item) { add(item, item.ts || Date.now()); });
    expire();
  }

  C.connect('overlay', {
    init: init,
    msg: function (m) {
      if (demo || view.mode === 'off') return;
      add(m, Date.now());
      if (view.hideSec) expire();
    },
    del: function (platform, ids) { if (!demo) C.removeRows(list, platform, ids); },
    clear: function (platform) { if (!demo) C.removeRows(list, platform, null); },
    status: function () {},
    conn: function () {},
  });
})();
