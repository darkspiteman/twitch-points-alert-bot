// Twitch Alert Bot — общий чат на экране стрима (2.1.0). Что показывать (выключено / только Twitch / все площадки),
// стиль, размер и время показа выбираются в панели бота («OBS / Streamlabs» → «Чат на экране»).
// Бот присылает сюда только сообщения, которые можно показать зрителям (без команд «!…» и ботов).
(function () {
  'use strict';
  var C = window.TABChat;
  var list = document.getElementById('list');
  var MAX = 12;
  var view = { mode: 'off', style: 'dark', scale: 100, hideSec: 30 };

  function hideLater(row, ts) {
    if (!view.hideSec) return;
    var left = view.hideSec * 1000 - (Date.now() - ts);
    if (left <= 0) { if (row.parentNode) row.parentNode.removeChild(row); return; }
    setTimeout(function () {
      row.classList.add('out');
      setTimeout(function () { if (row.parentNode) row.parentNode.removeChild(row); }, 700);
    }, left);
  }

  function add(m, ts) {
    if (view.mode === 'off') return;
    var row = C.messageEl(m, { badges: false });
    list.appendChild(row);
    var rows = list.querySelectorAll('.msg');
    for (var i = 0; i < rows.length - MAX; i++) list.removeChild(rows[i]);
    hideLater(row, ts);
  }

  function apply() {
    list.className = 'list ' + (['dark', 'light', 'clear'].indexOf(view.style) >= 0 ? view.style : 'dark');
    document.documentElement.style.setProperty('--scale', String((view.scale || 100) / 100));
  }

  C.connect('overlay', {
    init: function (m) {
      view = m.view || view;
      apply();
      while (list.firstChild) list.removeChild(list.firstChild);
      // После перезагрузки источника — только свежие сообщения (с учётом времени показа).
      (m.messages || []).slice(-MAX).forEach(function (x) { add(x, x.ts || Date.now()); });
    },
    msg: function (m) { add(m, Date.now()); },
    del: function (platform, ids) { C.removeRows(list, platform, ids); },
    clear: function (platform) { C.removeRows(list, platform, null); },
    status: function () { /* на экране состояние не показываем */ },
    // Нет связи — на экране ничего не показываем (зрители не должны видеть служебные сообщения).
    conn: function () { /* */ },
  });
})();
