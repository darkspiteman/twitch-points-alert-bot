// Twitch Alert Bot — док общего чата (2.1.0): чат Twitch и YouTube в одной ленте и сообщение сразу во все площадки.
// Док видит только стример (правила Twitch разрешают общий чат для личного использования).
(function () {
  'use strict';
  var C = window.TABChat;
  var t = C.t, el = C.el;
  var list = document.getElementById('list');
  var more = document.getElementById('more');
  var input = document.getElementById('text');
  var sendBtn = document.getElementById('send');
  var result = document.getElementById('result');
  var targetsBox = document.getElementById('targets');
  var MAX = 200;
  var status = null;
  var avail = { twitch: false, youtube: false };
  var chosen = { twitch: true, youtube: true };
  try { var saved = JSON.parse(localStorage.getItem('tab-chat-to') || 'null'); if (saved) chosen = { twitch: saved.twitch !== false, youtube: saved.youtube !== false }; } catch (e) { /* */ }

  var sp = new URLSearchParams(location.search);
  if (sp.get('embed') === '1') document.body.classList.add('embed');

  // Ссылки на другие площадки — как на сервере (src/chat.ts): в Twitch такое сообщение не уйдёт.
  var OTHER = /(?:^|[^a-z0-9-])(?:(?:www\.|m\.)?youtube\.com|youtu\.be|kick\.com|vkvideo\.ru|live\.vkvideo\.ru|vkplay\.live|live\.vkplay\.ru|vk\.com\/video|trovo\.live|rumble\.com|tiktok\.com|goodgame\.ru|wasd\.tv)\b/i;

  function atBottom() { return list.scrollHeight - list.scrollTop - list.clientHeight < 40; }
  function toBottom() { list.scrollTop = list.scrollHeight; more.hidden = true; follow = true; }
  // Лента «прилипает» к низу, пока стример не прокрутил её вверх (смайлики и шрифты догружаются позже и меняют высоту).
  var follow = true;
  list.addEventListener('scroll', function () { follow = atBottom(); if (follow) more.hidden = true; });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (follow) toBottom(); });
  more.addEventListener('click', toBottom);

  function showEmpty() {
    if (!list.querySelector('.msg') && !list.querySelector('.empty')) list.appendChild(el('div', 'empty', t('empty')));
  }

  function add(m, stick) {
    var e = list.querySelector('.empty');
    if (e) list.removeChild(e);
    var row = C.messageEl(m, { badges: true });
    if (m.platform === 'kick' || m.platform === 'vk') row.firstChild.setAttribute('aria-label', row.firstChild.title);
    Array.prototype.forEach.call(row.querySelectorAll('img'), function (img) { img.addEventListener('load', function () { if (follow) toBottom(); }); });
    if (m.translation) row.appendChild(el('div', 'translation', m.translation));
    list.appendChild(row);
    var rows = list.querySelectorAll('.msg');
    for (var i = 0; i < rows.length - MAX; i++) list.removeChild(rows[i]);
    if (stick) toBottom(); else more.hidden = false;
  }

  // ---- состояние площадок ----
  function pill(id, platform, cls, title) {
    var p = document.getElementById(id);
    p.className = 'pf ' + cls;
    p.title = title || '';
    while (p.firstChild) p.removeChild(p.firstChild);
    p.appendChild(C.icon(platform));
    p.appendChild(document.createTextNode(platform === 'twitch' ? 'Twitch' : 'YouTube'));
  }

  function renderStatus() {
    if (!status) return;
    var notes = document.getElementById('notes');
    while (notes.firstChild) notes.removeChild(notes.firstChild);
    var note = function (text, bad) { notes.appendChild(el('div', 'note' + (bad ? ' bad' : ''), text)); };

    var tw = status.twitch;
    if (!tw.enabled) pill('pf-twitch', 'twitch', '', t('tw_off'));
    else if (!tw.loggedIn) { pill('pf-twitch', 'twitch', 'bad', t('tw_login')); note(t('tw_login'), true); }
    else if (!tw.read) { pill('pf-twitch', 'twitch', 'warn', t('tw_scope')); note(t('tw_scope')); }
    else pill('pf-twitch', 'twitch', 'ok', tw.login);

    var yt = status.youtube;
    var ytPill = document.getElementById('pf-youtube');
    ytPill.hidden = !yt.enabled;
    if (yt.enabled) {
      if (!yt.configured) { pill('pf-youtube', 'youtube', 'bad', t('yt_conf')); note(t('yt_login'), true); }
      else if (yt.auth.status !== 'ok') { pill('pf-youtube', 'youtube', 'bad', yt.auth.message); note(t('yt_login'), true); }
      else {
        var ph = yt.chat.phase;
        var cls = ph === 'live' ? 'ok' : ph === 'searching' ? 'warn' : ph === 'quota' || ph === 'error' ? 'bad' : '';
        pill('pf-youtube', 'youtube', cls, ph === 'live' ? (yt.chat.title || t('yt_live')) : (yt.chat.message || t('yt_search')));
        if (ph === 'quota' || ph === 'error') note(yt.chat.message, true);
      }
    }

    var screen = document.getElementById('screen');
    screen.hidden = status.overlay === 'off';
    screen.className = 'screen' + (status.overlay === 'all' ? ' risk' : '');
    screen.textContent = status.overlay === 'all' ? t('screen_all') : t('screen_tw');

    avail.twitch = tw.enabled && tw.loggedIn && tw.write;
    avail.youtube = yt.enabled && yt.configured && yt.auth.status === 'ok';
    renderTargets();
    if (tw.enabled && tw.loggedIn && tw.read && !tw.write) note(t('tw_write'));
  }

  function renderTargets() {
    while (targetsBox.firstChild) targetsBox.removeChild(targetsBox.firstChild);
    ['twitch', 'youtube'].forEach(function (p) {
      if (p === 'youtube' && status && !status.youtube.enabled) return;
      var b = el('button', 'target t-' + p);
      b.type = 'button';
      b.disabled = !avail[p];
      b.setAttribute('aria-pressed', chosen[p] && avail[p] ? 'true' : 'false');
      b.appendChild(C.icon(p));
      b.appendChild(document.createTextNode(p === 'twitch' ? 'Twitch' : 'YouTube'));
      b.addEventListener('click', function () {
        chosen[p] = !chosen[p];
        try { localStorage.setItem('tab-chat-to', JSON.stringify(chosen)); } catch (e) { /* */ }
        renderTargets();
        hint();
      });
      targetsBox.appendChild(b);
    });
    sendBtn.disabled = !targets().twitch && !targets().youtube;
  }

  function targets() { return { twitch: chosen.twitch && avail.twitch, youtube: chosen.youtube && avail.youtube }; }

  function setResult(text, cls) { result.textContent = text || ''; result.className = 'result' + (cls ? ' ' + cls : ''); }

  /** Подсказки при вводе: длина для YouTube, ссылка на другую площадку для Twitch. */
  function hint() {
    var v = input.value;
    var to = targets();
    if (to.twitch && OTHER.test(v)) setResult(t('linkWarn'), 'warn');
    else if (to.youtube && Array.from(v).length > 200) setResult(t('ytLimit') + ' (' + t('len', [Array.from(v).length, 200]) + ')', 'warn');
    else if (result.className.indexOf('warn') >= 0) setResult('');
  }
  input.addEventListener('input', hint);

  var translateButton = document.getElementById('translate');
  var draftRevision = 0;
  input.addEventListener('input', function () { draftRevision++; if (translateButton.disabled) setResult(''); });
  translateButton.addEventListener('click', async function () {
    var original = input.value;
    if (busy) return;
    if (!original.trim()) { setResult(t('enterText'), 'bad'); return; }
    var revision = ++draftRevision;
    translateButton.disabled = true;
    setResult(t('translating'));
    try {
      var response = await fetch('/api/chat/translate', { method: 'POST', headers: { 'x-tab-request': '1', 'content-type': 'application/json' }, body: JSON.stringify({ text: original }) });
      var data = await response.json();
      if (revision !== draftRevision || input.value !== original || input.disabled) return;
      if (!response.ok) throw new Error(data.error || 'HTTP ' + response.status);
      input.value = data.text;
      hint(); setResult(t('translated'), 'ok');
    } catch (e) { if (revision === draftRevision) setResult(t('translateFailed') + ': ' + e.message, 'bad'); }
    finally { translateButton.disabled = input.disabled; }
  });
  var busy = false;
  function send() {
    var text = input.value.trim();
    var to = targets();
    if (!text || busy || (!to.twitch && !to.youtube)) return;
    var sendRevision = ++draftRevision;
    busy = true;
    sendBtn.disabled = true;
    fetch('/api/chat/send', { method: 'POST', headers: { 'x-tab-request': '1', 'content-type': 'application/json' }, body: JSON.stringify({ text: text, twitch: to.twitch, youtube: to.youtube }) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j; }); })
      .then(function (j) {
        var ok = j.results.filter(function (x) { return x.ok; });
        var bad = j.results.filter(function (x) { return !x.ok; });
        if (ok.length && draftRevision === sendRevision) input.value = '';
        var name = function (x) { return x.platform === 'twitch' ? 'Twitch' : 'YouTube'; };
        if (!bad.length) setResult(t('sentTo', [ok.map(name).join(', ')]), 'ok');
        else setResult((ok.length ? t('sentTo', [ok.map(name).join(', ')]) + '. ' : '') + bad.map(function (x) { return name(x) + ': ' + x.error; }).join(' · '), 'bad');
      }, function (e) { setResult(t('notSent') + ': ' + e.message, 'bad'); })
      .then(function () { busy = false; renderTargets(); input.focus(); });
  }
  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });

  function applyTexts() {
    translateButton.textContent = t('translate');
    input.placeholder = t('placeholder');
    sendBtn.title = t('send');
    sendBtn.setAttribute('aria-label', t('send'));
    if (!sendBtn.firstChild) sendBtn.appendChild(C.icon('send'));
    more.textContent = t('more');
    document.documentElement.lang = C.lang();
  }
  applyTexts();

  var conn = document.getElementById('conn');
  conn.textContent = t('connecting');
  conn.hidden = false;

  C.connect('dock', {
    init: function (m) {
      applyTexts();
      while (list.firstChild) list.removeChild(list.firstChild);
      (m.messages || []).forEach(function (x) { add(x, true); });
      showEmpty();
      toBottom();
      status = m.status;
      renderStatus();
    },
    msg: function (m) { add(m, atBottom()); },
    translation: function (m) {
      var rows = list.querySelectorAll('.msg');
      for (var row of rows) if (row.dataset.id === m.platform + ':' + m.id) {
        var existing = row.querySelector('.translation');
        if (existing) existing.textContent = m.text;
        else row.appendChild(el('div', 'translation', m.text));
        if (follow) toBottom();
        break;
      }
    },
    del: function (platform, ids) { C.removeRows(list, platform, ids); showEmpty(); },
    clear: function (platform) { C.removeRows(list, platform, null); showEmpty(); },
    status: function (st) { status = st; renderStatus(); },
    conn: function (ok) { conn.hidden = ok; conn.textContent = t('lost'); },
  });
})();
