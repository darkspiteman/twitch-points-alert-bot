// Twitch Alert Bot — общее для дока и экрана общего чата (2.1.0): подключение к боту, перевод, вывод сообщения.
// Текст зрителей выводится только через textContent; смайлики Twitch — картинки с static-cdn.jtvnw.net.
(function () {
  'use strict';

  var TEXT = {
    ru: {
      translate: 'Перевести', translating: 'Перевожу…', translated: 'Перевод в черновике. Проверьте и отправьте.', enterText: 'Введите сообщение.', translateFailed: 'Перевод не удался',
      connecting: 'Подключение к боту…', lost: 'Нет связи с ботом — переподключение…',
      empty: 'Сообщений пока нет. Здесь появятся сообщения с подключённых площадок.',
      placeholder: 'Сообщение в чат…', send: 'Отправить', more: 'Новые сообщения ↓',
      sent: 'Отправлено', sentTo: 'Отправлено: {0}', notSent: 'Не отправлено',
      tw_off: 'Чат Twitch выключен в панели бота («Чат» → «Площадки»)',
      tw_login: 'Бот не вошёл в Twitch — откройте панель бота',
      tw_scope: 'Чтобы читать чат Twitch, войдите в Twitch заново: панель бота → «Чат» → «Площадки» → «Войти заново»',
      tw_write: 'Чтобы писать в чат Twitch, войдите в Twitch заново (панель бота → «Чат» → «Площадки»)',
      yt_off: 'YouTube выключен', yt_live: 'Чат YouTube подключён', yt_search: 'Эфир на YouTube не найден',
      yt_login: 'YouTube: войдите в панели бота («Чат» → «Площадки»)', yt_conf: 'YouTube не настроен',
      screen_all: 'Общий чат виден на экране стрима (риск по правилам Twitch)', screen_tw: 'На экране стрима — только чат Twitch',
      event: 'Событие', b_broadcaster: 'Стример', b_moderator: 'Модератор', b_vip: 'VIP', b_subscriber: 'Подписчик', b_member: 'Спонсор',
      len: '{0} / {1}', ytLimit: 'В YouTube — до 200 символов',
      linkWarn: 'Ссылка на другую площадку: в Twitch такое сообщение не уйдёт (правила одновременной трансляции)',
      modOff: 'Общий чат выключен в «Модулях»',
      pinTag: '📌 Закреп', unpin: 'Открепить', pinBtn: 'Закрепить сверху',
      delBtn: 'Удалить сообщение', toBtn: 'Тайм-аут 10 мин', noteTitle: 'Есть личная заметка',
      hoverPauseOn: 'Автопауза при наведении включена', hoverPauseOff: 'Автопауза при наведении выключена',
      hoverPauseBtn: '⏸ Автопауза', pausedMore: '⏸ Пауза · {0} новых ↓',
      emotesTitle: 'Загружены смайлы: 7TV ({0}), BTTV ({1}), FFZ ({2})',
      dLoading: 'Загружаю досье…', dClose: 'Закрыть',
      dFollower: 'Фолловер с {0}', dNotFollower: 'Не фолловер (в кэше не найден)',
      dSub: 'Подписчик Tier {0}', dSubGift: 'Подарочная подписка Tier {0}',
      dYtMeta: 'YouTube · сообщения не сохраняются на диск (правила YouTube)',
      dRedeems: 'Наград', dMods: 'Модерация',
      dModTitle: 'Быстрая модерация Twitch',
      dTo1m: '⏱ 1 мин', dTo10m: '⏱ 10 мин', dTo1h: '⏱ 1 час',
      dBan: '⛔ Бан', dBanArm: 'Нажми ещё раз: БАН', dUnban: '✓ Разбанить', dPermit: '🔗 !permit',
      dDelMsg: '🗑 Удалить сообщение', dPinMsg: '📌 Закрепить', dProfile: 'Профиль Twitch ↗',
      dNoteTitle: 'Личная заметка (только на твоём ПК)',
      dNotePh: 'Например: пришёл с рейда, любит хорроры, друг из Discord…',
      dNoteSaving: 'Сохраняю…', dNoteSaved: '✓ Сохранено', dNoteCleared: 'Заметка удалена',
      dHistLocal: 'Последние сообщения (Twitch, локально)',
      dHistMem: 'Сообщения за этот запуск (только в памяти)',
      dHistEmpty: 'Сообщений пока нет.', dDeleted: '[удалено]',
      modOkDel: 'Сообщение удалено в чате Twitch',
      modOkTo: '{0}: выдан тайм-аут ({1})',
      modOkBan: '{0}: бан на канале Twitch',
      modOkUnban: '{0}: бан снят',
      modOkPermit: '{0}: разрешена ссылка на {1} с',
      pinnedOk: 'Сообщение закреплено сверху дока',
      fontGroup: 'Размер шрифта чата',
      fontDec: 'Уменьшить шрифт',
      fontInc: 'Увеличить шрифт',
      fontReset: 'Сбросить размер шрифта (14 px)',
      emoteBtn: 'Смайлы и эмодзи',
      epSearch: 'Поиск смайла или эмодзи…',
      epRefresh: 'Обновить списки смайлов',
      epClose: 'Закрыть панель смайлов',
      epLoading: 'Загружаю смайлы…',
      epEmpty: 'Здесь пока нет смайлов.',
      epNoMatch: 'Ничего не найдено.',
      epNeedTwitch: 'Войдите в Twitch в панели бота, чтобы видеть смайлы канала и глобальные Twitch.',
      epRecent: 'Недавние',
      epEmoji: 'Эмодзи',
      epChannel: 'Канал',
      epGlobal: 'Глобальные',
      epEmojiFaces: 'Эмоции',
      epEmojiGestures: 'Жесты и сердца',
      epEmojiStream: 'Стрим и игры',
      epHintClick: 'Клик — вставить в сообщение',
      epMore: 'Показать ещё ({0})',
    },
    en: {
      translate: 'Translate', translating: 'Translating…', translated: 'Translation ready. Review and send.', enterText: 'Enter a message.', translateFailed: 'Translation failed',
      connecting: 'Connecting to the bot…', lost: 'No connection to the bot — reconnecting…',
      empty: 'No messages yet. Messages from connected platforms will appear here.',
      placeholder: 'Message to chat…', send: 'Send', more: 'New messages ↓',
      sent: 'Sent', sentTo: 'Sent: {0}', notSent: 'Not sent',
      tw_off: 'Twitch chat is turned off in the bot panel (“Chat” → “Platforms”)',
      tw_login: 'The bot isn’t signed in to Twitch — open the bot panel',
      tw_scope: 'To read Twitch chat, sign in to Twitch again: bot panel → “Chat” → “Platforms” → “Sign in again”',
      tw_write: 'To write to Twitch chat, sign in to Twitch again (bot panel → “Chat” → “Platforms”)',
      yt_off: 'YouTube is off', yt_live: 'YouTube chat connected', yt_search: 'No YouTube stream found',
      yt_login: 'YouTube: sign in in the bot panel (“Chat” → “Platforms”)', yt_conf: 'YouTube isn’t set up',
      screen_all: 'The combined chat is shown on stream (a risk under Twitch rules)', screen_tw: 'Only Twitch chat is shown on stream',
      event: 'Event', b_broadcaster: 'Streamer', b_moderator: 'Moderator', b_vip: 'VIP', b_subscriber: 'Subscriber', b_member: 'Member',
      len: '{0} / {1}', ytLimit: 'YouTube allows up to 200 characters',
      linkWarn: 'A link to another platform: this message won’t go to Twitch (simulcasting rules)',
      modOff: 'Shared chat is turned off in “Modules”',
      pinTag: '📌 Pinned', unpin: 'Unpin', pinBtn: 'Pin to top',
      delBtn: 'Delete message', toBtn: 'Timeout 10m', noteTitle: 'Personal viewer note',
      hoverPauseOn: 'Hover auto-pause is on', hoverPauseOff: 'Hover auto-pause is off',
      hoverPauseBtn: '⏸ Auto-pause', pausedMore: '⏸ Paused · {0} new ↓',
      emotesTitle: 'Loaded emotes: 7TV ({0}), BTTV ({1}), FFZ ({2})',
      dLoading: 'Loading viewer card…', dClose: 'Close',
      dFollower: 'Follower since {0}', dNotFollower: 'Not in follower cache',
      dSub: 'Subscriber Tier {0}', dSubGift: 'Gifted sub Tier {0}',
      dYtMeta: 'YouTube · messages are kept in memory only (YouTube rules)',
      dRedeems: 'Redeems', dMods: 'Mod log',
      dModTitle: 'Quick Twitch moderation',
      dTo1m: '⏱ 1m', dTo10m: '⏱ 10m', dTo1h: '⏱ 1h',
      dBan: '⛔ Ban', dBanArm: 'Click again: BAN', dUnban: '✓ Unban', dPermit: '🔗 !permit',
      dDelMsg: '🗑 Delete message', dPinMsg: '📌 Pin', dProfile: 'Twitch profile ↗',
      dNoteTitle: 'Personal note (local only)',
      dNotePh: 'E.g. came from a raid, loves horror games, Discord friend…',
      dNoteSaving: 'Saving…', dNoteSaved: '✓ Saved', dNoteCleared: 'Note cleared',
      dHistLocal: 'Recent messages (Twitch, local)',
      dHistMem: 'Messages this session (in-memory only)',
      dHistEmpty: 'No messages yet.', dDeleted: '[deleted]',
      modOkDel: 'Message deleted from Twitch chat',
      modOkTo: '{0}: timed out ({1})',
      modOkBan: '{0}: banned from channel',
      modOkUnban: '{0}: unbanned',
      modOkPermit: '{0}: link permitted for {1}s',
      pinnedOk: 'Message pinned to top of dock',
      fontGroup: 'Chat font size',
      fontDec: 'Decrease font size',
      fontInc: 'Increase font size',
      fontReset: 'Reset font size (14 px)',
      emoteBtn: 'Emotes & emoji',
      epSearch: 'Search emotes or emoji…',
      epRefresh: 'Refresh emote lists',
      epClose: 'Close emote picker',
      epLoading: 'Loading emotes…',
      epEmpty: 'No emotes here yet.',
      epNoMatch: 'No matches found.',
      epNeedTwitch: 'Sign in to Twitch in the bot panel to load channel and global Twitch emotes.',
      epRecent: 'Recent',
      epEmoji: 'Emoji',
      epChannel: 'Channel',
      epGlobal: 'Global',
      epEmojiFaces: 'Faces',
      epEmojiGestures: 'Gestures & hearts',
      epEmojiStream: 'Stream & gaming',
      epHintClick: 'Click to insert into message',
      epMore: 'Show more ({0})',
    },
  };

  var lang = 'ru';
  try { if (localStorage.getItem('tab-lang') === 'en') lang = 'en'; } catch (e) { /* нет хранилища */ }

  function t(key, args) {
    var s = (TEXT[lang] && TEXT[lang][key]) || TEXT.ru[key] || key;
    if (args) for (var i = 0; i < args.length; i++) s = s.split('{' + i + '}').join(String(args[i]));
    return s;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  var SVG = 'http://www.w3.org/2000/svg';
  var ICONS = {
    twitch: 'M4.3 2 3 5.4V19h4.6v2.5h2.6l2.5-2.5h3.7l5-5V2H4.3zm15.1 11.2-2.9 2.9h-4.6l-2.5 2.5v-2.5H5.5V3.7h13.9v9.5zM15.9 6.8v5h-1.7v-5h1.7zm-4.6 0v5H9.6v-5h1.7z',
    youtube: 'M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4A2.5 2.5 0 0 0 2.4 7.2 26 26 0 0 0 2 12a26 26 0 0 0 .4 4.8 2.5 2.5 0 0 0 1.8 1.8C5.8 19 12 19 12 19s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8A26 26 0 0 0 22 12a26 26 0 0 0-.4-4.8zM10 15V9l5.2 3L10 15z',
    kick: 'M2 3h7v5h3V5h3V2h7v7h-3v3h-3v1h3v3h3v6h-7v-3h-3v-3H9v6H2z',
    vk: 'M1 5h4c.3 5.2 2.4 8.3 4.5 9.1V5h3.8v5.3c2-.2 4.2-2.7 5-5.3H22c-.6 3.1-3.1 6.1-5.1 7.3 2 1 4.9 3.7 6.1 7.1h-4.1c-1-2.5-3.4-5.1-5.6-5.4v5.4h-.6C5.4 19.4 1.4 14.4 1 5z',
    send: 'M3 20.5 21.5 12 3 3.5v6.6L15 12 3 13.9v6.6z',
  };
  function icon(name, cls) {
    var s = document.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('class', 'ic ' + (cls || ''));
    s.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', ICONS[name]);
    p.setAttribute('fill', 'currentColor');
    s.appendChild(p);
    return s;
  }

  // Ники YouTube без цвета — цвет из палитры по имени (одинаковый для одного зрителя).
  var NICK = ['#FF7A7A', '#FFB547', '#7BD88F', '#5BC8FF', '#B58CFF', '#FF8AD8', '#4DD8C8', '#F5D76E'];
  function nickColor(m) {
    if (m.color) return m.color;
    var h = 0;
    for (var i = 0; i < m.user.length; i++) h = (h * 31 + m.user.charCodeAt(i)) | 0;
    return NICK[Math.abs(h) % NICK.length];
  }

  var BADGE_TEXT = { broadcaster: '★', moderator: 'M', vip: 'V', subscriber: 'S', member: 'S' };

  function platformIcon(platform) {
    var pi = el('span', 'pi');
    pi.title = { twitch: 'Twitch', youtube: 'YouTube', kick: 'Kick', vk: 'VK Video Live' }[platform] || platform;
    pi.setAttribute('role', 'img');
    pi.setAttribute('aria-label', pi.title);
    if (ICONS[platform]) pi.appendChild(icon(platform));
    else pi.textContent = pi.title;
    return pi;
  }

  function userKeyOf(m) {
    return String(m.userId || m.login || m.user || '').trim().toLowerCase();
  }

  /** Док использует одну строку, экран — отдельную строку для имени и значков. */
  function messageEl(m, opts) {
    var row = el('div', 'msg p-' + m.platform + (m.kind !== 'msg' ? ' k-' + m.kind : ''));
    row.dataset.id = m.platform + ':' + m.id;
    row.dataset.platform = m.platform;
    row.dataset.msgId = m.id;
    row.dataset.userId = m.userId || '';
    row.dataset.login = m.login || '';
    row.dataset.user = m.user || '';
    row.dataset.userKey = userKeyOf(m);
    opts = opts || {};
    var head = opts.overlay ? row.appendChild(el('div', 'msg-head')) : row;
    var badges = m.badges || [];
    var nick = opts.interactive ? el('button', 'nick nick-btn', m.user) : el('b', 'nick', m.user);
    if (opts.interactive) nick.type = 'button';
    if (opts.platformIcon !== false) head.appendChild(platformIcon(m.platform));
    if (opts.overlay) {
      var role = ['broadcaster', 'moderator', 'vip'].find(function (r) { return badges.includes(r); });
      if (role) row.dataset.role = role;
      nick.style.setProperty('--nick', nickColor(m));
      head.appendChild(nick);
    } else nick.style.color = nickColor(m);
    if (opts.badges) {
      var shown = badges;
      if (opts.overlay) {
        var top = ['broadcaster', 'moderator', 'vip', 'subscriber', 'member'].find(function (r) { return badges.includes(r); });
        shown = top ? [top] : [];
      }
      shown.forEach(function (b) {
        if (!Object.hasOwn(BADGE_TEXT, b)) return;
        var label = t('b_' + b);
        var bd = el('span', 'bd bd-' + b, opts.overlay ? label : BADGE_TEXT[b]);
        bd.title = label;
        head.appendChild(bd);
      });
    }
    if (!opts.overlay) {
      head.appendChild(nick);
      if (opts.interactive) {
        var noteMark = el('span', 'note-ic', '📝');
        noteMark.title = t('noteTitle');
        noteMark.hidden = !opts.hasNote;
        head.appendChild(noteMark);
        head.appendChild(el('span', 'colon', ':'));
      }
    }
    if (opts.overlay && m.kind === 'event') head.appendChild(el('span', 'event-tag', t('event')));
    if (m.amount) head.appendChild(el('span', 'amount', m.amount));
    var txt = el('span', 'txt');
    var parts = m.parts || [];
    if (!parts.length) txt.textContent = m.text;
    else if (parts.length === 1 && !parts[0].e) txt.textContent = parts[0].t;
    else parts.forEach(function (p) {
      if (p.e) {
        var img = document.createElement('img');
        img.className = 'emote';
        img.alt = p.t;
        img.title = p.t;
        img.addEventListener('error', function () { img.replaceWith(el('span', '', p.t)); }, { once: true });
        img.src = p.e;
        txt.appendChild(img);
      } else txt.appendChild(el('span', '', p.t));
    });
    row.appendChild(txt);
    return row;
  }

  function applyTheme(theme) {
    var p = theme === 'neon' || theme === 'midnight' || theme === 'graphite' ? theme : '';
    if (p) document.documentElement.setAttribute('data-palette', p);
    else document.documentElement.removeAttribute('data-palette');
  }

  /** Подключение к /ws/chat с переподключением. handlers: init(m), msg(m), del(platform, ids), clear(platform), status(st), conn(ok). */
  function connect(kind, handlers) {
    var sp = new URLSearchParams(location.search);
    var preview = sp.get('embed') === '1' || sp.get('preview') === '1' || (kind === 'overlay' && sp.get('demo') === '1');
    var query = '?kind=' + kind + (preview ? '&preview=1' : '');
    var ws = null;
    var delay = 1000;
    var seenVersion = '';
    function open() {
      try { ws = new WebSocket('ws://' + location.host + '/ws/chat' + query); } catch (e) { retry(); return; }
      ws.onopen = function () { delay = 1000; handlers.conn(true); };
      ws.onmessage = function (ev) {
        var m = null;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (!m) return;
        if (m.type === 'chat-init') {
          // Бот обновился — загрузить новую версию страницы (OBS сам её не перезагрузит).
          if (m.version) { if (seenVersion && seenVersion !== m.version) { location.reload(); return; } seenVersion = m.version; }
          if (m.lang === 'en' || m.lang === 'ru') { lang = m.lang; try { localStorage.setItem('tab-lang', lang); } catch (e) { /* */ } }
          applyTheme(m.theme);
          handlers.init(m);
        } else if (m.type === 'chat-msg') handlers.msg(m.msg);
        else if (m.type === 'chat-translation' && handlers.translation) handlers.translation(m);
        else if (m.type === 'chat-del') handlers.del(m.platform, m.ids || []);
        else if (m.type === 'chat-clear') handlers.clear(m.platform);
        else if (m.type === 'chat-status') handlers.status(m.status);
        else if (m.type === 'chat-notes' && handlers.notes) handlers.notes(m.noteKeys || []);
      };
      ws.onclose = function () { handlers.conn(false); retry(); };
      ws.onerror = function () { /* придёт onclose */ };
    }
    function retry() {
      ws = null;
      setTimeout(open, delay);
      delay = Math.min(delay * 2, 10000);
    }
    open();
    return { preview: preview };
  }

  /** Удалить строки сообщений из контейнера. platform null — все. */
  function removeRows(box, platform, ids) {
    var want = ids ? ids.map(function (id) { return platform + ':' + id; }) : null;
    Array.prototype.slice.call(box.querySelectorAll('.msg')).forEach(function (r) {
      var key = r.dataset.id || '';
      if (want ? want.indexOf(key) >= 0 : (platform === null || key.indexOf(platform + ':') === 0)) r.parentNode.removeChild(r);
    });
  }

  window.TABChat = { t: t, el: el, icon: icon, messageEl: messageEl, userKeyOf: userKeyOf, nickColor: nickColor, connect: connect, removeRows: removeRows, lang: function () { return lang; } };
})();
