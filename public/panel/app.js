// Twitch Alert Bot — панель управления.
// Все пользовательские строки выводятся только через textContent (защита от XSS).
(function () {
  'use strict';

  // Перевод: T(русский текст, [подстановки]) — английский берётся из словаря в i18n.js.
  var T = I18N.t;

  // ---------------- утилиты ----------------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else if (k === 'value') el.value = v;
        else if (k === 'checked') el.checked = !!v;
        else if (k === 'style') el.style.cssText = v; // CSSOM разрешён CSP, атрибут style — нет
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  // Сохранение прокрутки при перерисовке страницы/карточек, чтобы экран не улетал наверх.
  var scrollLock = { raf: 0, x: 0, y: 0, els: [] };
  var suppressScrollLock = false;
  function releaseScrollLock(restore) {
    if (scrollLock.raf) { cancelAnimationFrame(scrollLock.raf); scrollLock.raf = 0; }
    var els = scrollLock.els;
    var x = scrollLock.x, y = scrollLock.y;
    scrollLock.els = [];
    for (var i = 0; i < els.length; i++) els[i].el.style.minHeight = els[i].prev;
    if (restore) window.scrollTo(x, y);
  }
  function clear(el) {
    if (!suppressScrollLock && el && el.firstChild && (window.scrollY > 0 || window.scrollX > 0) &&
        el.closest && el.closest('main') && !el.closest('.modal')) {
      var rectH = el.offsetHeight;
      if (rectH > 40) {
        if (!scrollLock.raf) {
          scrollLock.x = window.scrollX;
          scrollLock.y = window.scrollY;
          scrollLock.raf = requestAnimationFrame(function () {
            scrollLock.raf = 0;
            releaseScrollLock(true);
          });
        }
        var seen = false;
        for (var i = 0; i < scrollLock.els.length; i++) if (scrollLock.els[i].el === el) { seen = true; break; }
        if (!seen) {
          scrollLock.els.push({ el: el, prev: el.style.minHeight });
          el.style.minHeight = rectH + 'px';
        }
      }
    }
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  }
  function $(id) { return document.getElementById(id); }

  // ---------------- элементы оформления (2.0.0) ----------------
  var SVG_NS = 'http://www.w3.org/2000/svg';
  /** Значок из набора в index.html (<symbol id="i-…">). */
  function icon(name, cls) {
    var s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
    s.setAttribute('aria-hidden', 'true');
    var u = document.createElementNS(SVG_NS, 'use');
    u.setAttribute('href', '#i-' + name);
    s.appendChild(u);
    return s;
  }
  /** Кнопка со значком: btn('play', 'Тест', { class: 'small', onclick }). */
  function btn(ic, text, attrs) {
    return h('button', attrs || null, ic ? icon(ic, ic === 'play' ? 'f' : '') : null, text);
  }
  /** Заголовок страницы: название, пояснение, кнопки справа. */
  function pageHead(title, sub, actions, extra) {
    return h('header', { class: 'ph' },
      h('div', null, h('h1', null, title, extra || null), sub ? h('p', { class: 'ph-sub', text: sub }) : null),
      actions && actions.length ? h('div', { class: 'ph-act' }, actions) : null);
  }
  /** Вкладки страницы: list = [[id, текст, счётчик?]]. */
  function moveTabInk(bar) {
    if (!bar) bar = document.querySelector('.page:not([hidden]) .pagetabs');
    if (!bar) return;
    var active = bar.querySelector('button.active');
    var ink = bar.querySelector('.tab-ink');
    if (!active || !ink) return;
    ink.style.width = active.offsetWidth + 'px';
    ink.style.transform = 'translateX(' + active.offsetLeft + 'px)';
  }
  function pageTabs(list, cur, pick) {
    var ink = h('div', { class: 'tab-ink' });
    var bar = h('div', { class: 'pagetabs', role: 'tablist' }, list.map(function (t) {
      return h('button', { role: 'tab', class: t[0] === cur ? 'active' : '', 'aria-selected': t[0] === cur ? 'true' : 'false', onclick: function () { pick(t[0]); } },
        t[1], t[2] !== undefined && t[2] !== null ? h('span', { class: 'cnt', text: String(t[2]) }) : null);
    }), ink);
    requestAnimationFrame(function () { moveTabInk(bar); });
    return bar;
  }
  /** Выключатель (checkbox в виде тумблера). */
  function toggle(checked, onchange, label) {
    var inp = h('input', { type: 'checkbox', class: 'toggle', checked: checked, 'aria-label': label || null });
    inp.addEventListener('change', function () { onchange(inp.checked, inp); });
    return inp;
  }
  /** Строка настройки: название и пояснение слева, выключатель справа. */
  function opt(title, hint, control) {
    return h('div', { class: 'opt' }, h('div', null, h('div', { class: 'opt-t', text: title }), hint ? h('div', { class: 'hint', text: hint }) : null), control);
  }
  function settingToggle(title, key, hint) {
    return opt(title, hint, toggle(!!S.settings[key], function (v) { saveSetting(key, v); }, title));
  }
  /** Перейти на страницу (и вкладку). */
  function goTo(p, tab) {
    if (p === 'rewards' || p === 'events' || p === 'voice') {
      TABS.alerts = p;
      p = 'alerts';
    } else if (tab) {
      TABS[p] = tab;
    }
    if (location.hash === '#' + p) go(); else location.hash = p;
  }
  function goLink(text, p, tab) {
    return h('a', { href: '#' + p, text: text, onclick: function (e) { e.preventDefault(); goTo(p, tab); } });
  }

  function toast(text, kind) {
    var t = h('div', { class: 'toast ' + (kind || '') , text: text });
    $('toasts').appendChild(t);
    setTimeout(function () { t.remove(); }, kind === 'bad' ? 7000 : 3500);
  }

  function api(method, path, body, extraHeaders) {
    var headers = { 'x-tab-request': '1' };
    if (body !== undefined && !(body instanceof Blob) && !(body instanceof ArrayBuffer)) headers['Content-Type'] = 'application/json';
    if (extraHeaders) for (var k in extraHeaders) headers[k] = extraHeaders[k];
    return fetch(path, {
      method: method, headers: headers,
      body: body === undefined ? undefined : (body instanceof Blob || body instanceof ArrayBuffer ? body : JSON.stringify(body)),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || (T('Ошибка HTTP {0}', [r.status])));
        return j;
      });
    }, function () { throw new Error(T('Нет связи с ботом. Проверьте, что он запущен.')); });
  }
  function post(path, body) { return api('POST', path, body === undefined ? {} : body); }

  function act(promise, okText) {
    return promise.then(function (r) { if (okText) toast(okText, 'ok'); return r; }, function (e) { toast(e.message, 'bad'); throw e; });
  }

  function fmtTime(ts) { return new Date(ts).toLocaleTimeString(I18N.locale()); }
  function fmtDateTime(ts) { return new Date(ts).toLocaleString(I18N.locale()); }
  function fmtSize(b) { return b > 1048576 ? T('{0} МБ', [(b / 1048576).toFixed(1)]) : T('{0} КБ', [Math.max(1, Math.round(b / 1024))]); }
  function fmtDur(ms) { if (!ms) return '—'; var s = ms / 1000; return s < 60 ? T('{0} с', [s.toFixed(1)]) : T('{0} мин {1} с', [Math.floor(s / 60), Math.round(s % 60)]); }
  function ago(ts) { if (!ts) return T('никогда'); var s = Math.round((Date.now() - ts) / 1000); return s < 60 ? T('{0} с назад', [s]) : T('{0} мин назад', [Math.round(s / 60)]); }

  // ---------------- состояние ----------------
  var S = null; // полный state с сервера
  var page = 'pult';
  // Открытые вкладки страниц (2.0.0).
  // Публичная страница бота и политика конфиденциальности — для экрана «Branding» в Google Cloud (чат YouTube).
  var YT_HOME = 'https://github.com/darkspiteman/twitch-points-alert-bot';
  var YT_PRIVACY = YT_HOME + '/blob/main/PRIVACY.md';
  var TABS = { stream: 'now', chat: 'chat', alerts: 'rewards', media: 'files', settings: 'main', log: 'events', moments: 'list', obs: 'setup' };
  // Старые адреса страниц (закладки, ссылки из прошлых версий).
  var PAGE_ALIASES = { home: ['pult'], stats: ['stream'], find: ['media', 'find'], commands: ['chat', 'cmds'], rewards: ['alerts', 'rewards'], events: ['alerts', 'events'], voice: ['alerts', 'voice'] };
  var ws = null;
  var probed = {};
  var bootVersion = '';

  function load() {
    return api('GET', '/api/state').then(function (s) {
      // Бот обновился — загружаем новую версию панели целиком.
      if (bootVersion && s.status.version !== bootVersion) { location.reload(); return; }
      bootVersion = s.status.version;
      S = s;
      $('conn-banner').hidden = true;
      applyPalette();
      applyAppearance();
      applyLanguage();
      render();
      renderUpdateUi();
      probeMedia();
    }, function (e) {
      $('conn-banner').hidden = false;
      $('conn-banner').textContent = e.message;
    });
  }

  var reloadTimer = null;
  function reloadSoon() { clearTimeout(reloadTimer); reloadTimer = setTimeout(load, 250); }

  function connectWs() {
    ws = new WebSocket('ws://' + location.host + '/ws/panel');
    ws.onopen = function () { $('conn-banner').hidden = true; load(); };
    ws.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!S) return;
      if (m.type === 'status') {
        S.status = m.status;
        if (typeof m.status.tts === 'boolean') S.settings.ttsEnabled = m.status.tts; // озвучку могли переключить в доке или на телефоне
        renderSide();
        if (page === 'pult') { renderPultTop(); renderAttention(); renderLiveBar(); }
        if (page === 'settings') renderAuthBox(); if (page === 'obs') renderObsStates();
      }
      else if (m.type === 'queue') { S.queue = m.queue; renderSide(); if (page === 'pult') { renderQueue(); renderLiveBar(); } }
      else if (m.type === 'event') { S.events.unshift(m.event); S.events = S.events.slice(0, 200); if (page === 'pult') renderAttention(); if (page === 'log' && TABS.log === 'events') renderLog(); }
      else if (m.type === 'invalidate' && m.what === 'counters') { if (page === 'stream' && TABS.stream === 'counters') renderCountersCard(); }
      else if (m.type === 'invalidate' && m.what === 'stream-alerts') {
        api('GET', '/api/stream-alerts').then(function (d) {
          S.streamAlerts = d;
          var ae2 = document.activeElement;
          if (page === 'alerts' && TABS.alerts === 'events' && !(ae2 && $('page-alerts').contains(ae2) && /INPUT|TEXTAREA|SELECT/.test(ae2.tagName))) renderStreamAlerts();
        }, function () {});
      }
      else if (m.type === 'invalidate' && m.what === 'twitch-channel') {
        if (page === 'stream' && TABS.stream === 'channel') loadTwitchChannel(false, true);
        else S.twitchChannel = null;
      }
      else if (m.type === 'invalidate') reloadSoon();
      else if (m.type === 'chat') { S.chat = m.chat; if (page === 'chat') renderChatParts(); if (page === 'obs') renderObsStates(); }
      else if (m.type === 'chatbot') { chatBotMem.data = m.chatbot; if (page === 'chat' && TABS.chat === 'bot' && !chatBotMem.editing) renderChat(); }
      else if (m.type === 'chatmod') { chatModMem.data = m.chatmod; var am = document.activeElement; if (page === 'chat' && TABS.chat === 'mod' && !(am && $('page-chat').contains(am) && /INPUT|TEXTAREA|SELECT/.test(am.tagName))) renderChat(); }
      else if (m.type === 'moments') {
        S.moments = m.moments;
        var ae = document.activeElement;
        if (page === 'moments' && !(ae && $('page-moments').contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName))) renderMoments();
        else if (page === 'pult') { renderMomentsPult(); renderLiveBar(); }
      }
      else if (m.type === 'actions') {
        var wasSig = actionsSig(S.actions), wasObs = S.actions ? S.actions.obs.state : '';
        S.actions = m.actions;
        if (page === 'actions') {
          if (m.actions.obs.state === 'ok' && wasObs !== 'ok') { INV = null; loadInventory(true); }
          if (actionsSig(m.actions) !== wasSig) renderActions(); else updateActionsLive();
        } else if (page === 'pult') renderActionsPult();
      }
      else if (m.type === 'remote') remoteWsUpdate(m.remote);
      else if (m.type === 'update') { S.update = m.update; renderUpdateUi(); if (page === 'settings' && TABS.settings === 'system') renderSettings(); }
    };
    ws.onclose = function () {
      $('conn-banner').hidden = false;
      $('conn-banner').textContent = S && S.update && S.update.step === 'restart' ? T('Бот перезапускается после обновления…') : T('Нет связи с ботом. Переподключение…');
      setTimeout(connectWs, 2000);
    };
  }

  // Проверка медиафайлов в браузере: длительность и возможность воспроизведения.
  function probeMedia() {
    if (!S || !ws || ws.readyState !== 1) return;
    S.media.forEach(function (m) {
      if (probed[m.id] || m.kind === 'image' || m.source === 'klipy' || (m.duration_ms > 0 && m.status !== 'broken')) return;
      probed[m.id] = true;
      var el = document.createElement(m.kind === 'video' ? 'video' : 'audio');
      el.preload = 'metadata';
      el.muted = true;
      var done = false;
      var report = function (ok, msg) {
        if (done) return; done = true;
        ws.send(JSON.stringify({ type: 'probe', mediaId: m.id, ok: ok, durationMs: ok ? Math.round(el.duration * 1000) : 0, message: msg || '' }));
        el.removeAttribute('src'); el.load();
      };
      el.addEventListener('loadedmetadata', function () {
        // Видео, у которого браузер читает только звук (видеокодек не поддерживается), — картинки не будет.
        if (m.kind === 'video' && !el.videoWidth) { report(false, 'браузер читает из файла только звук, картинку — нет (видеокодек не поддерживается)'); return; }
        report(isFinite(el.duration) && el.duration > 0, 'неизвестная длительность');
      });
      el.addEventListener('error', function () { report(false, el.error ? 'код ' + el.error.code : 'ошибка'); });
      setTimeout(function () { report(false, 'превышено время проверки'); }, 15000);
      el.src = '/media/' + m.id;
    });
  }

  // ---------------- язык ----------------
  var NAV = { sub: 'оповещения о наградах', search: 'Поиск…', 'g-live': 'Во время стрима', pult: 'Эфир', stream: 'Стрим', chat: 'Чат', 'g-content': 'Контент', alerts: 'Оповещения', rewards: 'Награды', events: 'События Twitch', media: 'Медиатека', voice: 'Озвучка', actions: 'Действия', moments: 'Моменты', remote: 'Пульт с телефона', modules: 'Модули', 'g-connect': 'Подключения', 'g-system': 'Система', settings: 'Настройки', log: 'Журнал', help: 'Помощь', support: 'Поддержать автора', 'support-short': 'Поддержать', 'g-conn': 'Подключения' };
  var langAutoSaved = false;

  /** Язык из настроек бота. Не выбран (новая установка) — подбираем по языку браузера и сохраняем выбор. */
  function applyLanguage() {
    var want = S.settings.language;
    if (want !== 'ru' && want !== 'en') {
      want = I18N.detect();
      if (!langAutoSaved) {
        langAutoSaved = true;
        post('/api/settings', { language: want }).then(function (r) { S.settings = r.settings; }, function () { /* повторим при следующей загрузке */ });
      }
    }
    if (want !== I18N.lang()) I18N.setLang(want);
    renderStatic();
  }

  /** Тексты из index.html и переключатель языка в боковой панели. */
  function renderStatic() {
    document.documentElement.lang = I18N.lang();
    document.querySelectorAll('[data-nav]').forEach(function (el) { if (NAV[el.dataset.nav]) el.textContent = T(NAV[el.dataset.nav]); });
    var box = $('lang-switch');
    if (!box) return;
    clear(box);
    I18N.languages.forEach(function (l) {
      box.appendChild(h('button', { class: 'small' + (I18N.lang() === l.id ? ' active' : ''), text: l.short, title: l.name, 'aria-pressed': I18N.lang() === l.id ? 'true' : 'false',
        onclick: function () { setLanguage(l.id); } }));
    });
  }

  /** Смена языка: сохраняется в боте (сообщения сервера, overlay, трей) и сразу применяется без перезапуска. */
  function setLanguage(l) {
    if (l === I18N.lang() && S && S.settings.language === l) return;
    I18N.setLang(l);
    renderStatic();
    render();
    if (!S) return;
    return act(post('/api/settings', { language: l })).then(function (r) { S.settings = r.settings; load(); }, function () { load(); });
  }

  // ---------------- Модули (2.10.0) ----------------
  /**
   * Включён ли модуль (страница «Модули»).
   * Всё, что прячется для выключенного модуля, спрашивает только эту функцию — так проще перенести блоки (например, Telegram).
   */
  function moduleOn(name) {
    if (!S || !S.settings) return true;
    var m = S.settings.modules || {};
    return m[name] !== false;
  }
  /** Страница → модуль, без которого её нет в меню. */
  var PAGE_MODULE = { events: 'streamAlerts', voice: 'tts', actions: 'actions', moments: 'moments', remote: 'phone' };
  function pageHidden(p) {
    if (p === 'chat') return !moduleOn('multichat') && !moduleOn('chatBot');
    return !!PAGE_MODULE[p] && !moduleOn(PAGE_MODULE[p]);
  }
  function applyNavModules() {
    document.querySelectorAll('.sidebar a[data-page]').forEach(function (a) { a.hidden = pageHidden(a.dataset.page); });
  }

  // ---------------- навигация ----------------
  function go() {
    var prev = page;
    page = (location.hash || '#pult').slice(1);
    var alias = PAGE_ALIASES[page];
    if (alias) { if (alias[1]) TABS[alias[0]] = alias[1]; history.replaceState(null, '', '#' + alias[0]); page = alias[0]; }
    if (!$('page-' + page)) page = 'pult';
    if (S && pageHidden(page)) { page = 'pult'; history.replaceState(null, '', '#pult'); }
    document.querySelectorAll('.sidebar a[data-page]').forEach(function (a) { a.classList.toggle('active', a.dataset.page === page); });
    document.querySelectorAll('.page').forEach(function (p) { p.hidden = p.id !== 'page-' + page; });
    if (prev !== page) {
      if (prev === 'stream' && window.TABStudio) window.TABStudio.unmount();
      releaseScrollLock(false);
      window.scrollTo(0, 0);
    }
    if (prev !== page) {
      suppressScrollLock = true;
      try { render(); } finally { suppressScrollLock = false; }
    } else {
      render();
    }
  }
  window.addEventListener('hashchange', go);

  function render() {
    if (!S) return;
    if (pageHidden(page)) { history.replaceState(null, '', '#pult'); go(); return; } // страница выключенного модуля — на главную
    applyNavModules();
    renderSide();
    if (page !== 'stream' && window.TABStudio && window.TABStudio.isMounted()) window.TABStudio.unmount();
    if (page === 'pult') renderPult();
    else if (page === 'stream') renderStream();
    else if (page === 'chat') renderChat();
    else if (page === 'alerts') renderAlerts();
    else if (page === 'rewards') renderRewards();
    else if (page === 'events') renderStreamAlerts();
    else if (page === 'media') renderMedia();
    else if (page === 'voice') renderVoice();
    else if (page === 'actions') renderActions();
    else if (page === 'moments') renderMoments();
    else if (page === 'remote') renderRemote();
    else if (page === 'modules') renderModules();
    else if (page === 'obs') renderObs();
    else if (page === 'settings') renderSettings();
    else if (page === 'log') renderLog();
    else if (page === 'help') renderHelp();
    else if (page === 'support') renderSupport();
  }

  /** Палитра, уровень анимаций и ширина панели — из настроек бота (2.0.0 / 2.46.0). */
  function applyPalette(saved) {
    var p = saved || (S && S.settings.panelTheme) || 'amethyst';
    if (p !== 'amethyst') document.documentElement.setAttribute('data-palette', p);
    else document.documentElement.removeAttribute('data-palette');
    if (!saved) { try { localStorage.setItem('tab-palette', p); } catch (e) { /* */ } }
  }
  function applyAppearance(savedMotion, savedWidth) {
    var mot = savedMotion || (S && S.settings.panelMotion) || 'calm';
    var w = savedWidth || (S && S.settings.panelWidth) || 'wide';
    document.documentElement.setAttribute('data-motion', mot);
    document.documentElement.setAttribute('data-width', w);
    if (!savedMotion) { try { localStorage.setItem('tab-motion', mot); } catch (e) { /* */ } }
    if (!savedWidth) { try { localStorage.setItem('tab-width', w); } catch (e) { /* */ } }
  }
  function applySidebarCollapsed(collapsed) {
    var lay = $('app-layout');
    if (!lay) return;
    lay.classList.toggle('collapsed', !!collapsed);
    try { localStorage.setItem('tab-sidebar-collapsed', collapsed ? '1' : '0'); } catch (e) { /* */ }
    setTimeout(function () { moveTabInk(); }, 250);
  }
  try { var savedPalette = localStorage.getItem('tab-palette'); if (savedPalette) applyPalette(savedPalette); } catch (e) { /* */ }
  try { applyAppearance(localStorage.getItem('tab-motion'), localStorage.getItem('tab-width')); } catch (e) { /* */ }
  try { if (localStorage.getItem('tab-sidebar-collapsed') === '1' && $('app-layout')) $('app-layout').classList.add('collapsed'); } catch (e) { /* */ }

  // ---------------- статусы ----------------
  function twitchView(st) {
    var a = st.auth;
    if (a.status === 'ok') return { cls: 'ok', text: T('Подключён'), detail: a.login };
    if (a.status === 'pending') return { cls: 'warn', text: T('Ожидает подтверждения'), detail: T('Код: {0}', [a.userCode]) };
    if (a.status === 'no_client_id') return { cls: 'bad', text: T('Не настроен'), detail: a.message };
    return { cls: 'bad', text: T('Отключён'), detail: a.message };
  }
  function eventsubView(st) {
    var e = st.eventsub;
    var map = {
      connected: { cls: 'ok', text: T('Активен') },
      subscribing: { cls: 'warn', text: T('Подписка…') },
      connecting: { cls: 'warn', text: T('Подключение…') },
      reconnecting: { cls: 'warn', text: T('Переподключение…') },
      error: { cls: 'bad', text: T('Ошибка') },
      stopped: { cls: '', text: T('Не запущен') },
    };
    var v = map[e.state] || { cls: '', text: e.state };
    v.detail = e.state === 'connected' ? T('Последнее сообщение: {0}', [ago(e.lastMessageAt)])
      : e.state === 'reconnecting' && e.nextRetryAt ? T('Повтор через {0} с{1}', [Math.max(0, Math.round((e.nextRetryAt - Date.now()) / 1000)), (e.lastError ? ' (' + e.lastError + ')' : '')])
      : e.lastError || (st.auth.status !== 'ok' ? T('Требуется вход в Twitch') : '');
    return v;
  }
  // Программа для стрима: OBS Studio или Streamlabs Desktop (у обеих одинаковый Browser Source).
  var APPS = { obs: { name: 'OBS Studio', short: 'OBS' }, streamlabs: { name: 'Streamlabs Desktop', short: 'Streamlabs' } };
  function streamApp() { return S && S.settings.streamApp === 'streamlabs' ? 'streamlabs' : 'obs'; }
  function appName() { return APPS[streamApp()].name; }
  function appShort() { return APPS[streamApp()].short; }
  /** Overlay подключён из Streamlabs, а в настройках выбран OBS — предложить переключить. */
  function streamlabsDetected(st) {
    return streamApp() === 'obs' && st.overlays.some(function (o) { return o.app === 'streamlabs'; });
  }

  function overlayView(st) {
    var n = st.overlays.length;
    var stream = st.overlays.filter(function (o) { return o.isObs; });
    var sl = stream.filter(function (o) { return o.app === 'streamlabs'; }).length;
    var obs = stream.length - sl;
    if (!n) return { cls: 'bad', text: T('Не подключён'), detail: streamApp() === 'streamlabs' ? T('Добавьте «Веб-источник» в Streamlabs Desktop') : T('Добавьте источник «Браузер» в OBS Studio') };
    var parts = [];
    if (obs) parts.push('OBS: ' + obs);
    if (sl) parts.push('Streamlabs: ' + sl);
    if (n > stream.length) parts.push(T('браузер: {0}', [(n - stream.length)]));
    if (stream.length > 1) return { cls: 'warn', text: T('Подключено: {0}', [n]), detail: T('Внимание: {0} источника ({1}) — звук может дублироваться', [stream.length, parts.join(', ')]) };
    return { cls: stream.length ? 'ok' : 'warn', text: T('Подключён'), detail: stream.length ? parts.join(', ') : T('Только предпросмотр в браузере') };
  }

  /** Поле «только для чтения» с кнопкой «Копировать» (и необязательной второй кнопкой). Для локальных путей показывает имя файла. */
  function copyField(value, done, extra) {
    var inp = h('input', { type: 'text', value: value, readonly: true, title: value });
    var row = h('div', { class: 'copy-field' }, inp, h('button', { text: T('Копировать'), onclick: function () {
      inp.select();
      (navigator.clipboard ? navigator.clipboard.writeText(value) : Promise.reject()).then(function () { toast(done, 'ok'); }, function () { document.execCommand('copy'); toast(done, 'ok'); });
    } }), extra || null);
    if (typeof value === 'string' && (/^file:\/\//i.test(value) || /^[a-zA-Z]:[\\/]/.test(value))) {
      var clean = value.replace(/[?#].*$/, '').replace(/[\\/]+$/, '');
      var parts = clean.split(/[\\/]/);
      var last = parts[parts.length - 1];
      if (last && last.length <= 48) {
        return h('div', { class: 'copy-field-wrap' },
          h('div', { class: 'copy-file-bar' }, h('span', { class: 'copy-file-tag', text: last })),
          row);
      }
    }
    return row;
  }

  /** Источник в программе для стрима открыт по адресу, а не через файл-загрузчик — подсказать переключить. */
  function loaderTipNeeded(st) {
    var stream = st.overlays.filter(function (o) { return o.isObs; });
    return !!S.overlayLoader && stream.length > 0 && !stream.some(function (o) { return o.viaFile; });
  }
  function loaderTipBox() {
    return h('div', { class: 'infobox' },
      h('p', { style: 'margin:0 0 6px' }, h('b', { text: T('Источник в {0} открыт по адресу. ', [appShort()]) }),
        T('Если запустить {0} раньше бота, оповещения не появятся, пока не обновите источник вручную. Переключите источник на файл — тогда порядок запуска неважен:', [appShort()])),
      h('ol', { style: 'margin:0 0 6px; padding-left:20px' },
        h('li', { text: T('В {0} откройте свойства источника бота (например, «Alert Bot»).', [appShort()]) }),
        h('li', { text: T('Поставьте галочку «Локальный файл», нажмите «Обзор» и выберите файл (путь можно вставить в строку «Имя файла»):') }),
        h('li', { text: T('Нажмите «ОК». Остальные настройки источника не меняйте.') })),
      copyField(S.overlayLoader, T('Путь скопирован')));
  }

  function switchToStreamlabsBox() {
    return h('div', { class: 'infobox' },
      h('p', { style: 'margin:0 0 6px' }, h('b', { text: T('Экран стрима подключён из Streamlabs Desktop. ') }),
        T('Выберите Streamlabs как программу для стрима — тогда кнопка запуска, резервная копия сцен и подсказки будут для Streamlabs.')),
      h('button', { class: 'small primary', text: T('Выбрать Streamlabs Desktop'), onclick: function () {
        saveSetting('streamApp', 'streamlabs').then(function () { render(); });
      } }));
  }

  function renderSide() {
    var el = clear($('side-status'));
    var st = S.status;
    var row = function (name, v, title, p, tab) {
      return h('button', { class: 'conn-btn', title: (name ? name + ': ' : '') + v.text + ' — ' + title, onclick: function () { goTo(p, tab); } },
        h('span', { class: 'dot ' + v.cls }),
        h('span', { class: 'conn-txt' }, name ? h('span', { class: 'conn-name', text: name }) : null, h('b', { class: 'conn-st', text: v.text })),
        icon('right', 'go'));
    };
    el.appendChild(row('Twitch', twitchView(st), T('Вход в Twitch — «Настройки» → «Twitch»'), 'settings', 'twitch'));
    el.appendChild(row(T('Связь с Twitch'), eventsubView(st), T('Связь с Twitch — «Эфир»'), 'pult'));
    el.appendChild(row(T('Экран стрима'), overlayView(st), T('Источник оповещений — «OBS / Streamlabs»'), 'obs'));
    if (st.mode === 'observe') el.appendChild(row('', { cls: 'warn', text: T('Режим наблюдения') }, T('Оповещения не воспроизводятся — «Настройки» → «Основное»'), 'settings', 'main'));
    var held = S.queue && S.queue.held ? S.queue.held.length : 0;
    var badge = $('nav-held');
    badge.hidden = !held;
    badge.textContent = String(held);
    badge.title = T('Текст ждёт проверки ({0})', [held]);
    $('side-ver').textContent = 'v' + st.version;
    var lp = $('side-live-pill');
    if (lp) {
      var isLive = !!st.live;
      lp.classList.toggle('offline', !isLive);
      $('side-live-label').textContent = isLive ? T('В эфире') : T('Офлайн');
      $('side-live-viewers').textContent = isLive && st.viewers !== null && st.viewers !== undefined ? T('{0} зр.', [st.viewers]) : '';
    }
  }


  function stepNames() {
    return {
      scene: T('Сменить сцену'), show: T('Показать источник'), hide: T('Скрыть источник'), transform: T('Перевернуть или отразить источник'), filter_on: T('Включить фильтр'), filter_off: T('Выключить фильтр'),
      mute: T('Выключить звук'), unmute: T('Включить звук'), volume: T('Громкость'), text: T('Сменить текст'), media_restart: T('Видео-источник с начала'),
      chat: T('Сообщение в чат'), sound: T('Звук бота'), replay: T('Сохранить повтор (Replay Buffer)'), wait: T('Подождать'),
    };
  }
  function stepGroups() {
    return [
      [T('Сцена и источники'), ['scene', 'show', 'hide', 'transform', 'filter_on', 'filter_off']],
      [T('Звук'), ['mute', 'unmute', 'volume']],
      [T('Медиа и текст'), ['media_restart', 'text', 'sound']],
      [T('Чат и прочее'), ['chat', 'replay', 'wait']],
    ];
  }
  function stepIcon(t) {
    return { scene: 'layers', show: 'monitor', hide: 'monitor', transform: 'refresh', filter_on: 'layers', filter_off: 'layers', mute: 'sound', unmute: 'sound', volume: 'sound',
      text: 'hash', media_restart: 'video', chat: 'send', sound: 'sound', replay: 'download', wait: 'clock' }[t] || 'bolt';
  }
  function whoNames() { return { all: T('все'), subs: T('подписчики'), vip: T('VIP и модераторы'), me: T('только я') }; }

  function stepSummary(s) {
    switch (s.type) {
      case 'scene': return T('Сцена «{0}»', [s.scene]);
      case 'show': return T('Показать «{0}»', [s.source]);
      case 'hide': return T('Скрыть «{0}»', [s.source]);
      case 'transform': return s.mode === 'mirror_h' ? T('«{0}» зеркально', [s.source]) : s.mode === 'mirror_v' ? T('«{0}» отразить сверху вниз', [s.source]) : T('«{0}» вверх ногами', [s.source]);
      case 'filter_on': return T('Фильтр «{0}» на «{1}» — вкл', [s.filter, s.source]);
      case 'filter_off': return T('Фильтр «{0}» на «{1}» — выкл', [s.filter, s.source]);
      case 'mute': return T('Звук «{0}» — выкл', [s.source]);
      case 'unmute': return T('Звук «{0}» — вкл', [s.source]);
      case 'volume': return T('Громкость «{0}» — {1}%', [s.source, s.percent]);
      case 'text': return T('Текст «{0}»: {1}', [s.source, s.text || '…']);
      case 'media_restart': return T('«{0}» с начала', [s.source]);
      case 'chat': return T('В чат: «{0}»', [s.text]);
      case 'sound': return T('Звук «{0}»', [mediaName(s.mediaId) || '?']);
      case 'replay': return T('Сохранить повтор');
      case 'wait': return T('{0} с', [s.seconds]);
    }
    return s.type;
  }

  function cdText(prefix, until) {
    var n = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    return (prefix ? prefix + ' · ' : '') + T('ещё {0} с', [n]);
  }
  function cdSpan(prefix, until) {
    return h('span', { class: 'cd', 'data-until': String(until), 'data-prefix': prefix, text: cdText(prefix, until) });
  }
  setInterval(function () {
    document.querySelectorAll('.cd[data-until]').forEach(function (el) { el.textContent = cdText(el.getAttribute('data-prefix'), Number(el.getAttribute('data-until'))); });
  }, 1000);

  function tabsCtl(options, value, onPick) {
    return h('div', { class: 'tabs' }, options.map(function (o) {
      return h('button', { class: 'small' + (o[0] === value ? ' active' : ''), 'aria-pressed': o[0] === value ? 'true' : 'false', onclick: function () { if (o[0] !== value) onPick(o[0]); } }, o[1]);
    }));
  }

  function actionsSig(A) { return A ? JSON.stringify([A.list, A.safety, A.obs.state, A.obs.app]) : ''; }
  function reloadActions() { return api('GET', '/api/actions').then(function (v) { S.actions = v; return v; }); }
  function saveAction(id, patch) {
    return act(post('/api/actions/' + encodeURIComponent(id), patch)).then(function (a) {
      S.actions.list = S.actions.list.map(function (x) { return x.id === a.id ? a : x; });
      return a;
    }, function (e) { reloadActions().then(function () { if (page === 'actions') renderActions(); }); throw e; });
  }
  function saveSafety(patch) { return act(post('/api/action-safety', patch)); }
  function stopAllActions() { act(post('/api/action-runs/stop-all'), T('Всё остановлено и возвращено как было')); }
  function rewardAction(rewardId) {
    var list = (S.actions && S.actions.list) || [];
    return list.filter(function (a) { return a.rewardId === rewardId && a.enabled; })[0] || null;
  }


  function cLine() {
    var kids = [];
    for (var i = 0; i < arguments.length; i++) kids.push(typeof arguments[i] === 'string' ? h('span', { class: 'muted small', text: arguments[i] }) : arguments[i]);
    return h('div', { class: 'row c-line' }, kids);
  }
  function cNote(text) { return h('p', { class: 'hint', text: text }); }
  function mono(text) { return h('span', { class: 'mono', text: text }); }

  function kbdClick(el, label) {
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    if (label) el.setAttribute('aria-label', label);
    el.addEventListener('keydown', function (e) {
      if (e.target !== el || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      el.click();
    });
    return el;
  }

  // ---------------- Список первой настройки (2.10.0) ----------------
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* */ } }

  /** Обязательные шаги и шаги для включённых модулей. «Видели хотя бы раз» помнит бот (status.setup), а не панель. */
  function setupModel() {
    var st = S.status;
    var su = st.setup || {};
    var miss = su.missingScopes || [];
    var loggedIn = st.auth.status === 'ok';
    var req = [
      { done: !!S.settings.clientId, text: T('Укажите Client ID приложения Twitch'), short: 'Client ID', go: ['settings', 'twitch'] },
      { done: loggedIn && !miss.length, text: loggedIn && miss.length ? T('Переподключите Twitch — не хватает прав') : T('Войдите через Twitch'),
        short: loggedIn && miss.length ? T('права Twitch') : T('вход в Twitch'), go: ['settings', 'twitch'], label: loggedIn && miss.length ? T('Переподключить Twitch →') : null },
      { done: !!su.overlaySeen || st.overlays.some(function (o) { return o.isObs; }), text: T('Добавьте источник оповещений в {0}', [appName()]), short: T('источник оповещений'), go: ['obs'] },
      { done: !!su.dockSeen, text: T('Добавьте док в {0}', [appName()]), short: T('док'), go: ['obs'] },
      { done: S.rewards.some(function (r) { return r.bot_enabled && (r.media_id || r.sound_id || r.video_id); }), text: T('Назначьте файл хотя бы одной награде'), short: T('награда с файлом'), go: ['rewards'] },
    ];
    var opt = [];
    if (S.settings.streamApp !== 'streamlabs' && (moduleOn('actions') || moduleOn('moments'))) opt.push({ done: !!su.obsWsSeen, text: T('Подключите OBS WebSocket (для действий, моментов и статистики)'), go: ['obs'] });
    if (moduleOn('tts')) opt.push({ done: S.rewards.some(function (r) { return r.tts && r.bot_enabled; }), text: T('Создайте награду с озвучкой текста зрителя'), go: ['rewards'] });
    if (moduleOn('phone')) opt.push({ done: !!su.phoneSeen, text: T('Откройте пульт на телефоне'), go: ['remote'] });
    return { req: req, opt: opt };
  }

  function setupStepList(list) {
    return h('ol', { class: 'steps' }, list.map(function (x) {
      return h('li', { class: x.done ? 'done' : '' }, icon(x.done ? 'check' : 'circle'), h('span', { text: x.text }), x.done ? null : goLink(x.label || T('Перейти →'), x.go[0], x.go[1]));
    }));
  }
  function setupOptBlock(opt) {
    if (!opt.length) return null;
    var d = h('details', { class: 'setup-opt' }, h('summary', { text: T('Для включённых модулей') }), setupStepList(opt));
    d.open = lsGet('tab-setup-opt') === '1';
    d.addEventListener('toggle', function () { lsSet('tab-setup-opt', d.open ? '1' : '0'); });
    return d;
  }

  /** Вернуть список настройки на «Эфир» (ссылка в «Помощи» и «Настройках»). */
  function showSetupAgain() { lsSet('tab-setup-hidden', null); lsSet('tab-setup-open', '1'); goTo('pult'); if (page === 'pult') renderPultTop(); }
  function setupAgainLink() { return h('a', { href: '#pult', text: T('Показать список настройки'), onclick: function (e) { e.preventDefault(); showSetupAgain(); } }); }


  function loadInventory(force) {
    if (invLoading || (INV && !force)) return;
    invLoading = true;
    api('GET', '/api/actions/obs').then(function (r) {
      invLoading = false;
      INV = r.ok ? r.inventory : null;
      invError = r.ok ? '' : r.error;
      if (page === 'actions') renderActions();
    }, function (e) { invLoading = false; invError = e.message; });
  }

  /** Захват игры, окна или экрана — то, что обычно переворачивают. */
  var CAPTURE_KINDS = /game_capture|window_capture|monitor_capture|display_capture|screen_capture|xcomposite|pipewire/;

  /** [сцена, источник] первого подходящего источника (по виду), иначе первого вообще. */
  function pickItem(re) {
    var best = null, any = null;
    (INV ? INV.scenes : []).forEach(function (sc) {
      sc.items.forEach(function (it) {
        if (!any) any = [sc.name, it.source];
        if (!best && re && re.test(it.kind || '')) best = [sc.name, it.source];
      });
    });
    return best || any;
  }

  function micInput() {
    if (!INV) return null;
    return INV.inputs.filter(function (i) { return /input_capture/.test(i.kind); })[0] || null;
  }

  /** Готовые примеры: шаги подставляются из OBS, потом их можно поправить. */
  function actionTemplates() {
    return [
      [T('Перевернуть экран'), function () {
        var p = pickItem(CAPTURE_KINDS);
        return p && { steps: [{ type: 'transform', scene: p[0], source: p[1], mode: 'flip' }, { type: 'wait', seconds: 30 }], color: 'violet' };
      }],
      [T('Мем на экран'), function () {
        var p = pickItem(/image_source|ffmpeg_source|vlc_source/);
        return p && { steps: [{ type: 'show', scene: p[0], source: p[1] }, { type: 'wait', seconds: 8 }], color: 'amber' };
      }],
      [T('Тишина 30 секунд'), function () {
        var m = micInput();
        return m && { steps: [{ type: 'mute', source: m.name }, { type: 'chat', text: T('{user} просит тишины на 30 секунд'), to: 'twitch' }, { type: 'wait', seconds: 30 }], color: 'red' };
      }],
      [T('Перерыв'), function () {
        if (!INV.scenes.length) return null;
        var sc = INV.scenes.filter(function (s) { return /перерыв|break|brb|afk|pause|пауза|отош/i.test(s.name); })[0] || INV.scenes[INV.scenes.length - 1];
        var steps = [{ type: 'scene', scene: sc.name }];
        var m = micInput();
        if (m) steps.push({ type: 'mute', source: m.name });
        steps.push({ type: 'chat', text: T('Перерыв 5 минут'), to: 'twitch' });
        return { steps: steps, revert: false, color: 'grey', onlyLive: false };
      }],
    ];
  }

  function createFromTemplate(tpl) {
    if (!INV) { toast(invError || T('Нет связи с OBS — списки сцен и источников недоступны'), 'bad'); return; }
    var body = tpl[1]();
    if (!body) { toast(T('В OBS не нашлось подходящего источника — создайте действие вручную'), 'bad'); return; }
    body.name = tpl[0];
    act(post('/api/actions', body), T('Действие создано — проверьте сцену и источник и нажмите «Тест»')).then(function (a) {
      actionOpen[a.id] = true;
      return reloadActions().then(function () { renderActions(); });
    });
  }

  function templatesRow() {
    return h('div', { class: 'tpl-row' }, h('span', { class: 'small muted', text: T('Готовые примеры:') }),
      actionTemplates().map(function (tpl) { return h('button', { class: 'chip', onclick: function () { createFromTemplate(tpl); } }, icon('plus'), tpl[0]); }));
  }

  function newAction() {
    var n = prompt(T('Название действия (до 40 символов):'), T('Перевернуть экран'));
    if (!n) return;
    act(post('/api/actions', { name: n })).then(function (a) {
      actionOpen[a.id] = true;
      return reloadActions().then(function () { renderActions(); });
    });
  }

  function renderActions() {
    var root = clear($('page-actions'));
    var A = S.actions;
    root.appendChild(pageHead(T('Действия'), T('Цепочки шагов в OBS: сменить сцену, показать источник, включить фильтр, выключить звук. Запускаются наградой, командой в чате или кнопкой в Пульте — и сами возвращают всё как было.'), [
      btn('plus', T('Новое действие'), { class: 'primary', onclick: newAction }),
      btn('x', T('Стоп — вернуть всё'), { class: 'danger', title: T('Остановить все действия, очистить их очередь и вернуть всё как было'), onclick: stopAllActions })]));
    root.appendChild(actionsObsBox());
    if (A.obs.app === 'obs') root.appendChild(templatesRow());
    if (!A.list.length) {
      root.appendChild(h('div', { class: 'card' },
        h('h2', { text: T('Действий пока нет') }),
        h('p', { class: 'muted', text: T('Начните с готового примера выше — бот сам подставит сцены и источники из OBS, их можно поправить. Или создайте своё действие.') }),
        btn('plus', T('Создать первое действие'), { class: 'primary', onclick: newAction })));
    } else {

      var filters = [
        ['all', T('Все'), function () { return true; }],
        ['on', T('Включены'), function (a) { return a.enabled; }],
        ['off', T('Выключены'), function (a) { return !a.enabled; }],
      ];
      var cur = filters.filter(function (f) { return f[0] === actionFilter; })[0] || filters[0];
      root.appendChild(h('div', { class: 'chips' }, filters.map(function (f) {
        return h('button', { class: 'chip' + (f === cur ? ' active' : ''), 'aria-pressed': f === cur ? 'true' : 'false', onclick: function () { actionFilter = f[0]; renderActions(); } },
          f[1], ' ', h('span', { class: 'n', text: String(A.list.filter(f[2]).length) }));
      })));
      A.list.filter(cur[2]).forEach(function (a) { root.appendChild(actionCard(a)); });
    }
    root.appendChild(safetyCards());
    updateActionsLive();
    loadInventory(false);
  }

  function countFilters(inv) { var n = 0; Object.keys(inv.filters).forEach(function (k) { n += inv.filters[k].length; }); return n; }

  function actionsObsBox() {
    var o = S.actions.obs;
    var isSl = o.app === 'streamlabs';
    if (o.state !== 'ok') {
      return h('div', { class: 'warnbox' }, isSl ? T('Нет связи со Streamlabs') : T('Нет связи с OBS'), o.message ? ': ' + o.message : '', '. ',
        isSl ? T('Запустите Streamlabs Desktop (бот подключается автоматически по локальному каналу или через «Настройки» → «Удалённое управление»).')
          : T('Запустите OBS и включите сервер WebSocket: «Сервис» → «Настройки сервера WebSocket».'), ' ',
        goLink(isSl ? T('Подключение к Streamlabs →') : T('Подключение к OBS →'), 'obs'));
    }
    return h('div', { class: 'infobox' }, h('b', { text: isSl ? T('Streamlabs на связи') : T('OBS на связи') }),
      INV ? T(' — сцен: {0}, источников: {1}, фильтров: {2}.', [INV.scenes.length, INV.inputs.length, countFilters(INV)]) : (invError ? ' — ' + invError : T(' — загружаю список сцен…')), ' ',
      h('button', { class: 'ghost small', text: T('Обновить список'), onclick: function () { loadInventory(true); } }));
  }

  function actionChain(a) {
    var box = h('div', { class: 'chain' });
    a.steps.forEach(function (s, i) {
      if (i) box.appendChild(h('i', { text: '→' }));
      box.appendChild(h('span', { class: 'st' + (s.type === 'wait' ? ' wait' : '') }, icon(stepIcon(s.type)), h('span', { text: stepSummary(s) })));
    });
    if (a.revert && a.steps.length) {
      box.appendChild(h('i', { text: '→' }));
      box.appendChild(h('span', { class: 'st back' }, icon('refresh'), h('span', { text: T('вернуть как было') })));
    }
    if (!a.steps.length) box.appendChild(h('span', { class: 'muted small', text: T('Шагов пока нет — нажмите «Настроить» и добавьте') }));
    return box;
  }

  function actionMeta(a) {
    var parts = [];
    var rw = a.rewardId && S.rewards.filter(function (r) { return r.id === a.rewardId; })[0];
    if (rw) parts.push(h('span', null, icon('gift'), T('награда «{0}»', [rw.title])));
    if (a.commandOn) parts.push(h('span', null, icon('chat'), a.command + ' — ' + whoNames()[a.who]));
    if (a.button) parts.push(h('span', null, icon('pult'), T('кнопка в Пульте')));
    if (!parts.length) parts.push(h('span', { class: 'miss' }, icon('alert'), T('не запускается: выберите награду, команду или кнопку')));
    if (a.onlyLive && (rw || a.commandOn)) parts.push(h('span', null, icon('clock'), T('только в эфире')));
    return h('div', { class: 'rw-meta' }, parts);
  }

  function actionCard(a) {
    var open = !!actionOpen[a.id];
    var card = h('div', { class: 'card reward-card action-card' + (a.enabled ? '' : ' disabled') + (open ? ' open' : '') });
    var toggleOpen = function () { actionOpen[a.id] = !actionOpen[a.id]; renderActions(); };
    var en = toggle(a.enabled, function (v) { saveAction(a.id, { enabled: v }); }, T('Включено'));
    card.appendChild(h('div', { class: 'rw-head' },
      h('div', { class: 'swatch sw-' + a.color }, icon('bolt')),
      h('div', { class: 'rw-info', onclick: toggleOpen },
        h('div', { class: 'reward-title' }, h('span', { text: a.name }), h('span', { class: 'run-badge', 'data-run-for': a.id })),
        actionChain(a), actionMeta(a)),
      h('div', { class: 'rw-ctl' },
        h('label', null, h('span', { text: a.enabled ? T('Включено') : T('Выключено') }), en),
        btn('play', T('Тест'), { class: 'small', title: T('Запустить сейчас (работает и вне эфира)'), onclick: function () { act(post('/api/actions/' + encodeURIComponent(a.id) + '/run', { test: true }), T('Действие запущено')); } }),
        h('button', { class: 'ghost small sq', title: open ? T('Свернуть') : T('Настроить'), 'aria-label': open ? T('Свернуть') : T('Настроить'), 'aria-expanded': open ? 'true' : 'false', onclick: toggleOpen }, icon('chev', 'chev')))));
    if (!open) return card;
    var body = h('div', { class: 'reward-body' });
    body.appendChild(h('div', { class: 'col' }, h('h3', { text: T('Шаги — по порядку') }), stepsEditor(a)));
    body.appendChild(h('div', { class: 'col' }, triggersEditor(a)));
    body.appendChild(actionFooter(a));
    card.appendChild(body);
    return card;
  }

  function audioInputs(inv) {
    var a = inv.inputs.filter(function (i) { return i.audio; });
    return a.length ? a : inv.inputs;
  }

  /** Новый шаг с подходящими значениями из OBS (первая сцена, источник, фильтр). */
  function newStep(t) {
    var fail = function (msg) { toast(msg, 'bad'); return null; };
    var inv = INV;
    if (['chat', 'sound', 'wait'].indexOf(t) < 0 && !inv) return fail(invError || T('Нет связи с OBS — списки сцен и источников недоступны'));
    switch (t) {
      case 'scene': return inv.scenes.length ? { type: t, scene: inv.scenes[0].name } : fail(T('В OBS нет сцен'));
      case 'show': case 'hide': case 'transform': {
        var p = t === 'transform' ? pickItem(CAPTURE_KINDS) : pickItem(null);
        if (!p) return fail(T('В сценах OBS нет источников'));
        return t === 'transform' ? { type: t, scene: p[0], source: p[1], mode: 'flip' } : { type: t, scene: p[0], source: p[1] };
      }
      case 'filter_on': case 'filter_off': {
        var fs = Object.keys(inv.filters)[0];
        return fs ? { type: t, source: fs, filter: inv.filters[fs][0] } : fail(T('В OBS нет фильтров: добавьте фильтр источнику (правый клик по источнику → «Фильтры»)'));
      }
      case 'mute': case 'unmute': case 'volume': {
        var au = audioInputs(inv)[0];
        return au ? { type: t, source: au.name, percent: 50 } : fail(T('В OBS нет источников звука'));
      }
      case 'text': {
        var tx = inv.inputs.filter(function (i) { return i.text; })[0];
        return tx ? { type: t, source: tx.name, text: '{user}' } : fail(T('В OBS нет текстовых источников: добавьте источник «Текст (GDI+)»'));
      }
      case 'media_restart': {
        var md = inv.inputs.filter(function (i) { return i.media; })[0];
        return md ? { type: t, source: md.name } : fail(T('В OBS нет источников «Медиаисточник»'));
      }
      case 'chat': return { type: t, text: T('{user}, спасибо!'), to: 'twitch' };
      case 'sound': {
        var snd = S.media.filter(function (m) { return m.kind === 'audio'; })[0];
        return snd ? { type: t, mediaId: snd.id, percent: 100 } : fail(T('В медиатеке нет звуков'));
      }
      case 'replay': return { type: t };
      case 'wait': return { type: t, seconds: 10 };
    }
    return null;
  }

  function pickSelect(label, options, value, onPick) {
    var known = options.some(function (o) { return o[0] === value; });
    var el = h('select', { 'aria-label': label, onchange: function () { onPick(el.value); } },
      known || !value ? null : h('option', { value: value, text: T('{0} (нет в OBS)', [value]), selected: true }),
      options.map(function (o) { return h('option', { value: o[0], text: o[1], selected: o[0] === value }); }));
    return el;
  }

  function stepRow(s, i, steps, save) {
    var names = stepNames();
    var inv = INV || { scenes: [], inputs: [], filters: {} };
    var typeSel = h('select', { 'aria-label': T('Что сделать'), onchange: function () {
      var ns = newStep(typeSel.value);
      if (!ns) { typeSel.value = s.type; return; }
      steps[i] = ns; save();
    } }, stepGroups().map(function (g) {
      return h('optgroup', { label: g[0] }, g[1].map(function (t) { return h('option', { value: t, text: names[t], selected: t === s.type }); }));
    }));
    var args = h('div', { class: 'step-args' });
    var set = function (k, v) { s[k] = v; save(); };
    var sceneOpts = inv.scenes.map(function (x) { return [x.name, x.name]; });
    var nums = function (label, k, min, max, step, unit) {
      var el = h('input', { type: 'number', min: min, max: max, step: step, value: s[k], 'aria-label': label, onchange: function () { set(k, Number(el.value)); } });
      return [el, h('span', { class: 'muted small', text: unit })];
    };
    var textIn = function (label, k, placeholder, max) {
      var el = h('input', { type: 'text', value: s[k] || '', maxlength: max, placeholder: placeholder, 'aria-label': label, onchange: function () { set(k, el.value); } });
      return el;
    };
    var hint = null;
    switch (s.type) {
      case 'scene': args.appendChild(pickSelect(T('Сцена'), sceneOpts, s.scene, function (v) { set('scene', v); })); break;
      case 'show': case 'hide': case 'transform': {
        var sc = inv.scenes.filter(function (x) { return x.name === s.scene; })[0];
        args.appendChild(pickSelect(T('Сцена'), sceneOpts, s.scene, function (v) {
          var nsc = inv.scenes.filter(function (x) { return x.name === v; })[0];
          s.scene = v;
          if (nsc && nsc.items.length && !nsc.items.some(function (it) { return it.source === s.source; })) s.source = nsc.items[0].source;
          save();
        }));
        args.appendChild(pickSelect(T('Источник'), (sc ? sc.items : []).map(function (it) { return [it.source, it.source]; }), s.source, function (v) { set('source', v); }));
        if (s.type === 'transform') {
          args.appendChild(pickSelect(T('Как'), [['flip', T('Вверх ногами (поворот на 180°)')], ['mirror_h', T('Зеркально (слева направо)')], ['mirror_v', T('Отразить сверху вниз')]], s.mode || 'flip', function (v) { set('mode', v); }));
          hint = T('Как «Преобразовать» → «Отразить» в OBS: центр источника остаётся на месте. Фильтры не нужны.');
        }
        break;
      }
      case 'filter_on': case 'filter_off':
        args.appendChild(pickSelect(T('Источник'), Object.keys(inv.filters).map(function (n) { return [n, n]; }), s.source, function (v) {
          s.source = v;
          var fl = inv.filters[v] || [];
          if (fl.length && fl.indexOf(s.filter) < 0) s.filter = fl[0];
          save();
        }));
        args.appendChild(pickSelect(T('Фильтр'), (inv.filters[s.source] || []).map(function (n) { return [n, n]; }), s.filter, function (v) { set('filter', v); }));
        break;
      case 'mute': case 'unmute':
        args.appendChild(pickSelect(T('Источник'), audioInputs(inv).map(function (x) { return [x.name, x.name]; }), s.source, function (v) { set('source', v); }));
        break;
      case 'volume':
        args.appendChild(pickSelect(T('Источник'), audioInputs(inv).map(function (x) { return [x.name, x.name]; }), s.source, function (v) { set('source', v); }));
        append(args, nums(T('Громкость, %'), 'percent', 0, 100, 5, '%'));
        break;
      case 'text':
        args.appendChild(pickSelect(T('Источник'), inv.inputs.filter(function (x) { return x.text; }).map(function (x) { return [x.name, x.name]; }), s.source, function (v) { set('source', v); }));
        args.appendChild(textIn(T('Текст'), 'text', T('{user} — спасибо!'), 300));
        hint = T('{user} — ник зрителя, {input} — его текст, {reward} — название награды.');
        break;
      case 'media_restart':
        args.appendChild(pickSelect(T('Источник'), inv.inputs.filter(function (x) { return x.media; }).map(function (x) { return [x.name, x.name]; }), s.source, function (v) { set('source', v); }));
        break;
      case 'chat':
        args.appendChild(textIn(T('Текст сообщения'), 'text', T('{user}, спасибо!'), 200));
        args.appendChild(pickSelect(T('Куда'), [['twitch', 'Twitch'], ['youtube', 'YouTube'], ['all', T('Twitch и YouTube')]], s.to, function (v) { set('to', v); }));
        hint = T('{user} — ник зрителя, {input} — его текст, {reward} — название награды. Сообщение в YouTube тратит квоту API.');
        break;
      case 'sound':
        args.appendChild(pickSelect(T('Звук'), S.media.filter(function (m) { return m.kind === 'audio'; }).map(function (m) { return [m.id, m.name]; }), s.mediaId, function (v) { set('mediaId', v); }));
        append(args, nums(T('Громкость, %'), 'percent', 0, 100, 5, '%'));
        hint = T('Звук играет через оповещения бота — в общей очереди с наградами.');
        break;
      case 'replay': hint = streamApp() === 'streamlabs'
        ? T('Сохраняет последние секунды стрима в файл. В Streamlabs должен быть запущен «Буфер повтора» (Replay Buffer).')
        : T('Сохраняет последние секунды стрима в файл. В OBS должен быть запущен «Буфер повтора» (Replay Buffer).'); break;
      case 'wait': append(args, nums(T('Секунд'), 'seconds', 0.1, 600, 0.5, T('секунд'))); break;
    }
    var move = function (d) { var j = i + d; var x = steps[j]; steps[j] = steps[i]; steps[i] = x; save(); };
    return h('li', { class: 'step-row' },
      h('span', { class: 'num', text: String(i + 1) }),
      h('div', { class: 'step-main' }, typeSel, args, hint ? h('span', { class: 'hint', text: hint }) : null),
      h('div', { class: 'step-ctl' },
        h('button', { class: 'ghost small sq', title: T('Выше'), 'aria-label': T('Выше'), disabled: i === 0, onclick: function () { move(-1); } }, '↑'),
        h('button', { class: 'ghost small sq', title: T('Ниже'), 'aria-label': T('Ниже'), disabled: i === steps.length - 1, onclick: function () { move(1); } }, '↓'),
        h('button', { class: 'ghost small sq', title: T('Удалить шаг'), 'aria-label': T('Удалить шаг'), onclick: function () { steps.splice(i, 1); save(); } }, icon('trash'))));
  }

  function stepsEditor(a) {
    var box = h('div');
    var steps = a.steps.map(function (s) { return Object.assign({}, s); });
    var save = function () { saveAction(a.id, { steps: steps }).then(function () { renderActions(); }, function () { /* ошибка уже показана */ }); };
    var list = h('ol', { class: 'steps-edit' });
    steps.forEach(function (s, i) { list.appendChild(stepRow(s, i, steps, save)); });
    if (!steps.length) list.appendChild(h('li', { class: 'empty', text: T('Добавьте первый шаг') }));
    box.appendChild(list);
    var menu = h('div', { class: 'add-menu', hidden: true });
    var names = stepNames();
    stepGroups().forEach(function (g) {
      menu.appendChild(h('div', { class: 'add-group' }, h('h3', { text: g[0] }), g[1].map(function (t) {
        return h('button', { class: 'chip', text: names[t], onclick: function () { var ns = newStep(t); if (ns) { steps.push(ns); save(); } } });
      })));
    });
    box.appendChild(btn('plus', T('Добавить шаг'), { class: 'ghost small', disabled: steps.length >= 20, onclick: function () { menu.hidden = !menu.hidden; } }));
    box.appendChild(menu);
    var revert = toggle(a.revert, function (v) { saveAction(a.id, { revert: v }).then(function () { renderActions(); }); }, T('Вернуть как было'));
    box.appendChild(h('div', { class: 'step-row auto' + (a.revert ? '' : ' off') },
      h('span', { class: 'num' }, icon('refresh')),
      h('div', { class: 'step-main' }, h('b', { text: T('В конце — вернуть как было') }),
        h('span', { class: 'hint', text: a.revert
          ? T('Бот сам вернёт сцену, источники, фильтры, звук и текст. Если нажать «Стоп» или закрыть бота — тоже вернёт.')
          : T('Изменения останутся. Действия зрителей бот всё равно вернёт через {0} мин (см. «Защита» ниже).', [S.actions.safety.autoRevertMin]) })),
      revert));
    return box;
  }

  function triggersEditor(a) {
    var box = h('div');
    box.appendChild(h('h3', { text: T('Когда запускать') }));

    // Награда
    var rwSel = h('select', { 'aria-label': T('Награда'), disabled: !a.rewardId, onchange: function () {
      if (!rwSel.value) { saveAction(a.id, { rewardId: '' }); return; }
      act(post('/api/rewards/' + encodeURIComponent(rwSel.value) + '/action', { actionId: a.id, when: a.rewardWhen })).then(function () { return reloadActions(); }).then(function () { renderActions(); });
    } }, h('option', { value: '', text: T('— выберите награду —') }), S.rewards.map(function (r) { return h('option', { value: r.id, text: r.title + ' (' + r.cost + ')', selected: r.id === a.rewardId }); }));
    var rwOn = toggle(!!a.rewardId, function (v) {
      if (!v) { saveAction(a.id, { rewardId: '' }).then(function () { renderActions(); }); return; }
      if (!S.rewards.length) { toast(T('Наград нет — сначала загрузите их в разделе «Награды»'), 'bad'); rwOn.checked = false; return; }
      rwSel.disabled = false; rwSel.focus();
    }, T('Награда'));
    box.appendChild(h('div', { class: 'trig' },
      h('div', { class: 'trig-h' }, icon('gift'), h('b', { text: T('Награда за баллы') }), rwOn),
      rwSel,
      a.rewardId ? tabsCtl([['now', T('Вместе с оповещением')], ['after', T('После оповещения')]], a.rewardWhen, function (v) { saveAction(a.id, { rewardWhen: v }).then(function () { renderActions(); }); }) : null,
      h('span', { class: 'hint', text: T('Награде можно не назначать звук — тогда будет только действие. Если действие не получится (нет связи с OBS, не в эфире), у наград, созданных ботом, баллы вернутся.') })));

    // Команда в чате
    var cmdIn = h('input', { type: 'text', class: 'cmd', maxlength: 30, value: a.command, placeholder: '!flip', 'aria-label': T('Команда'), onchange: function () { saveAction(a.id, { command: cmdIn.value, commandOn: true }).then(function () { renderActions(); }); } });
    var cmdOn = toggle(a.commandOn, function (v) {
      if (v && !cmdIn.value.trim()) { cmdOn.checked = false; cmdIn.focus(); toast(T('Введите команду, например !флип'), 'bad'); return; }
      saveAction(a.id, { commandOn: v, command: cmdIn.value }).then(function () { renderActions(); });
    }, T('Команда в чате'));
    box.appendChild(h('div', { class: 'trig' },
      h('div', { class: 'trig-h' }, icon('chat'), h('b', { text: T('Команда в чате') }), cmdOn),
      cmdIn,
      tabsCtl([['all', T('Все')], ['subs', T('Подписчики')], ['vip', T('VIP и модераторы')], ['me', T('Только я')]], a.who, function (v) { saveAction(a.id, { who: v }).then(function () { renderActions(); }); }),
      h('span', { class: 'hint', text: T('Команды бесплатны для зрителей, поэтому по умолчанию — только VIP и модераторы. Чат YouTube бот читает, пока открыт док чата или страница «Чат».') })));

    // Кнопка
    box.appendChild(h('div', { class: 'trig' },
      h('div', { class: 'trig-h' }, icon('pult'), h('b', { text: T('Кнопка в Пульте и доке') }), toggle(a.button, function (v) { saveAction(a.id, { button: v }).then(function () { renderActions(); }); }, T('Кнопка в Пульте и доке'))),
      h('span', { class: 'hint', text: T('Кнопки стримера не ждут очереди и работают и вне эфира.') })));

    box.appendChild(h('h3', { class: 'mt', text: T('Правила') }));
    box.appendChild(opt(T('Только в эфире'), T('Вне эфира награда и команда ничего не делают. «Тест» и кнопки работают всегда.'), toggle(a.onlyLive, function (v) { saveAction(a.id, { onlyLive: v }); }, T('Только в эфире'))));
    box.appendChild(opt(T('Если уже идёт'), T('Что делать, когда зритель запускает действие, а оно ещё идёт или ждёт. «Продлить» — ожидание начнётся заново.'),
      tabsCtl([['queue', T('В очередь')], ['extend', T('Продлить')], ['skip', T('Пропустить')]], a.busy, function (v) { saveAction(a.id, { busy: v }).then(function () { renderActions(); }); })));
    var cd = h('input', { type: 'number', min: 0, max: 3600, value: a.cooldownSec, class: 'num-s', 'aria-label': T('Не чаще одного раза в, с'), onchange: function () { saveAction(a.id, { cooldownSec: Number(cd.value) }); } });
    box.appendChild(opt(T('Не чаще одного раза в, с'), T('Для команд в чате. У награды — своя перезарядка в Twitch.'), cd));
    return box;
  }

  function actionFooter(a) {
    var name = h('input', { type: 'text', value: a.name, maxlength: 40, 'aria-label': T('Название'), onchange: function () { saveAction(a.id, { name: name.value }).then(function () { renderActions(); }); } });
    var colors = h('div', { class: 'color-pick' }, ACTION_COLORS.map(function (c, i) {
      return h('button', { class: 'sw-' + c + (c === a.color ? ' active' : ''), title: T('Цвет {0}', [i + 1]), 'aria-label': T('Цвет {0}', [i + 1]), 'aria-pressed': c === a.color ? 'true' : 'false',
        onclick: function () { saveAction(a.id, { color: c }).then(function () { renderActions(); }); } });
    }));
    return h('div', { class: 'action-foot' },
      h('div', { class: 'field' }, h('label', { text: T('Название') }), name),
      h('div', { class: 'field' }, h('label', { text: T('Цвет') }), colors),
      btn('trash', T('Удалить действие'), { class: 'small danger', onclick: function () {
        if (confirm(T('Удалить действие «{0}»?', [a.name]))) act(post('/api/actions/' + encodeURIComponent(a.id) + '/delete'), T('Действие удалено')).then(function () { return reloadActions(); }).then(function () { renderActions(); });
      } }));
  }

  function safetyCards() {
    var sf = S.actions.safety;
    var scenes = INV ? INV.scenes.map(function (s) { return s.name; }) : [];
    var addSel = h('select', { 'aria-label': T('Добавить сцену'), onchange: function () { if (addSel.value) saveSafety({ protectedScenes: sf.protectedScenes.concat([addSel.value]) }); } },
      h('option', { value: '', text: T('+ добавить сцену…') }),
      scenes.filter(function (n) { return sf.protectedScenes.indexOf(n) < 0; }).map(function (n) { return h('option', { value: n, text: n }); }));
    var mins = h('input', { type: 'number', min: 0, max: 120, value: sf.autoRevertMin, class: 'num-s', 'aria-label': T('Вернуть через, мин'), onchange: function () { saveSafety({ autoRevertMin: Number(mins.value) }); } });
    return h('div', { class: 'grid cols-2 safety' },
      h('div', { class: 'card' }, h('h2', { text: T('Защита') }),
        opt(T('Не уводить со сцен'), T('Пока в эфире эти сцены, действия зрителей не меняют сцену — например, на заставке «Скоро начнём».'), null),
        h('div', { class: 'chips' }, sf.protectedScenes.map(function (n) {
          return h('button', { class: 'chip active', title: T('Убрать'), onclick: function () { saveSafety({ protectedScenes: sf.protectedScenes.filter(function (x) { return x !== n; }) }); } }, n + ' ×');
        }), INV ? addSel : h('span', { class: 'small muted', text: streamApp() === 'streamlabs' ? T('Список сцен появится, когда бот подключится к Streamlabs') : T('Список сцен появится, когда бот подключится к OBS') })),
        opt(T('Вернуть через, мин'), T('Если у действия зрителя нет возврата, бот всё равно вернёт источники, фильтры, звук и текст через это время. 0 — не возвращать.'), mins)),
      h('div', { class: 'card' }, h('h2', { text: T('Что нужно') }),
        h('ul', { class: 'small' },
          h('li', { text: streamApp() === 'streamlabs'
            ? T('Запущенный Streamlabs Desktop: бот подключается автоматически по локальному каналу (или через «Настройки» → «Удалённое управление» по порту и токену на странице «OBS / Streamlabs»).')
            : T('OBS Studio 28 или новее с включённым сервером WebSocket: «Сервис» → «Настройки сервера WebSocket». Бот подключается так же, как для статистики, и сам берёт пароль из настроек OBS.') }),
          h('li', { text: T('Сцены, источники и фильтры выбираются из списков — бот берёт их из {0}. Если переименовать источник, выберите его в действии заново.', [appShort()]) }),
          h('li', { text: T('Действия зрителей идут по очереди, одно за другим. Кнопки стримера и «Тест» — сразу.') }),
          h('li', { text: T('Всё, что делают действия, записывается в «Журнал».') }))));
  }

  function runWho(r) {
    if (r.source === 'reward') return T('награда, {0}', [r.by]);
    if (r.source === 'command') return T('команда, {0}', [r.by]);
    if (r.source === 'button') return T('кнопка');
    return T('тест');
  }

  /** Живое: метки «идёт / в очереди» на карточках и карточка в Пульте. */
  function updateActionsLive() {
    var runs = (S.actions && S.actions.runs) || [];
    document.querySelectorAll('[data-run-for]').forEach(function (el) {
      var mine = runs.filter(function (r) { return r.actionId === el.getAttribute('data-run-for'); });
      clear(el);
      var running = mine.filter(function (r) { return r.state === 'running'; })[0];
      var queued = mine.filter(function (r) { return r.state === 'queued'; }).length;
      if (running) el.appendChild(h('span', { class: 'badge ok' }, h('span', { class: 'dot ok' }), running.waitUntil ? cdSpan(T('идёт'), running.waitUntil) : T('идёт')));
      if (queued) el.appendChild(h('span', { class: 'badge', text: T('в очереди: {0}', [queued]) }));
    });
    renderActionsPult();
  }

  function renderActionsPult() {
    var card = $('actions-pult');
    if (!card || !S.actions) return;
    clear(card);
    var A = S.actions;
    card.hidden = !A.list.length;
    if (card.hidden) return;
    var buttons = A.list.filter(function (a) { return a.button && a.enabled; });
    card.appendChild(h('div', { class: 'card-head' }, h('h2', { text: T('Действия') }),
      btn('x', T('Стоп — вернуть всё'), { class: 'danger small', title: T('Остановить все действия, очистить их очередь и вернуть всё как было'), onclick: stopAllActions })));
    if (A.obs.state !== 'ok') card.appendChild(h('div', { class: 'warnbox', style: 'margin:0 0 10px', text: A.obs.app === 'streamlabs' ? T('Нет связи со Streamlabs — действия не выполнятся') : T('Нет связи с OBS — действия в OBS не выполнятся') }));
    if (A.runs.length) {
      var box = h('div', { class: 'running' });
      A.runs.forEach(function (r) {
        box.appendChild(h('div', { class: 'run-row' },
          h('span', { class: 'dot ' + (r.state === 'running' ? 'ok' : 'warn') }), h('b', { text: r.name }),
          h('span', { class: 'muted small grow' }, runWho(r), r.state === 'running' && r.waitUntil ? [' · ', cdSpan('', r.waitUntil)] : null, r.state === 'queued' ? T(' · ждёт очереди') : null),
          h('button', { class: 'ghost small', text: r.state === 'running' ? T('Стоп') : T('Убрать'), onclick: function () { act(post('/api/action-runs/' + encodeURIComponent(r.id) + '/stop')); } })));
      });
      card.appendChild(box);
    }
    if (buttons.length) {
      card.appendChild(h('div', { class: 'act-btns' }, buttons.map(function (a) {
        return h('button', { class: 'act-btn sw-' + a.color, onclick: function () { act(post('/api/actions/' + encodeURIComponent(a.id) + '/run')); } }, icon('bolt'), h('span', { text: a.name }));
      })));
    } else card.appendChild(h('p', { class: 'small muted', text: T('Кнопок пока нет: включите «Кнопка в Пульте и доке» у действия.') }));
    var res = { done: ['', T('готово')], stopped: ['', T('остановлено')], failed: ['bad', T('ошибка')], skipped: ['warn', T('пропущено')] };
    if (A.history.length) {
      card.appendChild(h('div', { class: 'list act-hist' }, A.history.slice(0, 5).map(function (x) {
        return h('div', { class: 'list-item', title: x.message || '' }, h('span', { class: 'mono small dim', text: fmtTime(x.at) }),
          h('span', { class: 'grow' }, x.name, h('span', { class: 'muted', text: ' — ' + runWho(x) })),
          h('span', { class: 'badge ' + res[x.result][0], text: res[x.result][1] }));
      })));
    }
    card.appendChild(h('div', { class: 'small', style: 'margin-top:10px' }, goLink(T('Настроить действия →'), 'actions')));
  }

  /** Строка «Действие в OBS» в карточке награды. */
  function rewardActionField(r) {
    var list = (S.actions && S.actions.list) || [];
    var cur = list.filter(function (a) { return a.rewardId === r.id; })[0];
    var setFor = function (actionId, when) {
      return act(post('/api/rewards/' + encodeURIComponent(r.id) + '/action', { actionId: actionId, when: when })).then(function () { return reloadActions(); }).then(function () { renderRewards(); });
    };
    var sel = h('select', { 'aria-label': T('Действие в OBS'), onchange: function () {
      if (sel.value === '__new') { sel.value = cur ? cur.id : ''; goTo('actions'); return; }
      setFor(sel.value || null);
    } }, h('option', { value: '', text: T('— нет —') }), list.map(function (a) { return h('option', { value: a.id, text: a.name, selected: !!cur && cur.id === a.id }); }),
      h('option', { value: '__new', text: T('+ Новое действие…') }));
    return h('div', { class: 'field' }, h('label', { text: T('Действие в OBS') }), sel,
      cur ? tabsCtl([['now', T('Вместе с оповещением')], ['after', T('После оповещения')]], cur.rewardWhen, function (v) { setFor(cur.id, v); }) : null,
      h('span', { class: 'hint', text: cur && !cur.enabled ? T('Действие выключено — включите его в разделе «Действия»') : T('Например, перевернуть экран или показать источник. Звук награде тогда не обязателен.') }));
  }

  // ---------------- Моменты и шортсы (2.3.0) ----------------
  var momentStream = null;
  var shortEd = null; // редактор шортса: { id, layout, start, end, title, sub, tag, cam, preview, busy, dur }
  var previewTimer = null;
  var replayInfo = null;



  // ---------------- страница «Модули» ----------------
  function moduleDefs() {
    return [
      { id: 'streamAlerts', title: T('События Twitch'), hint: T('Оповещения на экране и в чате: фолловеры, подписки, подарки, рейды, битсы') },
      { id: 'tts', title: T('Озвучка текста'), hint: T('Награда «Озвучить», проверка текста') },
      { id: 'moments', title: T('Моменты и шортсы'), hint: T('Кнопка «Момент!», редактор шортсов · !момент') },
      { id: 'actions', title: T('Действия в программе для стрима'), hint: T('Эффекты на сценах OBS Studio и Streamlabs Desktop по наградам') },
      { id: 'multichat', title: T('Общий чат Twitch + YouTube'), hint: T('Док чата, чат на экране') },
      { id: 'chatBot', title: T('Чат-бот и модерация'), hint: T('Свои команды, таймеры и автомодерация чата') },
      { id: 'phone', title: T('Пульт с телефона'), hint: T('Локальный пульт по Wi-Fi с подтверждением по PIN') },
      { id: 'counters', title: T('Счётчики на экране'), hint: T('Смерти, попытки… ±1 в доке и студии') },
      { id: 'telegram', title: T('Итоги стрима в Telegram'), hint: T('Сообщение со сводкой после эфира') },
    ];
  }

  /** Включить или выключить модуль. Выключая то, что идёт прямо сейчас, спрашиваем подтверждение. */
  function setModule(def, on, inp) {
    var apply = function () {
      var patch = { modules: {} };
      patch.modules[def.id] = on;
      act(post('/api/settings', patch)).then(function (r) { S.settings = r.settings; toast(T('Сохранено'), 'ok'); render(); }, function () { load(); });
    };
    if (on) { apply(); return; }
    api('GET', '/api/modules').then(function (r) {
      var b = r.busy && r.busy[def.id];
      if (b && !confirm(T('Выключить «{0}»? Сейчас там что-то идёт: {1}. Оно остановится.', [def.title, b.reason]))) { inp.checked = true; return; }
      apply();
    }, function () { apply(); });
  }

  function renderModules() {
    var root = clear($('page-modules'));
    root.appendChild(pageHead(T('Модули'), T('Выключите то, чем не пользуетесь. Пункт пропадёт из меню, блок — из дока и с телефона, а бот перестанет отвечать на его команды в чате. Настройки не удаляются: включите обратно — всё на месте.')));
    var grid = h('div', { class: 'mod-grid' });
    grid.appendChild(h('div', { class: 'mod-card' },
      h('div', { class: 'grow' }, h('b', { text: T('Оповещения за награды') }), h('div', { class: 'mod-hint', text: T('Основа бота — выключить нельзя') })),
      h('span', { class: 'muted small', text: T('всегда') })));
    moduleDefs().forEach(function (def) {
      var on = moduleOn(def.id);
      var inp = toggle(on, function (v) { setModule(def, v, inp); }, def.title);
      var body = h('div', { class: 'grow' }, h('b', { text: def.title }), h('div', { class: 'mod-hint', text: def.hint }));
      grid.appendChild(h('div', { class: 'mod-card' + (on ? '' : ' off') }, body, inp));
    });
    root.appendChild(grid);
    root.appendChild(h('div', { class: 'infobox mod-note', text: T('Настройки и данные выключенного модуля остаются: включите его обратно — всё вернётся как было. После обновления бота всё, чем вы уже пользуетесь, остаётся включённым.') }));
  }

  var momentStream = null;
  var shortEd = null; // редактор шортса: { id, layout, start, end, title, sub, tag, cam, preview, busy, dur }
  var previewTimer = null;
  var replayInfo = null;

  function fmtOffset(sec) {
    if (sec === null || sec === undefined) return '';
    var h2 = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return (h2 ? h2 + ':' + p(m) : String(m)) + ':' + p(s);
  }
  function fmtLen(ms) {
    var min = Math.max(1, Math.round(ms / 60000));
    return min >= 60 ? T('{0} ч {1} мин', [Math.floor(min / 60), min % 60]) : T('{0} мин', [min]);
  }
  function fmtDay(ts) { return new Date(ts).toLocaleDateString(I18N.locale(), { day: '2-digit', month: '2-digit' }); }

  function reasonTitle(m) {
    switch (m.reason) {
      case 'chat': return T('Всплеск чата');
      case 'raid': return m.by ? T('Рейд от {0}', [m.by]) : T('Рейд');
      case 'paid': return m.by ? T('Донат от {0}', [m.by]) : T('Донат');
      case 'gift': return m.by ? T('Подарочные подписки от {0}', [m.by]) : T('Подарочные подписки');
      case 'reward': return T('Награда «{0}»', [m.detail]);
      case 'manual': return T('Вручную');
      case 'command': return T('Команда !момент');
    }
    return m.reason;
  }
  function reasonChip(m) {
    var ic = { chat: 'chat', raid: 'user', paid: 'star', gift: 'gift', reward: 'gift', manual: 'pult', command: 'chat' }[m.reason] || 'star';
    var text = m.reason === 'raid' ? T('{0} зрителей', [(m.detail.split(' · ')[1] || '0')])
      : m.reason === 'gift' ? T('{0} подписок', [m.detail])
        : m.reason === 'reward' ? (m.by || '')
          : m.reason === 'manual' ? T('кнопка «Момент!»')
            : m.reason === 'command' ? (m.by + (m.detail ? ': ' + m.detail : ''))
              : m.detail;
    return text ? h('span', { class: 'chip-s' }, icon(ic), h('span', { text: text })) : null;
  }

  function markMoment() { act(post('/api/moments/mark'), T('Момент отмечен')); }
  function saveMomentsCfg(patch) {
    return act(post('/api/moments/config', patch)).then(function (c) { S.moments.cfg = c; if (page === 'moments') renderMoments(); return c; });
  }

  function videoModal(title, src) {
    var note = h('p', { class: 'small muted', hidden: true, text: T('Браузер не может показать этот файл (обычно это MKV) — откройте его в папке OBS. Шортс из него сделать можно.') });
    var v = h('video', { src: src, controls: true, autoplay: true, class: 'moment-video' });
    v.addEventListener('error', function () { v.hidden = true; note.hidden = false; });
    modal(title, h('div', null, v, note), [h('button', { text: T('Закрыть'), onclick: closeModal })]);
  }

  function renderMoments() {
    var root = clear($('page-moments'));
    var M = S.moments;
    if (shortEd && M.list.some(function (m) { return m.id === shortEd.id; })) { renderShortEditor(root); return; }
    shortEd = null;
    root.appendChild(pageHead(T('Моменты'), T('Бот сам отмечает яркие моменты стрима — всплеск чата, рейд, донаты, награды — и сохраняет видео из {0}. После стрима из момента одной кнопкой получается вертикальное видео для YouTube Shorts и TikTok.', [appShort()]),
      [btn('star', T('Момент!'), { class: 'primary', disabled: !M.cfg.manual, title: T('Отметить момент сейчас: бот сохранит последние секунды стрима'), onclick: markMoment })]));
    root.appendChild(pageTabs([['list', T('Моменты стрима'), M.list.length], ['shorts', T('Шортсы'), M.shorts.length], ['settings', T('Как ловить моменты')]], TABS.moments, function (t) { TABS.moments = t; renderMoments(); }));
    if (TABS.moments === 'shorts') renderShortsTab(root);
    else if (TABS.moments === 'settings') renderMomentsSettings(root);
    else renderMomentsList(root);
  }

  function renderMomentsList(root) {
    var M = S.moments;
    if (!M.list.length) {
      root.appendChild(h('div', { class: 'card' }, h('h2', { text: T('Моментов пока нет') }),
        h('p', { class: 'muted', text: T('Во время эфира бот отметит их сам. Можно и вручную — кнопка «Момент!» здесь, в Пульте и в доке OBS, или команда !момент в чате (для модераторов и VIP).') }),
        h('p', { class: 'small' }, goLink(T('Что считать моментом →'), 'moments', 'settings'))));
      return;
    }
    var streams = M.streams.slice().sort(function (a, b) { return b.startedAt - a.startedAt; });
    if (!streams.some(function (s) { return s.id === momentStream; })) momentStream = streams.length ? streams[0].id : null;
    root.appendChild(h('div', { class: 'chips' }, streams.map(function (s) {
      var n = M.list.filter(function (m) { return m.stream === s.id; }).length;
      var label = !s.id ? T('Вне эфира') : s.live ? T('Сейчас в эфире') : fmtDay(s.startedAt) + ' · ' + fmtLen((s.endedAt || s.startedAt) - s.startedAt);
      return h('button', { class: 'chip' + (s.id === momentStream ? ' active' : ''), onclick: function () { momentStream = s.id; renderMoments(); } }, label, ' ', h('span', { class: 'n', text: String(n) }));
    })));
    var cur = streams.filter(function (s) { return s.id === momentStream; })[0];
    var list = M.list.filter(function (m) { return m.stream === momentStream; });
    if (cur && cur.id) {
      var lenSec = Math.max(60, Math.round(((cur.live ? Date.now() : cur.endedAt || cur.startedAt) - cur.startedAt) / 1000));
      var tl = h('div', { class: 'timeline', 'aria-label': T('Шкала стрима') });
      list.forEach(function (m) {
        if (m.offset === null) return;
        var tick = h('span', { class: 'tick' + (m.reason === 'chat' || m.reason === 'raid' ? ' hot' : ''), title: fmtOffset(m.offset) + ' — ' + reasonTitle(m) });
        tick.style.left = Math.min(100, (m.offset / lenSec) * 100) + '%';
        tl.appendChild(tick);
      });
      tl.appendChild(h('div', { class: 'tl-axis' }, h('span', { text: '0:00' }), h('span', { text: fmtOffset(Math.round(lenSec / 2)) }), h('span', { text: fmtOffset(lenSec) })));
      var withVideo = list.filter(function (m) { return m.videoState === 'ok'; }).length;
      root.appendChild(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', { text: cur.live ? T('Стрим идёт — с {0}', [fmtTime(cur.startedAt)]) : T('Стрим {0} · {1}–{2}', [fmtDay(cur.startedAt), fmtTime(cur.startedAt), fmtTime(cur.endedAt || cur.startedAt)]) }),
          h('span', { class: 'muted small', text: T('моментов: {0} · с видео: {1}', [list.length, withVideo]) })), tl));
    }
    root.appendChild(h('div', { class: 'moments' }, list.map(momentCard)));
    root.appendChild(h('p', { class: 'hint', text: T('Видео моментов — файлы «Буфера повтора» OBS в папке записей OBS. Бот удаляет их вместе с моментом и через {0} дн. (настраивается).', [M.cfg.keepDays]) }));
  }

  function momentCard(m) {
    var M = S.moments;
    var thumb = h('div', { class: 'thumb' + (m.thumb ? '' : ' g' + ((parseInt(m.id, 16) % 6) + 1)) });
    if (m.thumb) thumb.appendChild(h('img', { src: '/moments/' + m.id + '/thumb.jpg', alt: '' }));
    thumb.appendChild(h('span', { class: 'tc', text: m.offset !== null ? fmtOffset(m.offset) : fmtTime(m.at) }));
    if (m.duration) thumb.appendChild(h('span', { class: 'dur', text: T('{0} с', [Math.round(m.duration)]) }));
    if (m.videoState === 'ok') thumb.appendChild(h('button', { class: 'play', 'aria-label': T('Посмотреть'), title: T('Посмотреть'), onclick: function () { videoModal(reasonTitle(m), '/moments/' + m.id + '/video'); } }, icon('play', 'f')));
    else if (m.videoState === 'pending') thumb.appendChild(h('span', { class: 'nf', text: T('сохраняю видео…') }));
    else thumb.appendChild(h('span', { class: 'nf', text: T('видео нет') }));
    var have = [];
    if (m.videoState === 'ok') have.push(h('span', { class: 'ok-t', text: '✓ ' + T('видео OBS') }));
    if (m.marker) have.push(h('span', { class: 'ok-t', text: '✓ ' + T('метка в записи') }));
    if (m.clipUrl) have.push(h('span', { class: 'ok-t', text: '✓ ' + T('клип Twitch') }));
    if (m.note) have.push(h('span', { class: 'warn-t', text: '⚠ ' + m.note }));
    return h('div', { class: 'card moment' }, thumb,
      h('div', { class: 'm-body' },
        h('div', { class: 'm-title' }, h('b', { text: reasonTitle(m) }), m.offset === null ? h('span', { class: 'muted small', text: fmtDateTime(m.at) }) : null),
        h('div', { class: 'm-why' }, reasonChip(m)),
        have.length ? h('div', { class: 'm-have' }, have) : null,
        h('div', { class: 'm-act' },
          m.videoState === 'ok' ? h('button', { class: 'primary small', text: T('Сделать шортс'), onclick: function () { openShortEditor(m); } }) : null,
          m.clipUrl ? h('a', { class: 'btn ghost small', href: m.clipUrl, target: '_blank', rel: 'noopener noreferrer', text: T('Клип ↗') }) : null,
          m.videoState !== 'ok' && M.channel ? h('a', { class: 'btn ghost small', href: 'https://www.twitch.tv/' + encodeURIComponent(M.channel) + '/videos?filter=archives', target: '_blank', rel: 'noopener noreferrer', text: T('Найти в записи Twitch ↗') }) : null,
          h('button', { class: 'ghost small sq', title: T('Удалить'), 'aria-label': T('Удалить'), onclick: function () {
            if (confirm(m.videoState === 'ok' ? T('Удалить момент? Видео из OBS тоже удалится.') : T('Удалить момент?'))) act(post('/api/moments/' + m.id + '/delete', { file: true }), T('Момент удалён'));
          } }, icon('trash')))));
  }

  function renderShortsTab(root) {
    var M = S.moments;
    var LAYOUT = { split: T('Вебка сверху, игра снизу'), blur: T('Игра на размытом фоне'), full: T('Игра на весь экран'), cam: T('Только вебка') };
    var card = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: T('Готовые шортсы') }),
      btn('folder', T('Открыть папку'), { class: 'small', onclick: function () { act(post('/api/open-folder', { which: 'shorts' })); } })));
    if (M.job && M.job.percent < 100 && !M.job.error) card.appendChild(h('div', { class: 'infobox' }, T('Делаю шортс… {0}%', [M.job.percent])));
    if (!M.shorts.length) card.appendChild(h('div', { class: 'empty', text: T('Шортсов пока нет — откройте момент и нажмите «Сделать шортс».') }));
    M.shorts.forEach(function (s) {
      var mo = M.list.filter(function (m) { return m.id === s.moment; })[0];
      var mini = h('div', { class: 'mini' + (mo && mo.thumb ? '' : ' g2') });
      if (mo && mo.thumb) mini.appendChild(h('img', { src: '/moments/' + mo.id + '/thumb.jpg', alt: '' }));
      card.appendChild(h('div', { class: 'short-row' }, mini,
        h('div', { class: 'grow' }, h('b', { text: s.title }), h('div', { class: 'muted small', text: fmtDateTime(s.createdAt) + ' · ' + fmtOffset(Math.round(s.duration)) + ' · 1080×1920 · ' + fmtSize(s.size) + ' · ' + (LAYOUT[s.layout] || '') })),
        h('div', { class: 'row' },
          btn('play', T('Посмотреть'), { class: 'small', onclick: function () { videoModal(s.title, '/shorts/' + s.id + '.mp4'); } }),
          h('a', { class: 'btn small', href: 'https://studio.youtube.com', target: '_blank', rel: 'noopener noreferrer', text: 'YouTube Studio ↗' }),
          h('a', { class: 'btn small', href: 'https://www.tiktok.com/tiktokstudio/upload', target: '_blank', rel: 'noopener noreferrer', text: 'TikTok ↗' }),
          h('button', { class: 'ghost small sq', title: T('Удалить'), 'aria-label': T('Удалить'), onclick: function () { if (confirm(T('Удалить шортс «{0}»?', [s.title]))) act(post('/api/shorts/' + s.id + '/delete'), T('Шортс удалён')); } }, icon('trash')))));
    });
    root.appendChild(card);
    root.appendChild(h('div', { class: 'infobox' }, T('Шортс загружаете вы сами: кнопка открывает страницу загрузки YouTube Studio или TikTok, файл перетаскивается из папки. Через API бот не загружает: YouTube оставляет такие видео из личных проектов Google Cloud приватными.')));
  }

  function renderMomentsSettings(root) {
    var M = S.moments, c = M.cfg;
    var tg = function (key, label) { return toggle(!!c[key], function (v) { var p = {}; p[key] = v; saveMomentsCfg(p); }, label); };
    var numIn = function (key, label, min, max) {
      var el = h('input', { type: 'number', min: min, max: max, value: c[key], class: 'num-s', 'aria-label': label, onchange: function () { var p = {}; p[key] = Number(el.value); saveMomentsCfg(p); } });
      return el;
    };
    var rewardAdd = h('select', { 'aria-label': T('Добавить награду'), onchange: function () { if (rewardAdd.value) saveMomentsCfg({ rewardIds: c.rewardIds.concat([rewardAdd.value]) }); } },
      h('option', { value: '', text: T('+ награда…') }),
      S.rewards.filter(function (r) { return c.rewardIds.indexOf(r.id) < 0; }).map(function (r) { return h('option', { value: r.id, text: r.title }); }));
    var catchCard = h('div', { class: 'card' }, h('h2', { text: T('Что считать моментом') }),
      opt(T('Всплеск чата'), T('Сообщений за полминуты стало в несколько раз больше обычного для этого стрима.'), tg('chat', T('Всплеск чата'))),
      c.chat ? h('div', { class: 'field slim' }, h('label', { text: T('Чувствительность') }),
        tabsCtl([[6, T('Реже (×6)')], [4, T('Обычно (×4)')], [3, T('Чаще (×3)')]], c.chatFactor, function (v) { saveMomentsCfg({ chatFactor: v }); })) : null,
      opt(T('Рейд'), T('От этого числа зрителей:'), tg('raid', T('Рейд'))),
      c.raid ? h('div', { class: 'row slim-row' }, numIn('raidMin', T('Рейд от, зрителей'), 1, 100000), h('span', { class: 'muted small', text: T('зрителей') })) : null,
      opt(T('Донаты'), T('Любой Super Chat, а ещё bits и подарочные подписки — от этих чисел:'), tg('paid', T('Донаты'))),
      c.paid ? h('div', { class: 'row slim-row' }, h('span', { class: 'muted small', text: T('bits от') }), numIn('bitsMin', T('Bits от'), 1, 1000000), h('span', { class: 'muted small', text: T('подарочных подписок от') }), numIn('giftsMin', T('Подарочных подписок от'), 1, 1000)) : null,
      opt(T('Награды'), T('Какие награды отмечать моментом:'), tg('rewards', T('Награды'))),
      h('div', { class: 'chips' }, c.rewardIds.map(function (id) {
        var r = S.rewards.filter(function (x) { return x.id === id; })[0];
        return h('button', { class: 'chip active', title: T('Убрать'), onclick: function () { saveMomentsCfg({ rewardIds: c.rewardIds.filter(function (x) { return x !== id; }) }); } }, (r ? r.title : id) + ' ×');
      }), rewardAdd),
      opt(T('Кнопка «Момент!»'), T('В Пульте, в доке OBS, а также команда !момент в чате для модераторов и VIP.'), tg('manual', T('Кнопка «Момент!»'))));
    var saveCard = h('div', { class: 'card' }, h('h2', { text: T('Что сохранять') }),
      opt(T('Видео из OBS (буфер повтора)'), T('Последние секунды стрима в хорошем качестве — из них делаются шортсы. Длина — как в настройках буфера повтора OBS.'), tg('video', T('Видео из OBS'))),
      opt(T('Включать буфер повтора, когда начинается эфир'), T('Иначе включите его в OBS сами: кнопка «Начать буфер повтора».'), tg('autoReplay', T('Включать буфер повтора'))),
      opt(T('Метка в записи Twitch'), M.canMarker ? T('Момент легко найти в записи трансляции и в «Создателе клипов».') : T('Нужно разрешение: «Настройки» → «Войти заново».'), tg('marker', T('Метка в записи Twitch'))),
      opt(T('Клип на Twitch'), M.canClip ? T('Клип сразу виден всем на вашем канале. По умолчанию выключено.') : T('Клип сразу виден всем на вашем канале. Нужно разрешение: «Настройки» → «Войти заново».'), tg('clip', T('Клип на Twitch'))),
      opt(T('Не чаще одного момента в, мин'), T('Чтобы одна волна в чате не дала десять одинаковых моментов. Кнопки это не касается.'), numIn('gapMin', T('Не чаще одного момента в, мин'), 0, 60)),
      opt(T('Удалять моменты и их видео старше, дн.'), T('Видео из OBS занимают место: обычно 30–100 МБ на момент. 0 — не удалять.'), numIn('keepDays', T('Удалять старше, дн.'), 0, 365)));
    root.appendChild(h('div', { class: 'grid cols-2' }, catchCard, saveCard));

    var isSlM = M.app === 'streamlabs';
    var rb = h('div', { class: 'infobox', text: T('Проверяю буфер повтора в {0}…', [appShort()]) });
    var obsCard = h('div', { class: 'card' }, h('h2', { text: T('Один раз в {0}', [appShort()]) }),
      h('ol', { class: 'small' },
        h('li', { text: isSlM
          ? T('«Настройки» → «Вывод» → «Буфер повтора» → включите буфер повтора (длительность 30–60 с) и проверьте папку сохранения видео.')
          : T('«Настройки» → «Вывод» → «Буфер повтора» → «Включить буфер повтора». Длительность — 30–60 с.') }),
        h('li', { text: T('Остальное бот сделает сам: включит буфер в начале эфира и сохранит видео в момент.') })), rb);
    api('GET', '/api/moments/replay').then(function (r) {
      rb.className = r.ok && r.active ? 'infobox' : 'warnbox';
      rb.textContent = r.ok ? (r.active ? T('Буфер повтора в {0} сейчас включён.', [appShort()]) : T('Буфер повтора в {0} сейчас выключен — бот включит его, когда начнётся эфир (если он настроен в программе).', [appShort()])) : r.error;
    }, function () { rb.textContent = ''; });
    var ff = M.ffmpeg;
    var ffCard = h('div', { class: 'card' }, h('h2', { text: T('Программа для шортсов') }),
      h('p', { class: 'small', text: T('Для вертикального видео нужна бесплатная программа ffmpeg (≈ {0} МБ). Бот скачает её с GitHub (сборка gyan.dev) и проверит файл.', [ff.sizeMb]) }),
      ff.busy ? h('div', { class: 'infobox' }, h('span', { class: 'spinner' }), ' ', (ff.step || T('Скачиваю ffmpeg…')))
        : ff.installed ? h('div', { class: 'row' }, h('span', { class: 'badge ok', text: ff.source === 'path' ? T('Найдена на компьютере') : T('Установлена') }),
          ff.source === 'bot' ? h('button', { class: 'ghost small', text: T('Удалить ffmpeg'), onclick: function () { if (confirm(T('Удалить ffmpeg? Шортсы делать не получится, пока не установите снова.'))) act(post('/api/ffmpeg/remove')); } }) : null)
          : h('div', { class: 'row' }, btn('download', T('Установить ffmpeg'), { class: 'primary small', onclick: function () { act(post('/api/ffmpeg/install')); } }), h('span', { class: 'muted small', text: T('не установлена') })),
      ff.error && !ff.busy ? h('div', { class: 'warnbox', text: ff.error }) : null);
    var W = M.whisper;
    var whCard = h('div', { class: 'card' }, h('h2', { text: T('Распознавание речи для субтитров') }),
      h('p', { class: 'small', text: T('Субтитры в шортсах пишет программа whisper.cpp с моделью Whisper small (≈ {0} МБ). Работает на вашем компьютере, без интернета; бот скачивает её с GitHub и Hugging Face и проверяет файлы.', [W.sizeMb]) }),
      W.busy ? h('div', { class: 'infobox' }, h('span', { class: 'spinner' }), ' ', W.step || T('Устанавливается…'))
        : W.installed ? h('div', { class: 'row' }, h('span', { class: 'badge ok', text: T('Установлено') }),
          h('button', { class: 'ghost small', text: T('Удалить'), onclick: function () { if (confirm(T('Удалить распознавание речи? Субтитры делать не получится, пока не установите снова.'))) act(post('/api/whisper/remove')); } }))
          : h('div', { class: 'row' }, btn('download', T('Установить'), { class: 'primary small', onclick: function () { act(post('/api/whisper/install')); } }), h('span', { class: 'muted small', text: T('не установлено') })),
      W.error && !W.busy ? h('div', { class: 'warnbox', text: W.error }) : null);
    root.appendChild(h('div', { class: 'grid cols-2 needs' }, obsCard, ffCard));
    root.appendChild(h('div', { class: 'grid cols-2 needs' }, whCard));

  }

  // ---- редактор шортса ----
  function openShortEditor(m) {
    var c = S.moments.cfg;
    var dur = m.duration || 45;
    var start = Math.max(0, Math.round((dur - 35) * 2) / 2);
    shortEd = { id: m.id, dur: dur, layout: c.layout, start: start, end: Math.min(dur, start + 30), title: reasonTitle(m).slice(0, 60), sub: '', tag: c.tag, cam: { x: c.cam.x, y: c.cam.y, w: c.cam.w, h: c.cam.h }, preview: '', busy: false, error: '',
      subsOn: false, lang: I18N.lang() === 'en' ? 'en' : 'ru', subs: [], recog: false, recogError: '' };
    renderMoments();
    window.scrollTo(0, 0);
    refreshPreview(0);
  }
  function shortOpts() { var e = shortEd; return { layout: e.layout, start: e.start, end: e.end, title: e.title, sub: e.sub, tag: e.tag, cam: e.cam, subs: e.subsOn ? e.subs : [] }; }

  /** Распознать речь в выбранном куске (субтитры). */
  function recognizeSpeech() {
    var e = shortEd;
    e.recog = true; e.recogError = '';
    renderMoments();
    api('POST', '/api/moments/' + e.id + '/transcribe', { start: e.start, end: e.end, lang: e.lang }).then(function (r) {
      if (shortEd !== e) return;
      e.recog = false; e.subs = r.subs;
      if (!r.subs.length) e.recogError = T('Речь не найдена в выбранном куске');
      renderMoments(); refreshPreview(0);
    }, function (err) { if (shortEd !== e) return; e.recog = false; e.recogError = err.message; renderMoments(); });
  }

  function subsCard() {
    var e = shortEd, W = S.moments.whisper;
    var card = h('div', { class: 'card' }, h('h3', { text: T('Субтитры по речи') }),
      opt(T('Субтитры'), T('Бот распознаёт речь в выбранном куске прямо на вашем компьютере (без интернета) и пишет её крупным текстом.'),
        toggle(e.subsOn, function (v) { e.subsOn = v; renderMoments(); refreshPreview(0); }, T('Субтитры'))));
    if (!e.subsOn) return card;
    if (!W.installed) {
      card.appendChild(W.busy ? h('div', { class: 'infobox' }, h('span', { class: 'spinner' }), ' ', W.step || T('Устанавливается…'))
        : h('div', { class: 'row' }, btn('download', T('Установить распознавание речи (≈ {0} МБ)', [W.sizeMb]), { class: 'primary small', onclick: function () { act(post('/api/whisper/install')); } }),
          h('span', { class: 'muted small', text: T('один раз') })));
      if (W.error && !W.busy) card.appendChild(h('div', { class: 'warnbox', text: W.error }));
      return card;
    }
    var lang = h('select', { 'aria-label': T('Язык речи'), onchange: function () { e.lang = lang.value; } },
      [['ru', T('Русский')], ['en', T('Английский')], ['auto', T('Определить сам')]].map(function (o) { return h('option', { value: o[0], text: o[1], selected: o[0] === e.lang }); }));
    card.appendChild(h('div', { class: 'row subs-head' }, lang,
      btn('voice', e.subs.length ? T('Распознать заново') : T('Распознать речь'), { class: 'primary small', disabled: e.recog || !S.moments.ffmpeg.installed, onclick: recognizeSpeech }),
      e.recog ? h('span', { class: 'muted small' }, h('span', { class: 'spinner' }), ' ', T('Распознаю речь… обычно 10–60 секунд')) : null));
    if (e.recogError) card.appendChild(h('div', { class: 'warnbox', text: e.recogError }));
    var inCut = e.subs.filter(function (s) { return s.to > e.start && s.from < e.end; });
    if (e.subs.length && !inCut.length) card.appendChild(h('p', { class: 'hint', text: T('В выбранном куске субтитров нет — распознайте заново.') }));
    if (inCut.length) {
      var list = h('div', { class: 'subs-list' });
      inCut.forEach(function (s) {
        var inp = h('input', { type: 'text', value: s.text, maxlength: 120, 'aria-label': T('Текст субтитра'), oninput: function () { s.text = inp.value; refreshPreview(); } });
        list.appendChild(h('div', { class: 'sub-row' },
          h('span', { class: 'mono small dim', text: fmtOffset(Math.max(0, Math.round(s.from - e.start))) + '–' + fmtOffset(Math.round(Math.min(e.end, s.to) - e.start)) }), inp,
          h('button', { class: 'ghost small sq', title: T('Убрать'), 'aria-label': T('Убрать'), onclick: function () { e.subs.splice(e.subs.indexOf(s), 1); renderMoments(); refreshPreview(0); } }, icon('x'))));
      });
      card.appendChild(list);
      card.appendChild(h('p', { class: 'hint', text: T('Ошибки распознавания можно исправить прямо в строках. Субтитры появятся в шортсе в те же секунды.') }));
    }
    return card;
  }
  function refreshPreview(delay) {
    clearTimeout(previewTimer);
    if (!S.moments.ffmpeg.installed) return;
    previewTimer = setTimeout(function () {
      var e = shortEd;
      if (!e) return;
      e.busy = true; updatePreviewBox();
      api('POST', '/api/moments/' + e.id + '/preview', shortOpts()).then(function (r) { if (shortEd !== e) return; e.busy = false; e.error = ''; e.preview = r.url; updatePreviewBox(); },
        function (err) { if (shortEd !== e) return; e.busy = false; e.error = err.message; updatePreviewBox(); });
    }, delay === undefined ? 600 : delay);
  }
  function updatePreviewBox() {
    var box = $('short-phone');
    if (!box || !shortEd) return;
    clear(box);
    if (shortEd.preview) box.appendChild(h('img', { src: shortEd.preview, alt: T('Предпросмотр шортса') }));
    else box.appendChild(h('div', { class: 'ph-empty', text: S.moments.ffmpeg.installed ? T('Готовлю предпросмотр…') : T('Предпросмотр появится после установки ffmpeg') }));
    if (shortEd.busy) box.appendChild(h('span', { class: 'ph-busy' }, h('span', { class: 'spinner' })));
    var er = $('short-error');
    if (er) { er.hidden = !shortEd.error; er.textContent = shortEd.error; }
  }

  function camPicker() {
    var e = shortEd;
    var rect = { x: e.cam.x, y: e.cam.y, w: e.cam.w, h: e.cam.h };
    var box = h('div', { class: 'cam-pick' });
    var img = h('img', { src: '/moments/' + e.id + '/thumb.jpg', alt: '', draggable: 'false' });
    var sel = h('div', { class: 'cam-sel' });
    var place = function () { sel.style.left = rect.x * 100 + '%'; sel.style.top = rect.y * 100 + '%'; sel.style.width = rect.w * 100 + '%'; sel.style.height = rect.h * 100 + '%'; };
    place();
    box.appendChild(img); box.appendChild(sel);
    var start = null;
    var pos = function (ev) { var b = box.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (ev.clientX - b.left) / b.width)), y: Math.max(0, Math.min(1, (ev.clientY - b.top) / b.height)) }; };
    box.addEventListener('pointerdown', function (ev) { start = pos(ev); box.setPointerCapture(ev.pointerId); ev.preventDefault(); });
    box.addEventListener('pointermove', function (ev) {
      if (!start) return;
      var p = pos(ev);
      rect = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      place();
    });
    box.addEventListener('pointerup', function () { start = null; });
    modal(T('Где вебка на экране?'), h('div', null, h('p', { class: 'small muted', text: T('Обведите вебку рамкой мышкой. Бот запомнит место для следующих шортсов.') }), box), [
      h('button', { class: 'primary', text: T('Готово'), onclick: function () {
        if (rect.w < 0.05 || rect.h < 0.05) { toast(T('Рамка слишком маленькая'), 'bad'); return; }
        e.cam = rect; closeModal(); refreshPreview(0); renderMoments();
      } }),
      h('button', { class: 'ghost', text: T('Отмена'), onclick: closeModal })]);
  }

  function renderShortEditor(root) {
    var e = shortEd;
    var M = S.moments;
    var m = M.list.filter(function (x) { return x.id === e.id; })[0];
    root.appendChild(pageHead(T('Шортс: «{0}»', [reasonTitle(m)]), T('Момент {0} · видео {1} с. Выберите раскладку и кусок — бот сделает вертикальное видео 1080×1920.', [m.offset !== null ? fmtOffset(m.offset) : fmtTime(m.at), Math.round(e.dur)]),
      [h('button', { class: 'ghost', text: T('← К моментам'), onclick: function () { shortEd = null; renderMoments(); } })]));
    if (!M.ffmpeg.installed) root.appendChild(h('div', { class: 'warnbox' }, T('Для шортсов нужна программа ffmpeg. '),
      M.ffmpeg.busy ? T('Устанавливается…') : h('button', { class: 'small primary', text: T('Установить ffmpeg'), onclick: function () { act(post('/api/ffmpeg/install')); } })));
    var LAYOUTS = [['split', T('Вебка сверху, игра снизу')], ['blur', T('Игра на размытом фоне')], ['full', T('Игра на весь экран')], ['cam', T('Только вебка')]];
    var lay = h('div', { class: 'layouts' }, LAYOUTS.map(function (l) {
      return h('button', { class: 'lay' + (e.layout === l[0] ? ' active' : ''), 'aria-pressed': e.layout === l[0] ? 'true' : 'false', onclick: function () { e.layout = l[0]; renderMoments(); refreshPreview(0); } },
        h('i', { class: 'li li-' + l[0] }), h('span', { text: l[1] }));
    }));
    var needCam = e.layout !== 'blur';
    var camRow = needCam ? h('div', { class: 'row cam-row' },
      btn('monitor', T('Где вебка на экране…'), { class: 'small', disabled: !m.thumb, title: m.thumb ? '' : T('Нужен кадр момента — он появится после установки ffmpeg'), onclick: camPicker }),
      h('span', { class: 'muted small', text: T('рамка: {0}% × {1}% кадра', [Math.round(e.cam.w * 100), Math.round(e.cam.h * 100)]) })) : null;

    var times = h('b');
    var setTimes = function () { times.textContent = fmtOffset(e.start) + ' — ' + fmtOffset(e.end) + ' · ' + T('{0} с', [Math.round((e.end - e.start) * 10) / 10]); };
    var rs = h('input', { type: 'range', min: 0, max: e.dur, step: 0.5, value: e.start, 'aria-label': T('Начало'), oninput: function () { e.start = Math.min(Number(rs.value), e.end - 1); rs.value = e.start; setTimes(); }, onchange: function () { refreshPreview(); } });
    var re = h('input', { type: 'range', min: 0, max: e.dur, step: 0.5, value: e.end, 'aria-label': T('Конец'), oninput: function () { e.end = Math.max(Number(re.value), e.start + 1); re.value = e.end; setTimes(); }, onchange: function () { refreshPreview(); } });
    setTimes();
    var title = h('input', { type: 'text', value: e.title, maxlength: 60, 'aria-label': T('Заголовок сверху'), oninput: function () { e.title = title.value; refreshPreview(); } });
    var sub = h('input', { type: 'text', value: e.sub, maxlength: 80, placeholder: T('например: «Это было неожиданно»'), 'aria-label': T('Подпись снизу'), oninput: function () { e.sub = sub.value; refreshPreview(); } });
    var job = M.job && M.job.moment === e.id ? M.job : null;
    var running = job && job.percent < 100 && !job.error;
    var make = h('div', { class: 'card make', id: 'short-make' },
      h('div', { class: 'row' }, btn('video', T('Сделать шортс'), { class: 'primary', disabled: !M.ffmpeg.installed || running, onclick: function () {
        act(post('/api/moments/' + e.id + '/short', shortOpts()), T('Делаю шортс…'));
      } }), h('span', { class: 'muted small', text: T('файл попадёт во вкладку «Шортсы»') })),
      running ? [h('div', { class: 'bar' }, (function () { var i = h('i'); i.style.width = job.percent + '%'; return i; })()), h('div', { class: 'muted small', text: T('Делаю шортс… {0}%', [job.percent]) })] : null,
      job && job.error ? h('div', { class: 'warnbox', text: job.error }) : null,
      job && job.percent === 100 && job.file ? h('div', { class: 'infobox' }, T('Шортс готов: {0}', [job.file]), ' ',
        h('button', { class: 'small', text: T('Открыть папку'), onclick: function () { act(post('/api/open-folder', { which: 'shorts' })); } }), ' ',
        h('button', { class: 'small ghost', text: T('Все шортсы'), onclick: function () { shortEd = null; TABS.moments = 'shorts'; renderMoments(); } })) : null);

    root.appendChild(h('div', { class: 'editor' },
      h('div', { class: 'phone-wrap' }, h('div', { class: 'phone', id: 'short-phone' }), h('div', { class: 'muted small center', text: T('Предпросмотр · 9:16') }), h('div', { class: 'warnbox small', id: 'short-error', hidden: true })),
      h('div', { class: 'stack' },
        h('div', { class: 'card' }, h('h3', { text: T('Раскладка') }), lay, camRow),
        h('div', { class: 'card' }, h('h3', { text: T('Кусок видео') }),
          h('div', { class: 'trim2' }, h('label', { class: 'small muted', text: T('Начало') }), rs, h('label', { class: 'small muted', text: T('Конец') }), re),
          h('div', { class: 'trim-times' }, h('span', { text: '0:00' }), times, h('span', { text: fmtOffset(Math.round(e.dur)) })),
          h('p', { class: 'hint', text: T('YouTube Shorts — до 3 минут, лучше 15–60 с. Момент обычно в конце видео: буфер повтора хранит то, что было до нажатия.') })),
        subsCard(),
        h('div', { class: 'card' }, h('h3', { text: T('Текст на видео') }),
          h('div', { class: 'form-grid' }, h('div', { class: 'field' }, h('label', { text: T('Заголовок сверху') }), title), h('div', { class: 'field' }, h('label', { text: T('Подпись снизу') }), sub)),
          M.channel ? opt(T('Ник канала в углу'), 'twitch.tv/' + M.channel, toggle(e.tag, function (v) { e.tag = v; refreshPreview(0); }, T('Ник канала в углу'))) : null),
        make)));
    updatePreviewBox();
  }

  /** Карточка в Пульте: «Момент!» и последние моменты. */
  function renderMomentsPult() {
    var card = $('moments-pult');
    if (!card || !S.moments) return;
    clear(card);
    var M = S.moments;
    card.hidden = !M.cfg.manual && !M.list.length;
    if (card.hidden) return;
    card.appendChild(h('div', { class: 'card-head' }, h('h2', { text: T('Моменты стрима') }), M.live ? h('span', { class: 'badge ok' }, h('span', { class: 'dot ok' }), T('в эфире')) : null));
    if (M.cfg.manual) card.appendChild(h('button', { class: 'big-moment', title: T('Отметить момент сейчас: бот сохранит последние секунды стрима'), onclick: markMoment }, icon('star'), T('Момент!')));
    M.list.slice(0, 3).forEach(function (m) {
      card.appendChild(h('div', { class: 'list-item' }, h('span', { class: 'mono small dim', text: m.offset !== null ? fmtOffset(m.offset) : fmtTime(m.at) }),
        h('span', { class: 'grow', text: reasonTitle(m) }),
        h('span', { class: 'badge' + (m.videoState === 'ok' ? ' ok' : m.videoState === 'pending' ? '' : ' warn'), text: m.videoState === 'ok' ? T('видео ✓') : m.videoState === 'pending' ? T('сохраняю…') : T('без видео') })));
    });
    card.appendChild(h('div', { class: 'small', style: 'margin-top:10px' }, goLink(T('Все моменты →'), 'moments', 'list')));
  }

  // ---------------- Пульт ----------------
  /** Плитка состояния. opts: control — элемент в строке названия, goto — [страница, вкладка]. */
  function statCard(label, v, actions, opts) {
    opts = opts || {};
    var card = h('div', { class: 'card stat' + (opts.goto ? ' link' : '') },
      h('div', { class: 'label' }, h('span', { text: label }), opts.control || (opts.goto ? icon('right') : null)),
      h('div', { class: 'value' }, h('span', { class: 'dot ' + v.cls }), v.text),
      h('div', { class: 'detail', text: v.detail || '' }),
      actions && actions.length ? h('div', { class: 'actions' }, actions) : null);
    if (opts.goto) card.addEventListener('click', function (e) { if (!e.target.closest('button, input, a')) goTo(opts.goto[0], opts.goto[1]); });
    return card;
  }


  function renderSetupCard() {
    var m = setupModel();
    var left = m.req.filter(function (x) { return !x.done; });
    var done = m.req.length - left.length;
    if (left.length) {
      var ring = h('div', { class: 'ring' }, h('span', { text: done + '/' + m.req.length }));
      ring.style.setProperty('--p', Math.round(done / m.req.length * 100) + '%');
      var steps = h('details', { class: 'setup-steps' }, h('summary', { text: T('Показать шаги') }), setupStepList(m.req), setupOptBlock(m.opt));
      steps.open = lsGet('tab-setup-open') !== '0';
      steps.addEventListener('toggle', function () { lsSet('tab-setup-open', steps.open ? '1' : '0'); });
      return h('div', { class: 'card setup' }, ring,
        h('div', null, h('h2', { style: 'margin:0', text: T('Настройка — {0} из {1}', [done, m.req.length]) }),
          h('p', { class: 'small muted', style: 'margin:4px 0 0', text: T('Осталось: {0}', [left.map(function (x) { return x.short; }).join(', ')]) }),
          steps));
    }
    if (lsGet('tab-setup-hidden') === '1') return null;
    // 2.46.0: когда обязательные шаги выполнены, баннер не мешает на «Эфире» (вернуть можно в «Настройки → Основное»).
    return null;
  }

  function renderPultTop() {
    var root = $('home-top');
    if (!root) return;
    clear(root);
    var st = S.status;

    var setupCard = renderSetupCard();
    if (setupCard) root.appendChild(setupCard);
    var tips = [];
    if (streamlabsDetected(st)) tips.push(switchToStreamlabsBox());
    if (loaderTipNeeded(st)) tips.push(loaderTipBox());
    if (tips.length) root.appendChild(h('div', { class: 'tips' }, tips));

    var qctl = $('live-quick');
    if (qctl) {
      clear(qctl);
      var active = st.mode === 'active';
      var audioOnly = !!S.settings.audioOnly;
      var vol = Number(S.settings.masterVolume);
      if (!isFinite(vol)) vol = 100;
      var volOut = h('b', { text: Math.round(vol) + '%' });
      var volTimer = 0;
      var volSlider = h('input', {
        type: 'range', min: '0', max: '100', value: String(Math.round(vol)),
        'aria-label': T('Общая громкость, %'),
        oninput: function () {
          var v = Number(volSlider.value);
          volOut.textContent = v + '%';
          clearTimeout(volTimer);
          volTimer = setTimeout(function () { saveSetting('masterVolume', v); }, 180);
        },
      });
      qctl.appendChild(h('label', { class: 'q-switch' }, toggle(active, function (v) { act(post('/api/settings', { mode: v ? 'active' : 'observe' })).then(load, load); }, T('Режим')), T('Режим')));
      qctl.appendChild(h('label', { class: 'q-switch' }, toggle(!audioOnly, function (v) { act(post('/api/settings', { audioOnly: !v }), v ? T('Видео включено') : T('Теперь все награды — только звук')).then(load, load); }, T('Видео')), T('Видео')));
      qctl.appendChild(h('div', { class: 'q-vol' }, icon('sound'), volSlider, volOut));
    }
  }

  // ---------------- Эфир: панель живых кнопок (2.10.0) ----------------
  // Быстрые кнопки эфира.
  var liveUI = { open: false };
  function liveBtn(label, opts) { return h('button', Object.assign({ class: 'live-btn' }, opts || {}), label); }
  function renderLiveBar() {
    var bar = $('live-bar'); if (!bar) return; clear(bar);
    var q = (S.queue && S.queue.items) || [];
    bar.appendChild(liveBtn(S.status.paused ? T('▶ Продолжить очередь') : T('⏸ Пауза очереди'), {
      class: S.status.paused ? 'is-on' : '',
      onclick: function () { act(post(S.status.paused ? '/api/queue/resume' : '/api/queue/pause')); },
    }));
    if (q.length) bar.appendChild(liveBtn(T('⏭ Пропустить ({0})', [q.length]), { onclick: function () { act(post('/api/queue/skip')); } }));
    if (moduleOn('moments')) {
      bar.appendChild(liveBtn(T('⭐ Момент!'), { onclick: markMoment }));
    }
    if (moduleOn('tts')) {
      var ttsOn = S.settings.ttsEnabled !== false;
      bar.appendChild(liveBtn(ttsOn ? T('🔊 Озвучка: вкл') : T('🔇 Озвучка: выкл'), {
        class: ttsOn ? '' : 'is-off',
        onclick: function () { saveSetting('ttsEnabled', !ttsOn); },
      }));
    }
  }
  function renderLiveForm() {}
  function renderLiveNow() {}
  function renderLive() { renderLiveBar(); }

  function renderPult() {
    var root = clear($('page-pult'));
    root.appendChild(pageHead(T('Эфир'), T('Главные кнопки на время стрима, очередь оповещений и то, что идёт прямо сейчас.'),
      [
        btn('monitor', T('Студия OBS'), { class: 'small', onclick: function () { goTo('stream', 'now'); } }),
        btn('play', T('Проверить оповещение'), { class: 'primary small', onclick: function () { act(post('/api/test'), T('Проверка добавлена в очередь')); } }),
      ]));
    root.appendChild(h('div', { id: 'home-top' }));
    root.appendChild(h('div', { class: 'card hero cmd-strip' },
      h('div', { class: 'live-bar', id: 'live-bar', role: 'group', 'aria-label': T('Кнопки на время эфира') }),
      h('div', { class: 'quick-ctl', id: 'live-quick' })));
    root.appendChild(h('div', { class: 'live-form', id: 'live-form', hidden: true }));
    root.appendChild(h('div', { class: 'card', id: 'live-now', hidden: true }));
    renderPultTop();
    renderLive();

    var sel = h('select', { class: 'grow', 'aria-label': T('— выберите награду —') }, h('option', { value: '', text: T('— выберите награду —') }),
      S.rewards.filter(hasMediaSet).map(function (r) { return h('option', { value: r.id, text: r.title + ' (' + r.cost + ')' }); }));
    var testCard = h('details', { class: 'pult-test-acc' },
      h('summary', null, icon('play'), h('span', { text: T('Проверить награду') }), h('span', { class: 'muted small', text: T('Баллы канала не списываются') }), icon('chev', 'chev')),
      h('div', { class: 'pult-test-body' },
        h('div', { class: 'row' }, sel, btn('play', T('Проверить'), { onclick: function () {
          if (!sel.value) return toast(T('Выберите награду'), 'bad');
          act(post('/api/rewards/' + encodeURIComponent(sel.value) + '/test'), T('Проверка добавлена в очередь'));
        } }))));
    root.appendChild(h('div', { class: 'pult-bento' },
      h('div', { class: 'stack' }, h('div', { class: 'card', id: 'queue-card' }), testCard),
      h('div', { class: 'stack' }, renderRedemptionsCard(10)),
      h('div', { class: 'stack' }, h('div', { class: 'attn', id: 'attn-box' }), h('div', { class: 'card', id: 'moments-pult', hidden: true }), h('div', { class: 'card', id: 'actions-pult', hidden: true }))));
    renderQueue();
    renderAttention();
    renderActionsPult();
    renderMomentsPult();
  }

  function renderQueue() {
    var card = $('queue-card');
    if (!card) return;
    clear(card);
    var q = S.queue;
    card.appendChild(h('div', { class: 'card-head' }, h('h2', { text: T('Очередь ({0})', [q.items.length]) }),
      h('div', { class: 'row' },
        btn('skip', T('Пропустить'), { class: 'small', disabled: !q.current, onclick: function () { act(post('/api/queue/skip')); } }),
        btn('trash', T('Очистить'), { class: 'small danger', disabled: !q.items.length, onclick: function () {
          if (confirm(T('Удалить из очереди все ожидающие оповещения?'))) act(post('/api/queue/clear'), T('Очередь очищена'));
        } }))));
    if (q.paused) card.appendChild(h('div', { class: 'warnbox', style: 'margin:0 0 12px', text: T('Очередь на паузе — новые оповещения ждут.') }));
    // 1.9.0: текст зрителя ждёт проверки перед озвучкой.
    if (q.held && q.held.length) {
      var held = h('div', { class: 'held-box' }, h('div', { class: 'held-head' }, icon('alert'), T('Текст ждёт проверки ({0})', [q.held.length])));
      q.held.forEach(function (it) {
        var send = function (action, okText) { return function () { act(post('/api/queue/held/' + encodeURIComponent(it.id) + '/' + action), okText); }; };
        held.appendChild(h('div', { class: 'held-item' },
          h('div', { class: 'held-who' }, h('b', { text: it.userName }), ' · ' + it.rewardTitle),
          h('div', { class: 'held-text', text: '«' + it.text + '»' }),
          h('div', { class: 'row' },
            btn('voice', T('Озвучить'), { class: 'small primary', onclick: send('voice', T('Текст будет озвучен')) }),
            it.hasMedia ? btn('sound', T('Без озвучки'), { class: 'small', title: T('Показать оповещение без озвучки текста'), onclick: send('mute') }) : null,
            btn('x', T('Отклонить'), { class: 'small danger', title: T('Оповещения не будет, баллы вернутся зрителю (у наград бота)'), onclick: send('reject', T('Отклонено')) }))));
      });
      card.appendChild(held);
    }
    if (q.current) card.appendChild(h('div', { class: 'now' }, h('div', { class: 'now-top' }, h('div', { class: 'eq' + (q.paused ? ' paused' : '') }, h('i'), h('i'), h('i')), h('span', { class: 'badge ok', text: T('Играет') }),
      h('span', { class: 'grow' }, h('b', { text: q.current.rewardTitle }), h('span', { class: 'muted', text: ' — ' + q.current.userName })))));
    if (window.TABStudio && window.TABStudio.isMounted()) window.TABStudio.refreshQueue();
    var list = h('div', { class: 'list' });
    q.items.forEach(function (it, i) {
      list.appendChild(h('div', { class: 'list-item' }, h('span', { class: 'qn', text: '#' + (i + 1) }),
        h('span', { class: 'grow' }, it.rewardTitle, h('span', { class: 'muted', text: ' — ' + it.userName })),
        h('button', { class: 'ghost small sq', title: T('Убрать'), 'aria-label': T('Убрать'), onclick: function () { act(post('/api/queue/remove/' + encodeURIComponent(it.id))); } }, icon('x'))));
    });
    if (!q.current && !q.items.length) list.appendChild(h('div', { class: 'empty', text: T('Очередь пуста') }));
    card.appendChild(list);
  }

  /** Предупреждения и ошибки за последние 2 часа — подробности в «Журнале». */
  function renderAttention() {
    var box = $('attn-box');
    if (!box) return;
    clear(box);
    var since = Date.now() - 2 * 3600 * 1000;
    var list = S.events.filter(function (e) { return (e.level === 'warn' || e.level === 'error') && e.ts >= since; }).slice(0, 3);
    // Статистика, история и итоги в Telegram считаются, только пока открыт док (или страница «Стрим») — это статус, а не подсказка.
    var noStats = S.status && typeof S.status.statsClients === 'number' && S.status.statsClients === 0;
    if (!list.length && !noStats) return;
    box.appendChild(h('h3', { style: 'margin:0', text: T('Нужно внимание') }));
    if (noStats) {
      box.appendChild(h('div', { class: 'warnbox', role: 'status' }, h('span', { text: T('Статистика считается, только пока открыт док в {0} — сейчас док закрыт', [appName()]) + ' ' }),
        goLink(T('Как добавить док в OBS →'), 'obs')));
    }
    list.forEach(function (e) {
      box.appendChild(h('div', { class: 'warnbox' + (e.level === 'error' ? ' bad' : '') }, h('span', { class: 'mono dim', text: fmtTime(e.ts) + '  ' }), e.message));
    });
    if (list.length) box.appendChild(h('div', { class: 'small' }, goLink(T('Все события — в «Журнале»'), 'log', 'events')));
  }

  function levelBadge(l) { return h('span', { class: 'badge ' + (l === 'error' ? 'bad' : l === 'warn' ? 'warn' : ''), text: l === 'error' ? T('ошибка') : l === 'warn' ? T('внимание') : T('инфо') }); }

  var STATUS_RU = {
    received: ['получено', ''], queued: ['в очереди', 'accent'], playing: ['играет', 'ok'], done: ['воспроизведено', 'ok'],
    failed: ['ошибка', 'bad'], skipped: ['пропущено', 'warn'], dropped: ['отменено', 'warn'], ignored: ['не настроено', ''],
    observed: ['наблюдение', ''], missed: ['пропущено (устарело)', 'warn'], held: ['ждёт проверки', 'warn'],
  };
  var SOURCE_RU = { eventsub: 'Twitch', recovery: 'восстановлено', simulate: 'симуляция', test: 'тест' };

  /** Активации наград: limit — короткий список для Пульта, без limit — таблица для «Журнала». */
  function renderRedemptionsCard(limit) {
    var stOf = function (r) { return STATUS_RU[r.status] ? [T(STATUS_RU[r.status][0]), STATUS_RU[r.status][1]] : [r.status, '']; };
    if (limit) {
      var card = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: T('Последние награды') }),
        h('span', { class: 'small' }, goLink(T('Весь журнал'), 'log', 'redemptions'))));
      if (!S.redemptions.length) { card.appendChild(h('div', { class: 'empty', text: T('Пока не было активаций') })); return card; }
      S.redemptions.slice(0, limit).forEach(function (r) {
        var st = stOf(r);
        card.appendChild(h('div', { class: 'feed-row' },
          h('span', { class: 'feed-time', text: fmtTime(r.received_at) }),
          h('div', { class: 'feed-main' }, h('b', { text: r.user_name || r.user_login }), h('span', { class: 'r', text: ' · ' + r.reward_title }),
            r.user_input ? h('div', { class: 'feed-q', title: r.user_input, text: '«' + r.user_input + '»' }) : null,
            r.status_msg ? h('div', { class: 'feed-q dim', title: r.status_msg, text: r.status_msg }) : null),
          h('span', { class: 'badge ' + st[1], text: st[0] })));
      });
      return card;
    }
    var full = h('div', { class: 'card' });
    if (!S.redemptions.length) { full.appendChild(h('div', { class: 'empty', text: T('Пока не было активаций') })); return full; }
    var tb = h('tbody');
    S.redemptions.slice(0, 25).forEach(function (r) {
      var st = stOf(r);
      tb.appendChild(h('tr', null,
        h('td', { class: 'muted mono', text: fmtTime(r.received_at) }),
        h('td', { text: r.user_name || r.user_login }),
        h('td', null, r.reward_title, r.user_input ? h('div', { class: 'muted small', text: '«' + r.user_input + '»' }) : null),
        h('td', null, h('span', { class: 'badge ' + st[1], text: st[0] }), r.status_msg ? h('div', { class: 'muted small', text: r.status_msg }) : null),
        h('td', { class: 'muted small', text: SOURCE_RU[r.source] ? T(SOURCE_RU[r.source]) : r.source })));
    });
    full.appendChild(h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', { text: T('Время') }), h('th', { text: T('Зритель') }), h('th', { text: T('Награда') }), h('th', { text: T('Статус') }), h('th', { text: T('Источник') }))), tb)));
    return full;
  }

  // ---------------- Награды ----------------
  function mediaOptions(selected, filter) {
    var opts = [h('option', { value: '', text: T('— нет —') })];
    S.media.filter(filter || function () { return true; }).forEach(function (m) {
      var kind = m.source === 'klipy' ? '🌐' : ({ audio: '🔊', video: '🎬', image: '🖼' }[m.kind] || '');
      opts.push(h('option', { value: m.id, text: kind + ' ' + m.name + (m.source === 'klipy' ? T(' (онлайн, Klipy)') : '') + (m.status === 'broken' ? T(' (повреждён!)') : ''), selected: m.id === selected }));
    });
    return opts;
  }

  function saveReward(id, patch) {
    return act(post('/api/rewards/' + encodeURIComponent(id), patch), T('Сохранено')).then(function (r) {
      for (var i = 0; i < S.rewards.length; i++) if (S.rewards[i].id === id) S.rewards[i] = r;
    });
  }

  var rewardFilter = 'all';
  var rewardOpen = {};

  /** Награде есть что показать: медиафайл или действие в OBS (2.2.0). */
  function hasMediaSet(r) { return !!(r.media_id || r.sound_id || r.video_id) || (r.meme_mode && r.meme_mode !== 'off') || !!rewardAction(r.id); }

  function renderRewards() {
    var root = clear(page === 'alerts' && TABS.alerts === 'rewards' && $('alerts-sub') ? $('alerts-sub') : $('page-rewards'));
    root.appendChild(pageHead(T('Награды'), T('Награды за баллы канала. Новые награды из Twitch приходят выключенными — включите и назначьте звук или видео.'), [
      btn('star', T('Создать награду «Выбор мема»…'), { class: 'primary', onclick: function () {
        var c = Number(prompt(T('Стоимость награды «🎬 Выбор мема» в баллах канала:'), '500'));
        if (!c || c < 1) return;
        if (!confirm(T('Создать в Twitch награду «🎬 Выбор мема» за {0} баллов с вводом текста? Зрители смогут выбирать мемы из каталога (!мемы), по ссылке с klipy.com или по поиску.', [c]))) return;
        act(post('/api/rewards/create-meme', { cost: c }), T('Награда «Выбор мема» создана и включена')).then(load);
      } }),
      btn('plus', T('Новая награда в Twitch'), { onclick: function () {
        var t = prompt(T('Название новой награды (до 45 символов):'), '');
        if (!t) return;
        var c = Number(prompt(T('Стоимость в баллах:'), '1000'));
        if (!c) return;
        var cd = Number(prompt(T('Перезарядка в секундах (0 — без перезарядки):'), '60') || 0);
        if (!confirm(T('Создать в Twitch награду «{0}» за {1} баллов? Она сразу станет видна зрителям.', [t, c]))) return;
        act(post('/api/rewards/create', { confirm: true, title: t, cost: c, cooldownSec: cd }), T('Награда создана — назначьте ей медиафайл и включите')).then(load);
      } }),
      btn('refresh', T('Обновить из Twitch'), { onclick: function () { act(post('/api/rewards/sync'), T('Список наград обновлён')).then(load); } }),
      h('button', { class: 'ghost', text: T('Добавить локальную тестовую'), onclick: function () {
        var t = prompt(T('Название тестовой награды (только для проверки, в Twitch не создаётся):'), T('Тестовая награда'));
        if (t) act(post('/api/rewards/local', { title: t })).then(load);
      } })]));

    if (!S.rewards.length) {
      root.appendChild(h('div', { class: 'card' }, h('div', { class: 'empty', text: S.status.auth.status === 'ok' ? T('Наград нет. Нажмите «Обновить из Twitch».') : T('Войдите в Twitch, чтобы загрузить награды, или добавьте локальную тестовую награду.') })));
      return;
    }
    var filters = [
      ['all', T('Все'), function () { return true; }],
      ['on', T('Включены'), function (r) { return !!r.bot_enabled; }],
      ['off', T('Выключены'), function (r) { return !r.bot_enabled; }],
      ['nomedia', T('Без медиафайла'), function (r) { return !hasMediaSet(r); }],
    ];
    var cur = filters.filter(function (f) { return f[0] === rewardFilter; })[0] || filters[0];
    root.appendChild(h('div', { class: 'chips' }, filters.map(function (f) {
      return h('button', { class: 'chip' + (f === cur ? ' active' : ''), 'aria-pressed': f === cur ? 'true' : 'false', onclick: function () { rewardFilter = f[0]; renderRewards(); } },
        f[1], ' ', h('span', { class: 'n', text: String(S.rewards.filter(f[2]).length) }));
    })));
    var list = S.rewards.filter(cur[2]);
    if (!list.length) root.appendChild(h('div', { class: 'card' }, h('div', { class: 'empty', text: T('Таких наград нет') })));
    list.forEach(function (r) { root.appendChild(rewardCard(r)); });
    root.appendChild(h('p', { class: 'hint', style: 'margin-top:16px' }, T('Награды загружаются из Twitch. Новые награды по умолчанию '), h('b', { text: T('выключены') }), T(' в боте — включите и назначьте им звук. Режим «С видео» показывает выбранное видео/GIF, «Только звук» — проигрывает только звук.')));
    root.appendChild(h('p', { class: 'hint' }, T('Значок «Другое приложение» означает, что награду создал Sound Alerts или другой сервис: бот может на неё реагировать, но изменить её в Twitch не может.')));
  }

  function mediaName(id) {
    var m = id && S.media.find(function (x) { return x.id === id; });
    return m ? m.name : '';
  }

  function rewardCard(r) {
    var raw = {}; try { raw = JSON.parse(r.raw || '{}'); } catch (e) { /* */ }
    var isLocal = r.id.indexOf('local-') === 0;
    var open = !!rewardOpen[r.id];
    var card = h('div', { class: 'card reward-card' + (r.bot_enabled ? '' : ' disabled') + (open ? ' open' : '') });
    var badges = [];
    if (isLocal) badges.push(h('span', { class: 'badge', text: T('Локальная (тест)') }));
    else if (r.manageable) badges.push(h('span', { class: 'badge accent', text: T('Создана ботом') }));
    else badges.push(h('span', { class: 'badge', text: T('Другое приложение') }));
    if (!isLocal && !r.twitch_enabled) badges.push(h('span', { class: 'badge warn', text: T('Выключена/на паузе в Twitch') }));
    var enabled = toggle(!!r.bot_enabled, function (v) {
      if (v && !r.manageable && !isLocal && S.settings.mode === 'active' &&
        !confirm(T('Включить «{0}» в боте?\n\nЕсли эту награду всё ещё обрабатывает Sound Alerts (его источник есть в {1}), оповещение прозвучит дважды. Сначала уберите или скройте источник Sound Alerts в {2}, либо включите «Режим наблюдения».', [r.title, appShort(), appShort()]))) {
        enabled.checked = false; return;
      }
      saveReward(r.id, { bot_enabled: v }).then(function () { if (rewardFilter !== 'all') renderRewards(); else { card.classList.toggle('disabled', !v); enLabel.textContent = v ? T('Включена') : T('Выключена'); } });
    }, T('Включена в боте'));
    var enLabel = h('span', { text: r.bot_enabled ? T('Включена') : T('Выключена') });
    var swatchColor = /^#[0-9a-f]{6}$/i.test(r.background_color) ? r.background_color : '#5C5C6B';
    var swatch = h('div', { class: 'swatch' }, icon('gift'));
    swatch.style.background = swatchColor;

    // Короткая сводка: что играет.
    var videoName = r.play_mode !== 'audio' ? mediaName(r.video_id) : '';
    var memeMeta = r.meme_mode === 'both' ? T('выбор мема: каталог + Klipy')
      : r.meme_mode === 'catalog' ? T('выбор мема: каталог')
      : r.meme_mode === 'klipy' ? T('выбор мема: Klipy') : '';
    var meta = h('div', { class: 'rw-meta' },
      memeMeta ? h('span', null, icon('star'), memeMeta) : null,
      videoName ? h('span', null, icon('video'), videoName) : null,
      mediaName(r.media_id) ? h('span', null, icon('sound'), mediaName(r.media_id)) : null,
      r.tts ? h('span', null, icon('voice'), T('озвучивает текст')) : null,
      rewardAction(r.id) ? h('span', null, icon('bolt'), T('действие «{0}»', [rewardAction(r.id).name])) : null,
      r.cooldown_sec ? h('span', null, icon('clock'), T('не чаще 1 раза в {0} с', [r.cooldown_sec])) : null,
      !hasMediaSet(r) ? h('span', { class: 'miss' }, icon('alert'), T('медиафайл не выбран')) : null);
    var toggleOpen = function () { rewardOpen[r.id] = !rewardOpen[r.id]; renderRewards(); };
    card.appendChild(h('div', { class: 'rw-head' }, swatch,
      h('div', { class: 'rw-info', onclick: toggleOpen },
        h('div', { class: 'reward-title' }, h('span', { text: r.title }), h('span', { class: 'rw-cost', text: T('{0} баллов', [r.cost]) }), badges), meta),
      h('div', { class: 'rw-ctl' },
        h('label', null, enLabel, enabled),
        btn('play', T('Проверить'), { class: 'small', onclick: function () { act(post('/api/rewards/' + encodeURIComponent(r.id) + '/test'), T('Проверка добавлена в очередь')); } }),
        h('button', { class: 'ghost small sq', title: open ? T('Свернуть') : T('Настроить'), 'aria-label': open ? T('Свернуть') : T('Настроить'), 'aria-expanded': open ? 'true' : 'false', onclick: toggleOpen }, icon('chev', 'chev')))));

    // Предупреждения видны и в свёрнутой карточке.
    var warns = [];
    [r.media_id, r.video_id, r.sound_id].forEach(function (id) {
      var m = id && S.media.find(function (x) { return x.id === id; });
      if (m && m.status === 'broken') warns.push(h('div', { class: 'warnbox', text: T('Медиафайл «{0}» повреждён: {1}', [m.name, m.status_msg]) }));
    });
    if (r.bot_enabled && !hasMediaSet(r)) warns.push(h('div', { class: 'warnbox', text: T('Награда включена, но медиафайл не выбран — оповещение не покажется.') }));
    if (!open) {
      if (warns.length) card.appendChild(h('div', { style: 'padding:0 14px 12px' }, warns));
      return card;
    }

    var media = h('select', { onchange: function () { saveReward(r.id, { media_id: media.value || null }); } }, mediaOptions(r.media_id));
    var video = h('select', { onchange: function () { saveReward(r.id, { video_id: video.value || null }).then(function () { renderRewards(); }); } }, mediaOptions(r.video_id, function (m) { return m.kind !== 'audio'; }));
    var hasVisual = !!r.video_id || !!(r.media_id && S.media.some(function (m) { return m.id === r.media_id && m.kind !== 'audio'; }));
    var onlineMedia = [r.video_id, r.media_id].map(function (id) { return id && S.media.find(function (m) { return m.id === id && m.source === 'klipy'; }); }).filter(Boolean)[0];
    var fallbackOk = !!(r.media_id && S.media.some(function (m) { return m.id === r.media_id && m.kind === 'audio' && m.source !== 'klipy'; }));
    var effectiveMode = hasVisual ? r.play_mode : 'audio';
    var chroma = h('input', { type: 'checkbox', class: 'toggle sm', checked: !!r.chroma_key, onchange: function () { saveReward(r.id, { chroma_key: chroma.checked }); } });
    var chromaField = h('label', { class: 'check', title: T('Для видео на зелёном фоне (green screen): зелёный станет прозрачным') }, chroma, T('Убрать зелёный фон (хромакей)'));
    var modeBtn = function (mode, ic, text) {
      return h('button', { class: 'small' + (effectiveMode === mode ? ' active' : ''), disabled: mode === 'video' && !hasVisual,
        title: mode === 'video' && !hasVisual ? T('Сначала выберите видео') : '',
        onclick: function () { saveReward(r.id, { play_mode: mode }).then(function () { renderRewards(); }); } }, icon(ic), text);
    };
    var modeSwitch = h('div', { class: 'field' }, h('label', { text: T('Воспроизведение') }),
      h('div', { class: 'tabs', style: 'margin:0;align-self:flex-start' }, modeBtn('video', 'video', T('С видео')), modeBtn('audio', 'sound', T('Только звук'))),
      S.settings.audioOnly ? h('span', { class: 'hint', text: T('Сейчас видео выключено для всех наград («Эфир» → Видео)') }) : null);
    var sound = h('select', { onchange: function () { saveReward(r.id, { sound_id: sound.value || null }); } }, mediaOptions(r.sound_id, function (m) { return m.kind === 'audio'; }));
    var volLabel = h('output', { text: r.volume + '%' });
    var vol = h('input', { type: 'range', min: 0, max: 100, value: r.volume, 'aria-label': T('Громкость: '), oninput: function () { volLabel.textContent = vol.value + '%'; }, onchange: function () { saveReward(r.id, { volume: Number(vol.value) }); } });
    var numField = function (label, key, value, scale, hint) {
      var inp = h('input', { type: 'number', min: 0, step: scale === 1000 ? 0.5 : 1, value: scale === 1000 ? value / 1000 : value, onchange: function () {
        var p = {}; p[key] = Math.round(Number(inp.value) * scale); saveReward(r.id, p);
      } });
      return h('div', { class: 'field' }, h('label', { text: label }), inp, hint ? h('span', { class: 'hint', text: hint }) : null);
    };
    var caption = toggle(!!r.show_caption, function (v) { saveReward(r.id, { show_caption: v }); }, T('Показывать подпись'));
    var tts = toggle(!!r.tts, function (v) { saveReward(r.id, { tts: v }).then(function () { load(); }); }, T('Озвучить текст зрителя'));
    var ttsHint = !r.tts ? T('Зритель пишет текст при получении награды — бот читает его голосом Windows (после звука или видео награды)')
      : r.manageable || isLocal || raw.is_user_input_required ? T('Голос и проверка текста — в разделе «Озвучка»')
        : T('Включите у этой награды на Twitch «Требовать ввод текста» — иначе зритель не сможет написать текст.');

    // 2.34.0: выбор мема зрителем
    var memeMode = r.meme_mode || 'off';
    var memeOn = memeMode !== 'off';
    var memeKlipyOn = memeMode === 'both' || memeMode === 'klipy';
    var memeModeSel = h('select', { onchange: function () { saveReward(r.id, { meme_mode: memeModeSel.value }).then(function () { load(); }); } }, [
      h('option', { value: 'off', text: T('Обычная награда (выбранный файл)'), selected: memeMode === 'off' }),
      h('option', { value: 'both', text: T('Каталог + поиск в Klipy (рекомендуется)'), selected: memeMode === 'both' }),
      h('option', { value: 'catalog', text: T('Только из каталога Медиатеки'), selected: memeMode === 'catalog' }),
      h('option', { value: 'klipy', text: T('Только поиск в Klipy и ссылки klipy.com'), selected: memeMode === 'klipy' }),
    ]);
    var memeType = r.meme_klipy_type || 'clips_or_gifs';
    var memeTypeSel = h('select', { onchange: function () { saveReward(r.id, { meme_klipy_type: memeTypeSel.value }); } }, [
      h('option', { value: 'clips_or_gifs', text: T('Видео-клипы со звуком (если нет — GIF)'), selected: memeType === 'clips_or_gifs' }),
      h('option', { value: 'clips', text: T('Только видео-клипы со звуком'), selected: memeType === 'clips' }),
      h('option', { value: 'gifs', text: T('Только GIF (без чужого звука)'), selected: memeType === 'gifs' }),
      h('option', { value: 'stickers', text: T('Только стикеры'), selected: memeType === 'stickers' }),
    ]);
    var memeRev = toggle(!!r.meme_review, function (v) { saveReward(r.id, { meme_review: v }); }, T('Проверять в доке перед показом'));

    var body = h('div', { class: 'reward-body' });
    if (r.prompt) body.appendChild(h('div', { class: 'muted small prompt', text: r.prompt }));
    warns.forEach(function (w) { body.appendChild(w); });
    if (memeOn && !r.manageable && !isLocal && !raw.is_user_input_required) {
      body.appendChild(h('div', { class: 'warnbox', text: T('Включите у этой награды на Twitch «Требовать ввод текста» — иначе зритель не сможет выбрать мем.') }));
    }
    if (memeKlipyOn && !S.settings.klipyApiKey) {
      body.appendChild(h('div', { class: 'warnbox', text: T('Чтобы работал поиск мемов в Klipy, вставьте ключ API в «Настройки» → «Ключи сервисов».') }));
    } else if (memeKlipyOn && S.settings.klipyContentFilter === 'off') {
      body.appendChild(h('div', { class: 'warnbox', text: T('Фильтр контента Klipy сейчас выключен — для поиска зрителей лучше поставить «Средний» или «Строгий» в «Настройки» → «Ключи сервисов».') }));
    }
    if (onlineMedia) body.appendChild(h('div', { class: fallbackOk ? 'infobox' : 'warnbox', text: fallbackOk
      ? T('🌐 «{0}» показывается онлайн с сервера Klipy. Если Klipy недоступен — сыграет «Звук (основной файл)».', [onlineMedia.name])
      : T('🌐 «{0}» показывается онлайн с сервера Klipy. Выберите «Звук (основной файл)» — он сыграет, если Klipy или интернет недоступны; иначе оповещения не будет.', [onlineMedia.name]) }));
    body.appendChild(h('div', { class: 'col' }, h('h3', { text: T('Что показывать') }),
      h('div', { class: 'field' }, h('label', { text: T('Выбор мема зрителем') }), memeModeSel,
        h('span', { class: 'hint', text: T('Зритель пишет номер/название из каталога (!мемы), ссылку с klipy.com или слово для поиска. Если не нашлось — баллы возвращаются.') })),
      memeKlipyOn ? h('div', { class: 'field' }, h('label', { text: T('Формат мемов в Klipy') }), memeTypeSel) : null,
      memeOn ? opt(T('Проверять в доке перед показом'), T('По умолчанию выкл. — мем показывается сразу (защищают фильтр Klipy и чёрный список слов).'), memeRev) : null,
      modeSwitch,
      h('div', { class: 'field' }, h('label', { text: T('Звук (основной файл)') }), media),
      h('div', { class: 'field' }, h('label', { text: T('Видео / GIF / картинка') }), video, h('span', { class: 'hint', text: T('В режиме «С видео» у видео играет его собственный звук') })),
      chromaField,
      h('div', { class: 'field' }, h('label', { text: T('Звук к видео/GIF (необязательно)') }), sound),
      rewardActionField(r)));

    body.appendChild(h('div', { class: 'col' }, h('h3', { text: T('Как показывать') }),
      h('div', { class: 'field' }, h('label', { text: T('Громкость') }), h('div', { class: 'range-row' }, vol, volLabel)),
      h('div', { class: 'form-grid' },
        numField(T('Длительность, с'), 'duration_ms', r.duration_ms, 1000, T('0 — до конца видео/звука')),
        numField(T('Задержка перед показом, с'), 'delay_ms', r.delay_ms, 1000),
        numField(T('Антиспам: повтор от зрителя не чаще, с'), 'cooldown_sec', r.cooldown_sec, 1, T('0 — без ограничения'))),
      opt(T('Показывать подпись'), null, caption),
      opt(T('Озвучить текст зрителя'), ttsHint, tts)));

    var actions = h('div', { class: 'reward-actions' },
      btn('play', T('Проверить'), { class: 'primary small', onclick: function () { act(post('/api/rewards/' + encodeURIComponent(r.id) + '/test'), T('Проверка добавлена в очередь')); } }),
      btn('bolt', T('Проверить как настоящее событие Twitch'), { class: 'small', title: T('Проверка всего пути обработки (включено/выключено, режим, очередь) без списания баллов'), onclick: function () {
        var inp = '';
        if (r.meme_mode && r.meme_mode !== 'off') {
          var ask = prompt(T('Что написал зритель (номер из каталога, название, ссылка klipy.com или слово для поиска):'), '1');
          if (ask === null) return;
          inp = ask;
        }
        act(post('/api/rewards/' + encodeURIComponent(r.id) + '/simulate', { user: 'test_viewer', input: inp })).then(function (res) {
          var m = { queued: T('Событие обработано и поставлено в очередь'), held: T('Отправлено на проверку в док'), ignored: T('Событие получено, но награда выключена или не настроена'), observed: T('Режим наблюдения: событие записано без воспроизведения'), skipped: T('Пропущено (очередь/антиспам)'), failed: T('Ошибка: проверьте медиафайл') };
          toast(m[res.result] || (T('Результат: {0}', [res.result])), res.result === 'queued' || res.result === 'held' ? 'ok' : '');
        });
      } }));
    if (!isLocal && !r.manageable) {
      actions.appendChild(btn('copy', T('Создать свою копию в Twitch…'), { class: 'small ghost', onclick: function () { cloneReward(r); } }));
    }
    if (r.manageable) {
      var paused = raw.is_paused;
      actions.appendChild(btn(paused ? 'play' : 'pause', paused ? T('Снять с паузы в Twitch') : T('Поставить на паузу в Twitch'), { class: 'small ghost', onclick: function () {
        act(post('/api/rewards/' + encodeURIComponent(r.id) + '/twitch', { is_paused: !paused }), T('Изменено в Twitch')).then(load);
      } }));
      actions.appendChild(h('button', { class: 'small ghost', text: T('Переименовать…'), onclick: function () {
        var t = prompt(T('Новое название награды в Twitch (до 45 символов):'), r.title);
        if (t && t !== r.title) act(post('/api/rewards/' + encodeURIComponent(r.id) + '/twitch', { title: t }), T('Переименовано')).then(load);
      } }));
      actions.appendChild(h('button', { class: 'small ghost', text: T('Стоимость…'), onclick: function () {
        var c = prompt(T('Новая стоимость в баллах:'), String(r.cost));
        if (c && Number(c) !== r.cost) act(post('/api/rewards/' + encodeURIComponent(r.id) + '/twitch', { cost: Number(c) }), T('Стоимость изменена')).then(load);
      } }));
    }
    body.appendChild(actions);
    card.appendChild(body);
    return card;
  }

  function cloneReward(r) {
    var msg = T('Создать в вашем канале Twitch НОВУЮ награду — копию «{0}» ({1} баллов)?\n\n• Копия будет создана НА ПАУЗЕ — зрители её не увидят, пока вы не снимете паузу.\n• Twitch требует уникальных названий, поэтому к названию добавится «★». Переименовать можно позже, после удаления старой награды.\n• Старая награда не изменяется.\n\nПродолжить?', [r.title, r.cost]);
    if (!confirm(msg)) return;
    act(post('/api/rewards/' + encodeURIComponent(r.id) + '/clone', { confirm: true }), T('Копия создана (на паузе)')).then(load);
  }

  // ---------------- Медиа ----------------
  function uploadFiles(files) {
    var list = Array.prototype.slice.call(files);
    var next = function () {
      var f = list.shift();
      if (!f) { load(); return; }
      toast(T('Загрузка «{0}»…', [f.name]));
      api('PUT', '/api/media', f, { 'x-file-name': encodeURIComponent(f.name), 'Content-Type': 'application/octet-stream' })
        .then(function (row) { toast(T('Файл «{0}» добавлен{1}', [row.name, (row.status === 'warning' ? ': ' + row.status_msg : '')]), row.status === 'warning' ? '' : 'ok'); },
          function (e) { toast('«' + f.name + '»: ' + e.message, 'bad'); })
        .then(next);
    };
    next();
  }

  // Перекодирование в браузере панели: файл проигрывается здесь (браузер знает больше кодеков, чем OBS/Streamlabs)
  // и записывается заново в WebM (VP9/VP8 + Opus) — этот формат понимают OBS и Streamlabs. Внешние программы не нужны.
  function recorderType(isVideo) {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    var list = isVideo ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'] : ['audio/webm;codecs=opus', 'audio/webm'];
    for (var i = 0; i < list.length; i++) if (MediaRecorder.isTypeSupported(list[i])) return list[i];
    return '';
  }

  function transcodeMedia(m) {
    var isVideo = m.kind === 'video';
    var type = recorderType(isVideo);
    if (!type) { toast(T('Этот браузер не умеет записывать WebM. Откройте панель в Chrome или Edge.'), 'bad'); return; }
    var el = h(isVideo ? 'video' : 'audio', { class: 'transcode-preview', preload: 'auto', playsinline: true });
    var bar = h('progress', { class: 'transcode-bar', max: 100, value: 0 });
    var status = h('p', { class: 'small muted', text: T('Нажмите «Начать».') });
    var replace = h('input', { type: 'checkbox', class: 'toggle sm', checked: true });
    var running = false, cancelled = false, rec = null, ctx = null, tick = 0, guard = 0;
    var canvas = null, drawTimer = 0, sawPicture = false, samples = 0;
    function noPictureMsg() {
      // Название кодека сервер достаёт из своего (русского) текста — панель от языка сообщения не зависит.
      return T('Браузер читает из этого файла только звук, а картинку — нет{0}.', [(m.videoCodec ? T(' (видео в кодеке {0})', [m.videoCodec]) : '')]) + ' ' + handbrakeTip();
    }
    function handbrakeTip() { return T('Перекодируйте файл бесплатной программой HandBrake в MP4 (H.264 + AAC) и загрузите заново.'); }
    function cleanup() {
      clearInterval(tick); clearTimeout(guard);
      if (drawTimer) clearInterval(drawTimer);
      canvas = null;
      try { el.pause(); } catch (e) { /* */ }
      el.removeAttribute('src'); try { el.load(); } catch (e) { /* */ }
      if (ctx) { ctx.close().catch(function () {}); ctx = null; }
    }
    function stopRec() { if (rec && rec.state !== 'inactive') rec.stop(); }
    var startBtn = h('button', { class: 'primary', text: T('Начать'), onclick: start });
    var cancelBtn = h('button', { text: T('Отмена'), onclick: function () { cancelled = true; stopRec(); cleanup(); closeModal(); } });
    modal(T('Перекодировать «{0}»', [m.name]), h('div', null,
      h('p', { class: 'small', text: T('Файл проиграется в этом окне и запишется заново в WebM ({0}) — этот формат понимают OBS и Streamlabs. Это займёт примерно столько же времени, сколько длится файл. Не закрывайте окно и не сворачивайте браузер.', [(isVideo ? 'VP9 + Opus' : 'Opus')]) }),
      isVideo ? h('div', { class: 'transcode-box' }, el) : el, bar, status,
      h('label', { class: 'check' }, replace, m.usedBy.length ? T('Заменить файл у наград ({0}) и удалить исходный', [m.usedBy.join(', ')]) : T('Удалить исходный файл после перекодирования'))),
      [startBtn, cancelBtn]);

    function fail(msg) {
      running = false; cleanup();
      status.textContent = msg; status.className = 'small bad-text';
      startBtn.disabled = true;
    }

    function start() {
      if (running) return;
      running = true; startBtn.disabled = true;
      status.className = 'small muted'; status.textContent = T('Загрузка файла…');
      // AudioContext создаётся сразу по клику — иначе браузер может не разрешить звук.
      var AC = window.AudioContext || window.webkitAudioContext;
      try { ctx = new AC(); } catch (e) { fail(T('Браузер не дал доступ к звуку: {0}', [e.message])); return; }
      var ready = new Promise(function (resolve, reject) {
        el.addEventListener('loadedmetadata', resolve, { once: true });
        el.addEventListener('error', function () {
          reject(new Error(T('Браузер тоже не может прочитать этот файл ({0}). Перекодируйте его бесплатной программой HandBrake в MP4 (H.264 + AAC) и загрузите заново.', [(el.error ? T('код {0}', [el.error.code]) : T('ошибка'))])));
        }, { once: true });
      });
      el.src = '/media/' + m.id;
      ready.then(function () {
        var dur = el.duration;
        if (!isFinite(dur) || dur <= 0) throw new Error(T('Не удалось определить длительность файла.'));
        if (dur > 600) throw new Error(T('Файл длиннее 10 минут — перекодируйте его программой HandBrake в MP4 (H.264 + AAC).'));
        var src = ctx.createMediaElementSource(el);
        var dest = ctx.createMediaStreamDestination();
        src.connect(dest); // в колонки не выводим: запись идёт беззвучно
        var tracks = dest.stream.getAudioTracks();
        if (isVideo) {
          // Видеодорожку браузер не читает (например, MPEG-4/DivX): он играет только звук, картинка была бы чёрной.
          if (!el.videoWidth || !el.videoHeight) throw new Error(noPictureMsg());
          // Кадры рисуются в canvas и записываются оттуда: прямой захват видео (captureStream) на части компьютеров
          // отдаёт чёрные кадры (аппаратное декодирование H.265, HDR). Заодно проверяем, что картинка не пустая.
          var scale = Math.min(1, Math.sqrt(1920 * 1080 / (el.videoWidth * el.videoHeight)));
          canvas = document.createElement('canvas');
          canvas.width = Math.round(el.videoWidth * scale / 2) * 2;
          canvas.height = Math.round(el.videoHeight * scale / 2) * 2;
          var g = canvas.getContext('2d');
          var cs = canvas.captureStream ? canvas.captureStream(0) : null;
          if (!cs || !g) throw new Error(T('Браузер не умеет записывать видео. Откройте панель в Chrome или Edge.'));
          var vtrack = cs.getVideoTracks()[0];
          var probeCanvas = document.createElement('canvas');
          probeCanvas.width = 32; probeCanvas.height = 18;
          var pg = probeCanvas.getContext('2d', { willReadFrequently: true });
          var frames = 0;
          var draw = function () {
            if (!canvas) return;
            g.drawImage(el, 0, 0, canvas.width, canvas.height);
            if (vtrack.requestFrame) vtrack.requestFrame();
            // Яркость кадра (уменьшенная копия): раз в ~15 кадров.
            if (frames++ % 15 === 0) {
              pg.drawImage(canvas, 0, 0, 32, 18);
              var d = pg.getImageData(0, 0, 32, 18).data;
              for (var i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) { sawPicture = true; break; }
              samples++;
            }
          };
          // Ровные 30 кадров/с по таймеру: события отрисовки (requestAnimationFrame) браузер замедляет,
          // если окно частично скрыто, — видео получилось бы рваным.
          drawTimer = setInterval(function () { if (!el.paused && !el.ended) draw(); }, 1000 / 30);
          tracks = [vtrack].concat(tracks);
        }
        var px = isVideo ? canvas.width * canvas.height : 0;
        var opts = { mimeType: type, audioBitsPerSecond: 160000 };
        if (isVideo) opts.videoBitsPerSecond = px >= 1800000 ? 8000000 : px >= 830000 ? 5000000 : 2500000;
        rec = new MediaRecorder(new MediaStream(tracks), opts);
        var chunks = [];
        rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        var stopped = new Promise(function (resolve) { rec.onstop = resolve; });
        el.addEventListener('ended', stopRec, { once: true });
        el.addEventListener('error', function () { cancelled = 'error'; stopRec(); }, { once: true });
        ctx.resume().catch(function () {});
        rec.start(1000);
        var played = el.play();
        tick = setInterval(function () {
          if (!document.body.contains(bar)) { cancelled = true; stopRec(); return; } // окно закрыли
          bar.value = Math.min(100, el.currentTime / dur * 100);
          status.textContent = T('Запись: {0} из {1} с', [Math.floor(el.currentTime), Math.ceil(dur)]);
        }, 250);
        guard = setTimeout(stopRec, (dur * 2 + 20) * 1000); // воспроизведение зависло
        return Promise.resolve(played).then(function () { return stopped; }).then(function () {
          var reached = el.currentTime;
          cleanup();
          if (cancelled === 'error') throw new Error(T('Воспроизведение прервалось с ошибкой — браузер не смог дочитать файл.'));
          if (cancelled) return null;
          if (reached < dur - 1) throw new Error(T('Запись прервалась на {0} с из {1}. Попробуйте ещё раз и не сворачивайте браузер.', [Math.floor(reached), Math.ceil(dur)]));
          if (isVideo && !samples) throw new Error(T('Браузер не отдал ни одного кадра — окно было свёрнуто или вкладка в фоне. Попробуйте ещё раз, не переключаясь.'));
          if (isVideo && !sawPicture) throw new Error(T('Получилась чёрная картинка: браузер не показывает видео из этого файла. {0}', [handbrakeTip()]));
          var blob = new Blob(chunks, { type: type.split(';')[0] });
          bar.value = 100;
          status.textContent = T('Сохранение ({0})…', [fmtSize(blob.size)]);
          var base = m.name.replace(/\.[a-z0-9]{2,5}$/i, '');
          return api('PUT', '/api/media', blob, { 'x-file-name': encodeURIComponent(base + (replace.checked ? '' : ' (WebM)') + '.webm'), 'Content-Type': 'application/octet-stream' })
            .then(function (row) {
              return post('/api/media/' + row.id + '/transcoded', { from: m.id, durationMs: Math.round(dur * 1000), replace: replace.checked, confirm: replace.checked })
                .then(function (r) { return { row: row, r: r }; });
            });
        });
      }).then(function (res) {
        running = false;
        if (!res) return;
        closeModal();
        toast(T('Готово: «{0}» перекодирован в WebM{1}. Проверьте кнопкой «▶ В {2}».', [m.name, (res.r.rewards ? T(', наград переключено: {0}', [res.r.rewards]) : ''), appShort()]), 'ok');
        probed = {};
        load();
      }, function (e) { fail(e.message || String(e)); });
    }
  }

  function renderMedia() {
    var root = clear($('page-media'));
    var fileInput = h('input', { type: 'file', multiple: true, accept: '.mp3,.wav,.ogg,.m4a,.webm,.mp4,.gif,.png,.jpg,.jpeg,.webp', style: 'display:none', onchange: function () { uploadFiles(fileInput.files); fileInput.value = ''; } });
    var files = TABS.media === 'files';
    root.appendChild(pageHead(T('Медиатека'), T('Звуки, видео и картинки для наград. Файлы хранятся на этом компьютере.'), files ? [
      btn('check', T('Проверить все файлы'), { class: 'ghost', onclick: function () {
        probed = {};
        act(post('/api/media/verify')).then(function (r) { toast(T('Проверено: {0}, повреждено: {1}{2}', [r.checked, r.broken, (r.warnings ? T(', с предупреждениями: {0}', [r.warnings]) : '')]), r.broken ? 'bad' : r.warnings ? '' : 'ok'); load(); });
      } }),
      btn('folder', T('Открыть папку'), { class: 'ghost', onclick: function () { act(post('/api/open-folder', { which: 'media' })); } }),
      btn('upload', T('Загрузить файлы'), { class: 'primary', onclick: function () { fileInput.click(); } })] : null));
    root.appendChild(pageTabs([['files', T('Мои файлы'), S.media.length], ['find', T('Найти в интернете')]], TABS.media, function (t) { TABS.media = t; renderMedia(); }));
    if (!files) { renderFindInto(root); return; }
    var dz = h('div', { class: 'dropzone', onclick: function () { fileInput.click(); } },
      h('div', { text: T('Перетащите файлы сюда или нажмите для выбора') }),
      h('div', { class: 'small', text: T('MP3, WAV, OGG, M4A, WebM, MP4 (H.264; другие кодеки — кнопкой «Перекодировать»), GIF, PNG, JPG, WebP — до 200 МБ') }));
    kbdClick(dz);
    dz.addEventListener('dragover', function (e) { e.preventDefault(); dz.classList.add('over'); });
    dz.addEventListener('dragleave', function () { dz.classList.remove('over'); });
    dz.addEventListener('drop', function (e) { e.preventDefault(); dz.classList.remove('over'); uploadFiles(e.dataTransfer.files); });
    root.appendChild(dz);
    root.appendChild(fileInput);

    if (!S.media.length) { root.appendChild(h('div', { class: 'card' }, h('div', { class: 'empty', text: T('Файлов пока нет') }))); return; }
    var catCount = S.media.filter(function (x) { return !!x.in_catalog && x.status !== 'broken'; }).length;
    root.appendChild(h('p', { class: 'small muted', style: 'margin:0 0 10px', text: T('В каталоге мемов для зрителей (!мемы и Живая панель): {0}. Нажмите «В каталог» на нужных карточках ниже.', [catCount]) }));
    var grid = h('div', { class: 'media-grid' });
    S.media.forEach(function (m) {
      var url = '/media/' + m.id;
      var prev;
      if (m.source === 'klipy') {
        prev = h('div', { class: 'online-ph' }, h('div', { text: T('🌐 Онлайн-медиа Klipy') }), h('div', { class: 'small', text: T('файл не хранится на компьютере') }));
        prev.appendChild(h('button', { class: 'small', text: T('Показать'), onclick: function () {
          act(api('GET', '/api/media/' + m.id + '/online')).then(function (r) {
            var box = prev.parentNode; clear(box);
            box.appendChild(r.kind === 'video' ? h('video', { src: r.url, controls: true, autoplay: true }) : h('img', { src: r.url, alt: '' }));
          });
        } }));
      } else {
        prev = m.kind === 'image' ? h('img', { src: url, alt: '' })
          // «#t=0.1» — чтобы на карточке был виден первый кадр (у WebM без этого превью бывает чёрным до запуска).
          : m.kind === 'video' ? h('video', { src: url + '#t=0.1', controls: true, preload: 'metadata' })
          : h('audio', { src: url, controls: true, preload: 'none' });
      }
      var origin = m.source === 'klipy' ? T('Klipy (онлайн)') : m.source === 'freesound' ? 'Freesound' : m.source === 'url' ? T('по ссылке') : '';
      var st = m.status === 'broken' ? h('span', { class: 'badge bad', text: m.fileProblem ? T('повреждён') : T('не воспроизводится') }) : m.status === 'warning' ? h('span', { class: 'badge warn', text: T('внимание') }) : h('span', { class: 'badge ok', text: 'OK' });
      grid.appendChild(h('div', { class: 'media-card' + (m.status === 'broken' ? ' bad' : m.status === 'warning' ? ' warn' : '') },
        h('div', { class: 'media-preview' }, prev),
        h('div', { class: 'media-info' },
          h('div', { class: 'media-name', text: m.name }),
          h('div', { class: 'row small muted' }, st, m.catalogIndex ? h('span', { class: 'badge accent', text: T('#{0} в каталоге', [m.catalogIndex]) }) : null, { audio: T('звук'), video: T('видео'), image: T('изображение') }[m.kind], '·', m.source === 'klipy' ? T('онлайн') : fmtSize(m.size), '·', fmtDur(m.duration_ms)),
          origin ? h('div', { class: 'small muted' }, T('Источник: '), m.source_url ? h('a', { href: m.source_url, target: '_blank', rel: 'noopener noreferrer', text: origin }) : origin) : null,
          m.attribution && m.source === 'freesound' ? h('div', { class: 'small muted', text: m.attribution }) : null,
          m.status_msg ? h('div', { class: 'small ' + (m.status === 'broken' ? 'bad-text' : 'warn-text'), text: m.status_msg }) : null,
          h('div', { class: 'small muted', text: m.usedBy.length ? T('Используется: {0}', [m.usedBy.join(', ')]) : T('Не используется') }),
          h('div', { class: 'media-actions' },
            btn('play', T('В {0}', [appShort()]), { class: 'small primary', onclick: function () { act(post('/api/media/' + m.id + '/test'), T('Отправлено на экран стрима')); } }),
            m.status !== 'broken' ? h('button', {
              class: 'small' + (m.in_catalog ? ' active' : ''),
              text: m.in_catalog ? T('В каталоге ✓') : T('В каталог'),
              title: m.in_catalog ? T('Убрать из каталога мемов (!мемы)') : T('Добавить в каталог мемов для зрителей (!мемы и Живая панель)'),
              onclick: function () { act(post('/api/media/' + m.id + '/catalog', { inCatalog: !m.in_catalog }), m.in_catalog ? T('Убрано из каталога') : T('Добавлено в каталог мемов')).then(load); }
            }) : null,
            // Перекодирование: для видео всегда, для звука — если с ним проблема.
            m.source !== 'klipy' && (m.kind === 'video' || (m.kind === 'audio' && m.status !== 'ok')) && !m.panelCantRead
              ? h('button', { class: 'small' + (m.status !== 'ok' ? ' warn-btn' : ''), text: T('Перекодировать'), title: T('Пересохранить в WebM, который понимают OBS и Streamlabs'), onclick: function () { transcodeMedia(m); } })
              : null,
            h('button', { class: 'small', text: T('Переименовать'), onclick: function () {
              var n = prompt(T('Новое имя файла:'), m.name); if (n) act(post('/api/media/' + m.id + '/rename', { name: n })).then(load);
            } }),
            h('button', { class: 'small ghost sq', title: T('Удалить'), 'aria-label': T('Удалить'), onclick: function () {
              if (m.usedBy.length) {
                if (!confirm(T('Файл «{0}» используется наградами: {1}.\nУдалить его и отвязать от наград? Это нельзя отменить.', [m.name, m.usedBy.join(', ')]))) return;
                act(post('/api/media/' + m.id + '/delete', { confirm: true, force: true }), T('Удалено')).then(load);
              } else {
                if (!confirm(T('Удалить файл «{0}»? Это нельзя отменить.', [m.name]))) return;
                act(post('/api/media/' + m.id + '/delete', { confirm: true }), T('Удалено')).then(load);
              }
            } }, icon('trash'))))));
    });
    root.appendChild(grid);
  }

  // ---------------- Найти медиа ----------------
  // Состояние поиска хранится отдельно, чтобы результаты не пропадали при обновлении данных панели.
  var F = {
    tab: 'klipy', ktype: 'clips', kq: '', kres: null, kpage: 1, knext: false, kloading: false,
    fq: '', fres: null, fpage: 1, fnext: false, ftotal: 0, fcommercial: true, floading: false, url: '', urlLoading: false, lastUrlRow: null,
  };
  var KTYPES = [['clips', '🎬 Клипы со звуком'], ['gifs', 'GIF'], ['stickers', 'Стикеры']];

  function qs(o) {
    return Object.keys(o).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&');
  }

  /** Создание награды в Twitch с этим файлом (с подтверждением) и включение её в боте. */
  function createRewardWith(row) {
    if (S.status.auth.status !== 'ok') { toast(T('Сначала войдите в Twitch («Настройки» → «Войти через Twitch»)'), 'bad'); return; }
    var t = prompt(T('Название новой награды (до 45 символов):'), (row.name || '').replace(/\.[a-z0-9]+$/i, '').slice(0, 45));
    if (!t) return;
    var c = Number(prompt(T('Стоимость в баллах:'), '1000'));
    if (!c) return;
    var cd = Number(prompt(T('Перезарядка в секундах (0 — без перезарядки):'), '60') || 0);
    if (!confirm(T('Создать в Twitch награду «{0}» за {1} баллов? Она сразу станет видна зрителям.', [t, c]))) return;
    act(post('/api/rewards/create', { confirm: true, title: t, cost: c, cooldownSec: cd })).then(function (r) {
      var cfg = row.kind === 'audio' ? { media_id: row.id, play_mode: 'audio', bot_enabled: true } : { video_id: row.id, play_mode: 'video', bot_enabled: true };
      return post('/api/rewards/' + encodeURIComponent(r.id), cfg).then(function () {
        toast(T('Награда «{0}» создана и включена{1}', [r.title, (row.source === 'klipy' ? T('. Совет: в «Наградах» выберите ей «Звук (основной файл)» — он сыграет, если Klipy будет недоступен.') : '')]), 'ok');
        load();
      });
    }).catch(function () { /* ошибка уже показана */ });
  }

  function addedActions(row) {
    return h('div', { class: 'row small' }, h('span', { class: 'badge ok', text: T('в медиатеке') }),
      h('button', { class: 'small', text: T('▶ В {0}', [appShort()]), onclick: function () { act(post('/api/media/' + row.id + '/test'), T('Отправлено на экран стрима')); } }),
      h('button', { class: 'small primary', text: T('＋ Награда'), title: T('Создать награду в Twitch с этим файлом'), onclick: function () { createRewardWith(row); } }));
  }

  function needKey(name, how) {
    return h('div', { class: 'card' }, h('h2', { text: T('Нужен ключ {0}', [name]) }),
      h('p', null, how),
      h('p', null, T('Затем вставьте его в '), goLink(T('«Настройки» → «Ключи сервисов»'), 'settings', 'keys'), T('. Ключ бесплатный; бот хранит его только на этом компьютере.')));
  }

  /** Поиск перерисовывает вкладку «Найти в интернете» Медиатеки. */
  function renderFind() { if (page === 'media' && TABS.media === 'find') renderMedia(); }

  function renderFindInto(root) {
    var tab = function (id, text) { return h('button', { class: F.tab === id ? 'active' : '', text: text, onclick: function () { F.tab = id; renderFind(); } }); };
    root.appendChild(h('div', { class: 'tabs' }, tab('klipy', T('Klipy — мемы и клипы')), tab('freesound', T('Freesound — звуки')), tab('url', T('По ссылке'))));
    if (F.tab === 'klipy') renderKlipy(root);
    else if (F.tab === 'freesound') renderFreesound(root);
    else renderUrlImport(root);
  }

  function renderKlipy(root) {
    if (!S.find || !S.find.klipy) {
      root.appendChild(needKey('Klipy', h('span', null, T('Зарегистрируйтесь на '), h('a', { href: 'https://partner.klipy.com', target: '_blank', rel: 'noopener noreferrer', text: 'partner.klipy.com' }), T(', откройте «API Keys» и создайте ключ.'))));
      return;
    }
    root.appendChild(h('div', { class: 'infobox', style: 'margin-bottom:12px' },
      T('Мемы Klipy не скачиваются на компьютер — так требуют правила Klipy. Они показываются на стриме прямо с сервера Klipy, поэтому нужен интернет. '),
      h('b', { text: T('Если Klipy будет недоступен, сыграет запасной звук награды') }), T(' («Звук (основной файл)» в карточке награды).')));
    var input = h('input', { type: 'search', placeholder: 'Search KLIPY', value: F.kq, oninput: function () { F.kq = input.value; } });
    var search = function (page) {
      F.kloading = true; F.kpage = page; renderFind();
      api('GET', '/api/find/klipy?' + qs({ type: F.ktype, q: F.kq, page: page })).then(function (r) {
        F.kres = page > 1 && F.kres ? F.kres.concat(r.results) : r.results; F.knext = r.hasNext;
      }, function (e) { toast(e.message, 'bad'); }).then(function () { F.kloading = false; renderFind(); });
    };
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') search(1); });
    var types = h('div', { class: 'tabs', style: 'margin:0' }, KTYPES.map(function (t) {
      return h('button', { class: 'small' + (F.ktype === t[0] ? ' active' : ''), text: T(t[1]), onclick: function () { F.ktype = t[0]; F.kres = null; search(1); } });
    }));
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'find-bar' }, input, h('button', { class: 'primary', text: F.kloading ? T('Поиск…') : T('Найти'), disabled: F.kloading, onclick: function () { search(1); } })),
      h('div', { style: 'margin-top:10px' }, types),
      h('div', { class: 'small muted', style: 'margin-top:8px', text: T('Пустой запрос — популярное сейчас. Тестовый ключ Klipy: 100 запросов в час (каждый поиск и каждый показ мема на стриме).') })));
    if (F.kres === null) return;
    if (!F.kres.length) { root.appendChild(h('div', { class: 'card' }, h('div', { class: 'empty', text: T('Ничего не найдено. Попробуйте другое слово (лучше на английском).') }))); return; }
    var grid = h('div', { class: 'find-grid' });
    F.kres.forEach(function (it) {
      var prev = h('div', { class: 'media-preview', title: it.play.kind === 'video' ? T('Нажмите, чтобы посмотреть со звуком') : '' },
        h('img', { src: it.thumb, alt: '', loading: 'lazy' }), it.play.kind === 'video' ? h('span', { class: 'play-hint', text: T('▶ со звуком') }) : null);
      if (it.play.kind === 'video') kbdClick(prev, T('Нажмите, чтобы посмотреть со звуком'));
      if (it.play.kind === 'video') prev.addEventListener('click', function () {
        if (prev.querySelector('video')) return;
        prev.removeAttribute('role'); prev.removeAttribute('tabindex'); prev.removeAttribute('aria-label');
        clear(prev).appendChild(h('video', { src: it.play.url, controls: true, autoplay: true, playsinline: true }));
      });
      var actions = h('div', { class: 'media-actions' });
      var existing = S.media.find(function (m) { return m.source === 'klipy' && m.remote_ref === it.type + '/' + it.slug; });
      if (existing) actions.appendChild(addedActions(existing));
      else actions.appendChild(h('button', { class: 'small primary', text: T('＋ В медиатеку'), onclick: function (ev) {
        var btn = ev.currentTarget; btn.disabled = true;
        act(post('/api/find/klipy/add', { type: it.type, slug: it.slug }), T('Добавлено в медиатеку (онлайн)')).then(function (row) {
          S.media.unshift(Object.assign({ usedBy: [] }, row)); clear(actions).appendChild(addedActions(row));
        }, function () { btn.disabled = false; });
      } }));
      grid.appendChild(h('div', { class: 'media-card' }, prev,
        h('div', { class: 'media-info' }, h('div', { class: 'media-name', text: it.title }),
          h('div', { class: 'small muted' }, it.play.kind === 'video' ? T('видео со звуком') : T('анимация без звука'), it.play.width ? ' · ' + it.play.width + '×' + it.play.height : ''),
          actions)));
    });
    root.appendChild(grid);
    if (F.knext) root.appendChild(h('div', { class: 'row', style: 'margin-top:12px;justify-content:center' }, h('button', { text: F.kloading ? T('Загрузка…') : T('Показать ещё'), disabled: F.kloading, onclick: function () { search(F.kpage + 1); } })));
    root.appendChild(h('div', { class: 'powered', text: 'Powered by KLIPY' }));
  }

  function renderFreesound(root) {
    if (!S.find || !S.find.freesound) {
      root.appendChild(needKey('Freesound', h('span', null, T('Зарегистрируйтесь на '), h('a', { href: 'https://freesound.org', target: '_blank', rel: 'noopener noreferrer', text: 'freesound.org' }), T(', затем откройте '), h('a', { href: 'https://freesound.org/apiv2/apply', target: '_blank', rel: 'noopener noreferrer', text: 'freesound.org/apiv2/apply' }), T(' и создайте ключ. Нужна строка «Client secret / Api key».'))));
      return;
    }
    root.appendChild(h('div', { class: 'infobox', style: 'margin-bottom:12px' },
      T('Звуки Freesound скачиваются в медиатеку (MP3) и играют без интернета. Автор и лицензия сохраняются у файла. '),
      T('Лицензия CC BY требует указывать автора — например, в описании канала или панели под стримом.')));
    var input = h('input', { type: 'search', placeholder: T('Например: applause, fail, laugh, bruh'), value: F.fq, oninput: function () { F.fq = input.value; } });
    var search = function (page) {
      if (!F.fq.trim()) { toast(T('Введите, что искать'), 'bad'); return; }
      F.floading = true; F.fpage = page; renderFind();
      api('GET', '/api/find/freesound?' + qs({ q: F.fq, page: page, commercial: F.fcommercial ? 1 : 0 })).then(function (r) {
        F.fres = page > 1 && F.fres ? F.fres.concat(r.results) : r.results; F.fnext = r.hasNext; F.ftotal = r.total;
      }, function (e) { toast(e.message, 'bad'); }).then(function () { F.floading = false; renderFind(); });
    };
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') search(1); });
    var commercial = h('input', { type: 'checkbox', class: 'toggle sm', checked: F.fcommercial, onchange: function () { F.fcommercial = commercial.checked; } });
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'find-bar' }, input, h('button', { class: 'primary', text: F.floading ? T('Поиск…') : T('Найти'), disabled: F.floading, onclick: function () { search(1); } })),
      h('label', { class: 'check', style: 'margin:10px 0 0' }, commercial, T('Только звуки, которые можно использовать на стриме с монетизацией (CC0 и CC BY)')),
      h('div', { class: 'small muted', text: T('Показываются звуки до 60 секунд. Лучше искать на английском.') })));
    if (F.fres === null) return;
    if (!F.fres.length) { root.appendChild(h('div', { class: 'card' }, h('div', { class: 'empty', text: T('Ничего не найдено.') }))); return; }
    var list = h('div', { class: 'list' });
    F.fres.forEach(function (it) {
      var actions = h('div', { class: 'row' });
      var existing = S.media.find(function (m) { return m.source === 'freesound' && m.source_url === it.pageUrl; });
      if (existing) actions.appendChild(addedActions(existing));
      else actions.appendChild(h('button', { class: 'small primary', text: T('＋ В медиатеку'), onclick: function (ev) {
        var btn = ev.currentTarget; btn.disabled = true; btn.textContent = T('Скачивание…');
        act(post('/api/find/freesound/add', { id: it.id }), T('Звук скачан в медиатеку')).then(function (row) {
          S.media.unshift(Object.assign({ usedBy: [] }, row)); clear(actions).appendChild(addedActions(row));
        }, function () { btn.disabled = false; btn.textContent = T('＋ В медиатеку'); });
      } }));
      list.appendChild(h('div', { class: 'sound-row' },
        h('div', null,
          h('div', { class: 'media-name', text: it.name }),
          h('div', { class: 'small muted' }, T('Автор: '), it.username, ' · ', fmtDur(it.durationSec * 1000), ' · ',
            h('a', { href: it.pageUrl, target: '_blank', rel: 'noopener noreferrer', text: T('страница звука') })),
          h('span', { class: 'badge ' + (it.commercialOk ? 'ok' : 'warn'), text: it.licenseLabel })),
        h('audio', { src: it.previewUrl, controls: true, preload: 'none' }),
        actions));
    });
    root.appendChild(h('div', { class: 'card', style: 'margin-top:12px' }, h('div', { class: 'small muted', style: 'margin-bottom:8px', text: T('Найдено: {0}', [F.ftotal]) }), list,
      F.fnext ? h('div', { class: 'row', style: 'margin-top:12px;justify-content:center' }, h('button', { text: F.floading ? T('Загрузка…') : T('Показать ещё'), disabled: F.floading, onclick: function () { search(F.fpage + 1); } })) : null,
      h('div', { class: 'powered', text: T('Звуки: Freesound.org') })));
  }

  function renderUrlImport(root) {
    var input = h('input', { type: 'url', placeholder: 'https://example.com/sound.mp3', value: F.url, oninput: function () { F.url = input.value; } });
    var go = function () {
      if (!F.url.trim()) { toast(T('Вставьте ссылку на файл'), 'bad'); return; }
      F.urlLoading = true; renderFind();
      act(post('/api/find/url', { url: F.url.trim() }), T('Файл скачан в медиатеку')).then(function (row) {
        F.url = ''; F.lastUrlRow = row; S.media.unshift(Object.assign({ usedBy: [] }, row));
      }, function () { /* ошибка уже показана */ }).then(function () { F.urlLoading = false; renderFind(); });
    };
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
    root.appendChild(h('div', { class: 'card' },
      h('h2', { text: T('Скачать файл по прямой ссылке') }),
      h('div', { class: 'find-bar' }, input, h('button', { class: 'primary', text: F.urlLoading ? T('Скачивание…') : T('Скачать'), disabled: F.urlLoading, onclick: go })),
      h('p', { class: 'small muted' }, T('Нужна прямая ссылка на сам файл: MP3, WAV, OGG, M4A, MP4 (H.264), WebM, GIF, PNG, JPG или WebP, до 200 МБ. '),
        T('Ссылки на страницы YouTube, TikTok и т. п. не подойдут. Используйте только файлы, которые вам разрешено показывать на стриме.')),
      F.lastUrlRow ? h('div', { class: 'row', style: 'margin-top:8px' }, h('span', { text: T('Добавлено: {0}', [F.lastUrlRow.name]) }), addedActions(F.lastUrlRow)) : null));
  }

  // ---------------- Поддержать автора и обновления ----------------
  function extLink(href, text, cls) {
    return h('a', { class: cls || 'btn', href: href, target: '_blank', rel: 'noopener noreferrer', text: text });
  }

  function changesList(entries) {
    return h('div', { class: 'changes' }, entries.map(function (e) {
      return h('div', { class: 'change-ver' },
        h('div', { class: 'change-head' }, h('b', { text: T('Версия {0}', [e.version]) }), e.date ? h('span', { class: 'muted small', text: ' · ' + new Date(e.date).toLocaleDateString(I18N.locale()) }) : null),
        h('ul', null, e.changes.map(function (c) { return h('li', { text: c }); })));
    }));
  }

  // Модальное окно (одно на странице).
  var modalReturnFocus = null;
  function modalFocusables(box) {
    return Array.prototype.filter.call(box.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]'), function (el) {
      return !el.disabled && el.getAttribute('tabindex') !== '-1' && !el.hidden && el.offsetParent !== null;
    });
  }
  function modalKeydown(e) {
    var box = $('modal');
    if (!box) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (updateBusy()) return;
      // Esc = «Отмена»: первая кнопка без primary; если кнопка одна — она же
      var acts = Array.prototype.slice.call(box.querySelectorAll('.modal-actions button'));
      var cancel = acts.filter(function (b) { return !b.classList.contains('primary') && !b.disabled; })[0] || (acts.length === 1 && !acts[0].disabled ? acts[0] : null);
      if (cancel) cancel.click(); else closeModal();
      return;
    }
    if (e.key !== 'Tab') return;
    var list = modalFocusables(box);
    if (!list.length) { e.preventDefault(); return; }
    var first = list[0], last = list[list.length - 1], cur = document.activeElement;
    if (!box.contains(cur)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && cur === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
  }
  // Модальное окно (одно на странице): фокус внутрь, Tab не уходит наружу, Esc закрывает, фокус возвращается.
  function modal(title, body, buttons) {
    var prev = document.activeElement, keep = modalReturnFocus;
    closeModal(true);
    modalReturnFocus = (prev && prev !== document.body && !prev.closest('#modal')) ? prev : keep;
    var titleEl = h('h2', { id: 'modal-title', text: title });
    var dlg = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title', tabindex: '-1' },
      titleEl, body, h('div', { class: 'row modal-actions' }, buttons));
    var box = h('div', { class: 'modal-back', id: 'modal' }, dlg);
    box.addEventListener('click', function (e) { if (e.target === box && !updateBusy()) closeModal(); });
    document.body.appendChild(box);
    document.addEventListener('keydown', modalKeydown, true);
    var target = dlg.querySelector('input:not([type=hidden]), textarea, select') || dlg.querySelector('.modal-actions button.primary') || dlg.querySelector('.modal-actions button') || dlg;
    try { target.focus(); } catch (e) { /* */ }
  }
  function closeModal(replacing) {
    var m = $('modal');
    document.removeEventListener('keydown', modalKeydown, true);
    if (!m) return;
    m.remove();
    if (replacing === true) return;
    var back = modalReturnFocus; modalReturnFocus = null;
    if (back && document.contains(back)) { try { back.focus(); } catch (e) { /* */ } }
  }
  function updateBusy() { var u = S && S.update; return !!u && ['download', 'unpack', 'copy', 'deps', 'launcher', 'restart'].indexOf(u.step) >= 0; }

  var whatsNewShown = false;
  var updateWanted = false; // пользователь нажал «Обновить» — показываем ход установки
  function dismissedVersion() { try { return localStorage.getItem('tab-update-dismissed') || ''; } catch (e) { return ''; } }
  function dismissVersion(v) { try { localStorage.setItem('tab-update-dismissed', v); } catch (e) { /* */ } }

  /** Окно «Что нового» после обновления и полоса «Доступна новая версия». */
  function renderUpdateUi() {
    var u = S && S.update;
    if (!u) return;
    var bar = $('update-bar');
    if (u.available && !updateBusy()) {
      bar.hidden = false;
      clear(bar).appendChild(h('div', { class: 'row' },
        h('span', { class: 'grow' }, T('🎉 Доступна новая версия бота '), h('b', { text: u.latest }), T(' (у вас {0})', [u.current])),
        h('button', { class: 'small primary', text: T('Что нового и обновить'), onclick: showUpdateModal })));
      if (!$('modal') && !whatsNewShown && dismissedVersion() !== u.latest) { dismissVersion(u.latest); showUpdateModal(); }
    } else bar.hidden = true;

    if (updateWanted || updateBusy()) { showProgressModal(); return; }
    if (u.whatsNew && u.whatsNew.length && !whatsNewShown && !$('modal')) {
      whatsNewShown = true;
      modal(T('Бот обновлён до версии {0}', [u.current]), h('div', null, h('p', { class: 'muted', text: T('Что нового:') }), changesList(u.whatsNew)),
        [h('button', { class: 'primary', text: T('Понятно'), onclick: function () { closeModal(); post('/api/update/seen').then(load, function () {}); } })]);
    }
  }

  function showUpdateModal() {
    var u = S.update;
    var body = h('div', null,
      h('p', null, T('Установлена версия '), h('b', { text: u.current }), T(', доступна '), h('b', { text: u.latest }), '.'),
      changesList(u.notes || []),
      u.canInstall ? h('p', { class: 'small muted', text: T('Бот скачает новую версию с GitHub, установит её и перезапустится (около минуты). Настройки, награды, медиафайлы и вход в Twitch сохранятся. Во время эфира лучше обновлять в перерыве: на время перезапуска оповещения не играют.') })
        : h('div', { class: 'warnbox', text: u.reason || T('Обновление сейчас недоступно.') }));
    var btns = [];
    if (u.canInstall) btns.push(h('button', { class: 'primary', text: T('Обновить сейчас'), onclick: function () {
      updateWanted = true;
      act(post('/api/update/install', { confirm: true })).then(function () { showProgressModal(); }, function () { updateWanted = false; });
    } }));
    btns.push(h('button', { text: T('Позже'), onclick: closeModal }));
    modal(T('Доступно обновление'), body, btns);
  }

  function showProgressModal() {
    var u = S.update;
    if (u.step === 'error') {
      updateWanted = false;
      modal(T('Обновление не установлено'), h('div', null, h('div', { class: 'warnbox', text: u.error || T('Неизвестная ошибка') }),
        h('p', { class: 'small muted', text: T('Бот продолжает работать на прежней версии. Подробности — в «Журнале».') })),
        [h('button', { text: T('Закрыть'), onclick: closeModal })]);
      return;
    }
    var text = u.stepText || T('Подготовка…');
    if (u.step === 'restart') text = T('Обновление установлено. Бот перезапускается — панель обновится сама через несколько секунд…');
    modal(T('Обновление до версии {0}', [(u.latest || '')]), h('div', null, h('div', { class: 'progress-line' }, h('span', { class: 'spinner' }), h('span', { text: text }))), []);
  }

  function renderSupport() {
    var root = clear($('page-support'));
    var L = S.links || {};
    root.appendChild(pageHead(T('Поддержать автора'), T('Бот бесплатный и работает без подписок. Если он вам пригодился — поддержите разработку: это помогает добавлять новые функции и быстрее исправлять ошибки.')));
    root.appendChild(h('div', { class: 'grid cols-2' },
      h('div', { class: 'card support-card' },
        h('div', { class: 'big-ic heart' }, icon('heart')),
        h('h2', { style: 'margin:0', text: T('Поддержать на Boosty') }),
        h('p', { class: 'muted', text: T('Разовый донат или подписка — как удобно.') }),
        h('div', null, extLink(L.boosty, T('Задонатить на Boosty'), 'btn primary'))),
      h('div', { class: 'card support-card' },
        h('div', { class: 'big-ic' }, icon('lightbulb')),
        h('h2', { style: 'margin:0', text: T('Новые предложения') }),
        h('p', { class: 'muted', text: T('Не хватает какой-то функции или нашли ошибку? Напишите — лучшие идеи попадут в следующие версии.') }),
        h('div', { class: 'row' },
          extLink(L.ideas, T('Предложить на GitHub')),
          extLink(L.boostyProfile, T('Написать на Boosty'))),
        h('p', { class: 'hint', style: 'margin:0', text: T('GitHub: нужен бесплатный аккаунт, предложение увидят и другие пользователи. Boosty: личное сообщение автору.') }))));
    root.appendChild(h('p', { class: 'hint', style: 'margin-top:14px' }, T('Обновления бота — в '), goLink(T('«Настройки» → «Система»'), 'settings', 'system'), '.'));
  }

  /** Обновления и история изменений (2.0.0: из «Поддержать автора» переехали в «Настройки» → «Система»). */
  function updatesCard() {
    var L = S.links || {};
    var u = S.update || {};
    var status = u.checking ? T('Проверка…')
      : u.available ? T('Доступна версия {0}', [u.latest])
      : u.error ? T('Не удалось проверить: {0}', [u.error])
      : u.lastCheckAt ? T('У вас последняя версия') : T('Ещё не проверялось');
    return h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: T('Обновления') }),
        h('div', { class: 'row' },
          u.available ? btn('download', T('Обновить до {0}', [u.latest]), { class: 'primary small', onclick: showUpdateModal }) : null,
          btn('refresh', u.checking ? T('Проверка…') : T('Проверить обновления'), { class: 'small', disabled: u.checking, onclick: function () {
            act(post('/api/update/check')).then(function (r) { S.update = r; renderSettings(); renderUpdateUi(); toast(r.available ? T('Доступна версия {0}', [r.latest]) : r.error ? r.error : T('У вас последняя версия'), r.error ? 'bad' : 'ok'); });
          } }))),
      h('p', null, T('Установлена версия '), h('b', { text: u.current || S.status.version }), ' · ', h('span', { class: 'muted', text: status + (u.lastCheckAt ? ' (' + fmtTime(u.lastCheckAt) + ')' : '') })),
      settingField(T('Проверять обновления автоматически (раз в 6 часов)'), 'autoUpdateCheck', { type: 'check' }),
      u.reason ? h('p', { class: 'small muted', text: u.reason }) : null,
      h('p', { class: 'small muted', style: 'margin-top:12px' }, T('Исходный код: '), extLink(L.repo, 'GitHub', 'plain')));
  }

  /** История изменений: сначала только последняя версия, остальное — по кнопке (без перезагрузки). */
  var changelogAll = false;
  function changelogCard() {
    var list = S.changelog || [];
    return h('div', { class: 'card' }, h('h2', { text: T('История изменений') }),
      changesList(changelogAll ? list : list.slice(0, 1)),
      list.length > 1 ? h('button', { class: 'small', text: changelogAll ? T('Свернуть историю') : T('Показать всю историю'),
        onclick: function () { changelogAll = !changelogAll; renderSettings(); } }) : null);
  }

  // ---------------- Настройки ----------------
  function settingField(label, key, opts) {
    opts = opts || {};
    var s = S.settings;
    var inp;
    if (opts.type === 'select') {
      inp = h('select', null, opts.options.map(function (o) { return h('option', { value: o[0], text: o[1], selected: String(s[key]) === String(o[0]) }); }));
    } else if (opts.type === 'check') {
      return opt(label, opts.hint, toggle(!!s[key], function (v) { saveSetting(key, v); }, label));
    } else {
      var val = opts.scale ? s[key] / opts.scale : s[key];
      inp = h('input', { type: opts.type || 'text', value: val, min: opts.min, max: opts.max, step: opts.step });
    }
    inp.setAttribute('aria-label', label);
    inp.addEventListener('change', function () {
      var v = inp.value;
      if (opts.type === 'number') v = Number(v) * (opts.scale || 1);
      saveSetting(key, v);
    });
    return h('div', { class: 'field' }, h('label', { text: label }), inp, opts.hint ? h('span', { class: 'hint', text: opts.hint }) : null);
  }

  function saveSetting(key, value) {
    var p = {}; p[key] = value;
    return act(post('/api/settings', p)).then(function (r) {
      S.settings = r.settings;
      if (r.find) S.find = r.find;
      toast(r.note || T('Сохранено'), 'ok');
      renderSide();
    }, function () { load(); });
  }

  function renderAuthBox() {
    var box = $('auth-box');
    if (!box) return;
    clear(box);
    var a = S.status.auth;
    if (a.status === 'ok') {
      box.appendChild(h('p', null, h('span', { class: 'badge ok', text: T('Подключено') }), T(' Аккаунт: '), h('b', { text: a.login })));
      box.appendChild(h('p', { class: 'small muted', text: T('Права: {0}. Токен обновляется автоматически.', [a.scopes.join(', ')]) }));
      box.appendChild(h('div', { class: 'row' },
        h('button', { text: T('Войти заново'), onclick: function () { act(post('/api/auth/login')); } }),
        h('button', { class: 'danger', text: T('Выйти'), onclick: function () { if (confirm(T('Выйти из Twitch? Бот перестанет получать события наград.'))) act(post('/api/auth/logout'), T('Вы вышли из Twitch')); } })));
    } else if (a.status === 'pending') {
      box.appendChild(h('p', { text: T('1. Откройте страницу Twitch (кнопка ниже). 2. Проверьте, что код совпадает. 3. Нажмите «Разрешить».') }));
      box.appendChild(h('div', { class: 'code-box', text: a.userCode }));
      box.appendChild(h('div', { class: 'row' },
        h('a', { class: 'btn primary', href: a.verificationUri, target: '_blank', rel: 'noopener noreferrer', text: T('Открыть twitch.tv/activate') }),
        h('button', { text: T('Отмена'), onclick: function () { act(post('/api/auth/cancel')).then(load); } })));
      box.appendChild(h('p', { class: 'small muted', style: 'margin-top:8px', text: T('Ожидание подтверждения… Код действует до {0}. Пароль Twitch бот не видит и не запрашивает.', [fmtTime(a.expiresAt)]) }));
    } else {
      box.appendChild(h('p', null, h('span', { class: 'badge bad', text: T('Не подключено') }), ' ', a.message));
      box.appendChild(h('button', { class: 'primary', text: T('Войти через Twitch'), disabled: !S.settings.clientId, onclick: function () { act(post('/api/auth/login')).then(load); } }));
    }
  }

  // Client ID скрыт, чтобы случайно не показать его на стриме; «Показать» открывает его на 30 секунд.
  var clientIdShown = false;
  var clientIdTimer = 0;
  function rerenderClientId() {
    var box = $('clientid-box');
    if (box) { clear(box); box.appendChild(clientIdField()); }
  }
  function clientIdField() {
    var id = S.settings.clientId || '';
    var label = h('label', { text: T('Client ID приложения Twitch') });
    var hint = h('span', { class: 'hint', text: T('Создайте приложение на dev.twitch.tv/console (тип клиента — «Общедоступный / Public»). Подробно — в разделе «Помощь».{0}', [(id ? T(' Client ID скрыт, чтобы случайно не показать его на стриме.') : '')]) });
    if (id && !clientIdShown) {
      return h('div', { class: 'field' }, label,
        h('div', { class: 'copy-field' },
          h('input', { type: 'text', value: '•'.repeat(Math.min(id.length, 30)), readonly: true, 'aria-label': T('Client ID скрыт') }),
          h('button', { text: T('Показать'), onclick: function () {
            clientIdShown = true;
            rerenderClientId();
            clearTimeout(clientIdTimer);
            clientIdTimer = setTimeout(function hideLater() {
              var inp = $('clientid-input');
              if (inp && document.activeElement === inp) { clientIdTimer = setTimeout(hideLater, 5000); return; }
              clientIdShown = false;
              rerenderClientId();
            }, 30000);
          } })),
        hint);
    }
    var inp = h('input', { id: 'clientid-input', type: 'text', value: id, autocomplete: 'off', spellcheck: 'false', placeholder: T('вставьте Client ID') });
    inp.addEventListener('change', function () {
      saveSetting('clientId', inp.value.trim()).then(function () {
        clientIdShown = false;
        clearTimeout(clientIdTimer);
        rerenderClientId();
        renderAuthBox();
      });
    });
    return h('div', { class: 'field' }, label,
      h('div', { class: 'copy-field' }, inp, id ? h('button', { text: T('Скрыть'), onclick: function () {
        clientIdShown = false;
        clearTimeout(clientIdTimer);
        rerenderClientId();
      } }) : null),
      hint);
  }

  /** Объединённый раздел «Оповещения» (2.46.0): Награды, События Twitch, Озвучка и визуальный пикер экрана 3×3. */
  function renderAlertsScreenTab(root) {
    var POS_MAP = {
      'top-left': [T('Сверху слева'), 4, 6], 'top': [T('Сверху'), 38, 6], 'top-right': [T('Сверху справа'), 72, 6],
      'left': [T('Слева'), 4, 38], 'center': [T('По центру'), 38, 38], 'right': [T('Справа'), 72, 38],
      'bottom-left': [T('Снизу слева'), 4, 70], 'bottom': [T('Снизу'), 38, 70], 'bottom-right': [T('Снизу справа'), 72, 70],
    };
    var posKey = S.settings.overlayPosition || 'center';
    var wPct = Number(S.settings.overlayMaxWidthPct) || 60;
    var hPct = Number(S.settings.overlayMaxHeightPct) || 60;
    var vol = Number(S.settings.masterVolume); if (!isFinite(vol)) vol = 100;
    var p = POS_MAP[posKey] || POS_MAP.center;
    var ghost = h('div', { class: 'alert-ghost' }, h('span', { text: T('Алерт') }), h('span', { class: 'small', text: p[0] }));
    var updateGhost = function () {
      var curP = POS_MAP[S.settings.overlayPosition || 'center'] || POS_MAP.center;
      var gw = Math.max(14, Math.min(44, Math.round(Number(S.settings.overlayMaxWidthPct || 60) * 0.42)));
      var gh = Math.max(16, Math.min(44, Math.round(Number(S.settings.overlayMaxHeightPct || 60) * 0.42)));
      ghost.style.left = curP[1] + '%';
      ghost.style.top = curP[2] + '%';
      ghost.style.width = gw + '%';
      ghost.style.height = gh + '%';
      ghost.lastChild.textContent = curP[0];
    };
    var screen = h('div', { class: 'screen-169' },
      h('div', { class: 'zone-cam', text: T('Вебка') }),
      h('div', { class: 'zone-chat', text: T('Чат') }));
    Object.keys(POS_MAP).forEach(function (k) {
      screen.appendChild(h('button', {
        class: 'pos-cell' + (posKey === k ? ' active' : ''), title: POS_MAP[k][0], 'aria-label': POS_MAP[k][0],
        onclick: function () { saveSetting('overlayPosition', k).then(function () { renderAlertsScreenTab(clear(root)); }); },
      }));
    });
    screen.appendChild(ghost);
    requestAnimationFrame(updateGhost);

    var vlOut = h('b', { class: 'mono', text: Math.round(vol) + '%' });
    var wOut = h('b', { class: 'mono', text: Math.round(wPct) + '%' });
    var hOut = h('b', { class: 'mono', text: Math.round(hPct) + '%' });
    var vlIn = h('input', { type: 'range', min: '0', max: '100', value: String(Math.round(vol)), 'aria-label': T('Общая громкость, %'), oninput: function () { vlOut.textContent = vlIn.value + '%'; }, onchange: function () { saveSetting('masterVolume', Number(vlIn.value)); } });
    var wIn = h('input', { type: 'range', min: '5', max: '100', value: String(Math.round(wPct)), 'aria-label': T('Макс. ширина, % экрана'), oninput: function () { wOut.textContent = wIn.value + '%'; S.settings.overlayMaxWidthPct = Number(wIn.value); updateGhost(); }, onchange: function () { saveSetting('overlayMaxWidthPct', Number(wIn.value)); } });
    var hIn = h('input', { type: 'range', min: '5', max: '100', value: String(Math.round(hPct)), 'aria-label': T('Макс. высота, % экрана'), oninput: function () { hOut.textContent = hIn.value + '%'; S.settings.overlayMaxHeightPct = Number(hIn.value); updateGhost(); }, onchange: function () { saveSetting('overlayMaxHeightPct', Number(hIn.value)); } });

    root.appendChild(h('div', { class: 'card hero' },
      h('div', { class: 'pos-layout' },
        h('div', null,
          h('h2', { text: T('Положение оповещений на экране 16:9') }),
          screen,
          h('p', { class: 'hint', style: 'margin-top:8px', text: T('Нажмите на нужную зону, чтобы перенести оповещение. Пунктиром отмечены места вебки и чата.') })),
        h('div', null,
          h('h2', { text: T('Размер и громкость') }),
          h('div', { class: 'opt' }, h('div', { class: 'opt-t', text: T('Общая громкость, %') }), vlOut), vlIn,
          h('div', { class: 'opt' }, h('div', { class: 'opt-t', text: T('Макс. ширина, % экрана') }), wOut), wIn,
          h('div', { class: 'opt' }, h('div', { class: 'opt-t', text: T('Макс. высота, % экрана') }), hOut), hIn,
          h('div', { class: 'row', style: 'margin-top:16px' },
            btn('play', T('Проверить оповещение'), { class: 'primary', onclick: function () { act(post('/api/test'), T('Проверка добавлена в очередь')); } }),
            h('button', { class: 'ghost', text: T('Все настройки оповещений →'), onclick: function () { goTo('settings', 'alerts'); } }))))));
  }

  function renderAlerts() {
    var root = clear($('page-alerts'));
    var tabs = [['rewards', T('Награды'), S.rewards.length]];
    if (moduleOn('streamAlerts')) tabs.push(['events', T('События Twitch')]);
    if (moduleOn('tts')) tabs.push(['voice', T('Озвучка')]);
    tabs.push(['screen', T('Экран и громкость')]);
    if (!tabs.some(function (t) { return t[0] === TABS.alerts; })) TABS.alerts = 'rewards';
    root.appendChild(pageHead(T('Оповещения'), T('Награды, события Twitch, озвучка и расположение на экране в одном месте.')));
    root.appendChild(pageTabs(tabs, TABS.alerts, function (t) { TABS.alerts = t; renderAlerts(); }));
    var sub = h('div', { id: 'alerts-sub' });
    root.appendChild(sub);
    if (TABS.alerts === 'rewards') renderRewards();
    else if (TABS.alerts === 'events') renderStreamAlerts();
    else if (TABS.alerts === 'voice') renderVoice();
    else renderAlertsScreenTab(sub);
  }

  function renderSettings() {
    var root = clear($('page-settings'));
    clientIdShown = false;
    clearTimeout(clientIdTimer);
    var stabs = [['main', T('Основное')], ['twitch', 'Twitch'], ['alerts', T('Оповещения')], ['keys', T('Ключи сервисов')], ['telegram', 'Telegram']];
    stabs.push(['system', T('Система')]);
    if (!stabs.some(function (x) { return x[0] === TABS.settings; })) TABS.settings = 'main';
    var tab = TABS.settings;
    root.appendChild(pageHead(T('Настройки')));
    root.appendChild(pageTabs(stabs, tab, function (t) { TABS.settings = t; renderSettings(); }));

    if (tab === 'main') {
      var langSel = h('select', { 'aria-label': 'Language / Язык' }, I18N.languages.map(function (l) { return h('option', { value: l.id, text: l.name, selected: I18N.lang() === l.id }); }));
      langSel.addEventListener('change', function () { setLanguage(langSel.value); });
      var cur = S.settings.panelTheme || 'amethyst';
      var curMot = S.settings.panelMotion || 'live';
      var curW = S.settings.panelWidth || 'wide';
      var isCollapsed = $('app-layout') ? $('app-layout').classList.contains('collapsed') : false;
      var palDefs = [
        ['neon', T('Неон OLED'), 'ne', T('Спокойный неоновый OLED-режим')],
        ['amethyst', T('Аметист'), 'am', T('Классика бота')],
        ['midnight', T('Полночь'), 'mn', T('Прохладный синий')],
        ['graphite', T('Графит'), 'gp', T('Строгий серый')],
      ];
      var palettes = h('div', { class: 'palette-cards', role: 'group' }, palDefs.map(function (p) {
        return h('button', { class: 'pal-card' + (cur === p[0] ? ' active' : ''), 'aria-pressed': cur === p[0] ? 'true' : 'false', onclick: function () {
          saveSetting('panelTheme', p[0]).then(function () { applyPalette(); renderSettings(); });
        } },
          h('div', { class: 'pal-swatch' }, h('i', { class: 'sw-' + p[2] + '-1' }), h('i', { class: 'sw-' + p[2] + '-2' }), h('i', { class: 'sw-' + p[2] + '-3' }), h('i', { class: 'sw-' + p[2] + '-4' })),
          h('b', { text: p[1] }),
          h('span', { class: 'hint', text: p[3] }));
      }));
      var motionPick = h('div', { class: 'tabs', role: 'group', style: 'margin:0' }, [['vivid', T('Живые')], ['calm', T('Спокойные')], ['off', T('Минимум')]].map(function (m) {
        return h('button', { class: curMot === m[0] ? 'active' : '', 'aria-pressed': curMot === m[0] ? 'true' : 'false', text: m[1], onclick: function () {
          saveSetting('panelMotion', m[0]).then(function () { applyAppearance(); renderSettings(); });
        } });
      }));
      var widthPick = h('div', { class: 'tabs', role: 'group', style: 'margin:0' }, [['wide', T('На весь экран')], ['compact', T('Компактный')]].map(function (w) {
        return h('button', { class: curW === w[0] ? 'active' : '', 'aria-pressed': curW === w[0] ? 'true' : 'false', text: w[1], onclick: function () {
          saveSetting('panelWidth', w[0]).then(function () { applyAppearance(); renderSettings(); moveTabInk(); });
        } });
      }));
      root.appendChild(h('div', { class: 'grid cols-2' },
        h('div', { class: 'card' }, h('h2', { text: T('Внешний вид и язык') }),
          h('div', { class: 'field' }, h('label', { text: 'Язык / Language' }), langSel,
            h('span', { class: 'hint', text: T('Язык панели, сообщений бота, служебного текста экрана стрима и меню в трее. Применяется сразу, без перезапуска.') })),
          h('div', { class: 'field', style: 'margin-bottom:14px' }, h('label', { text: T('Цвета панели') }), palettes,
            h('span', { class: 'hint', text: T('Палитра панели и дока в OBS. Цвета состояний (зелёный, жёлтый, красный) одинаковые во всех вариантах.') })),
          opt(T('Анимации интерфейса'), T('Только лёгкие CSS-переходы — без нагрузки на игры.'), motionPick),
          opt(T('Ширина области'), T('На широком 16:9 / 4K мониторе убирает пустоту справа.'), widthPick),
          opt(T('Свернуть меню в иконки'), T('Удобно на узком вертикальном мониторе.'), toggle(isCollapsed, function (v) { applySidebarCollapsed(v); }, T('Свернуть меню в иконки'))),
          h('p', { class: 'small', style: 'margin:14px 0 0' }, setupAgainLink())),
        h('div', { class: 'card' }, h('h2', { text: T('Работа бота') }),
          settingField(T('Режим работы'), 'mode', { type: 'select', options: [['active', T('Активный — воспроизводить оповещения')], ['observe', T('Наблюдение — только записывать (для параллельной работы с Sound Alerts)')]] }),
          settingField(T('Только звук для всех наград (видео выключено)'), 'audioOnly', { type: 'check', hint: T('Быстрый общий выключатель видео, например для игровых сцен. Настройки наград при этом не меняются.') }),
          h('div', { style: 'margin-top:12px' }, settingField(T('Хранить историю, дней'), 'historyRetentionDays', { type: 'number', min: 1 })))));
    } else if (tab === 'twitch') {
      root.appendChild(h('div', { class: 'grid cols-2' },
        h('div', { class: 'card' }, h('h2', { text: T('Вход в Twitch') }), h('div', { id: 'auth-box' })),
        h('div', { class: 'card' }, h('h2', { text: T('Приложение Twitch') }),
          h('div', { id: 'clientid-box' }, clientIdField()),
          settingField(T('Разрешить боту управлять наградами'), 'allowManageRewards', { type: 'check', hint: T('Нужно для создания копий наград и возврата баллов при сбое. Без этого бот только читает события.') }))));
      renderAuthBox();
    } else if (tab === 'alerts') {
      root.appendChild(h('div', { class: 'grid cols-2' },
        h('div', { class: 'stack' },
          h('div', { class: 'card' }, h('h2', { text: T('Вид оповещений') }),
            h('div', { class: 'form-grid' },
              settingField(T('Общая громкость, %'), 'masterVolume', { type: 'number', min: 0, max: 100 }),
              settingField(T('Положение'), 'overlayPosition', { type: 'select', options: [['center', T('По центру')], ['top', T('Сверху')], ['bottom', T('Снизу')], ['left', T('Слева')], ['right', T('Справа')], ['top-left', T('Сверху слева')], ['top-right', T('Сверху справа')], ['bottom-left', T('Снизу слева')], ['bottom-right', T('Снизу справа')]] }),
              settingField(T('Макс. ширина, % экрана'), 'overlayMaxWidthPct', { type: 'number', min: 5, max: 100 }),
              settingField(T('Макс. высота, % экрана'), 'overlayMaxHeightPct', { type: 'number', min: 5, max: 100 })),
            settingField(T('Показывать подпись'), 'showCaption', { type: 'check' }),
            h('div', { style: 'margin-top:10px' }, settingField(T('Шаблон подписи'), 'captionTemplate', { hint: T('{user} — зритель, {reward} — награда, {input} — текст зрителя, {cost} — стоимость') })),
            h('p', { class: 'hint', style: 'margin:0' }, T('Источник оповещений в программе для стрима — на странице '), goLink('OBS / Streamlabs', 'obs'), '.')),
          h('div', { class: 'card' }, h('h2', { text: T('Поведение') }),
            settingField(T('Восстанавливать пропущенные события после обрыва связи'), 'recoverMissed', { type: 'check', hint: T('Работает только для наград, созданных этим ботом (ограничение Twitch).') }),
            settingField(T('Отмечать выполненными и возвращать баллы при сбое'), 'manageRedemptionStatus', { type: 'check', hint: T('Только для наград, созданных ботом и не пропускающих очередь запросов.') }),
            settingField(T('Награды бота — только во время эфира'), 'rewardsOnlyLive', { type: 'check', hint: T('Когда стрим заканчивается, бот ставит свои награды на паузу в Twitch, а при начале эфира снимает. Зрители не тратят баллы, пока вас нет. Награды, которые вы поставили на паузу сами, бот не трогает.') }),
            settingField(T('Шаутаут рейдеру автоматически'), 'autoShoutout', { type: 'check', hint: T('Через 5 секунд после рейда в чате появится карточка канала рейдера. Кнопка «📣 Шаутаут» у рейда в ленте дока работает и без этой галочки.') }))),
        h('div', { class: 'card' }, h('h2', { text: T('Очередь и защита от спама') }),
          h('div', { class: 'form-grid' },
            settingField(T('Задержка перед показом, с'), 'delayBeforeMs', { type: 'number', scale: 1000, min: 0, step: 0.1 }),
            settingField(T('Пауза между оповещениями, с'), 'gapBetweenMs', { type: 'number', scale: 1000, min: 0, step: 0.1 }),
            settingField(T('Максимальная длина очереди'), 'maxQueueLength', { type: 'number', min: 1, max: 500 }),
            settingField(T('Не проигрывать старше, с'), 'maxItemAgeSec', { type: 'number', min: 10, hint: T('Слишком старые оповещения отбрасываются') }),
            settingField(T('Антиспам: один зритель не чаще, с'), 'userCooldownSec', { type: 'number', min: 0, hint: T('0 — без ограничения') }),
            settingField(T('Длительность картинки/GIF, с'), 'defaultImageDurationMs', { type: 'number', scale: 1000, min: 0.5, step: 0.5 }),
            settingField(T('Максимальная длительность, с'), 'maxDurationMs', { type: 'number', scale: 1000, min: 1, max: 3600, hint: T('Видео и звук длиннее обрываются на этом месте (до 3600 с = 1 час)') })))));
    } else if (tab === 'keys') {
      var keyField = function (label, key, hint) {
        var inp = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: S.settings[key] ? T('сохранён ({0}) — вставьте новый, чтобы заменить', [S.settings[key]]) : T('вставьте ключ') });
        inp.addEventListener('change', function () { if (inp.value.trim()) saveSetting(key, inp.value.trim()).then(load); });
        return h('div', { class: 'field' }, h('label', { text: label }),
          h('div', { class: 'copy-field' }, inp, S.settings[key] ? h('button', { class: 'danger', text: T('Удалить'), onclick: function () {
            if (confirm(T('Удалить ключ «{0}»? Поиск в этом сервисе перестанет работать.', [label]))) saveSetting(key, '').then(load);
          } }) : null),
          h('span', { class: 'hint' }, hint));
      };
      root.appendChild(h('div', { class: 'grid cols-2' },
        h('div', { class: 'card' }, h('h2', { text: T('Поиск медиа') }),
          keyField(T('Ключ Klipy (мемы, клипы, GIF)'), 'klipyApiKey', h('span', null, T('Бесплатно: '), h('a', { href: 'https://partner.klipy.com', target: '_blank', rel: 'noopener noreferrer', text: 'partner.klipy.com' }), ' → API Keys.')),
          keyField(T('Ключ Freesound (звуки)'), 'freesoundApiKey', h('span', null, T('Бесплатно: '), h('a', { href: 'https://freesound.org/apiv2/apply', target: '_blank', rel: 'noopener noreferrer', text: 'freesound.org/apiv2/apply' }), T(' → строка «Client secret / Api key».'))),
          settingField(T('Фильтр контента Klipy'), 'klipyContentFilter', { type: 'select', options: [['high', T('Строгий')], ['medium', T('Средний (рекомендуется для Twitch)')], ['low', T('Мягкий')], ['off', T('Выключен')]] }),
          h('p', { class: 'small muted', text: T('Ключи хранятся только на этом компьютере, в журнал не записываются и в панели показываются не полностью.') })),
        h('div', { class: 'stack' },
          h('div', { class: 'card' }, h('h2', { text: T('Как это работает') }),
            h('ul', { class: 'small muted' },
              h('li', { text: T('Klipy: мемы не скачиваются (правила Klipy) — во время стрима OBS или Streamlabs загружает их с сервера Klipy. Назначьте награде запасной звук на случай сбоя.') }),
              h('li', { text: T('Freesound: звуки скачиваются в медиатеку и работают без интернета. Автор и лицензия сохраняются.') }),
              h('li', { text: T('По ссылке: прямой адрес файла скачивается в медиатеку. Ссылки на этот компьютер и локальную сеть запрещены.') })),
            h('p', { class: 'small muted', style: 'margin:12px 0 0' }, T('Пароль OBS WebSocket — на странице '), goLink('OBS / Streamlabs', 'obs'), T(', токен Telegram — в '), goLink(T('«Настройки» → «Telegram»'), 'settings', 'telegram'), '.')))));
    } else if (tab === 'telegram') {
      root.appendChild(h('div', { class: 'grid cols-2' }, telegramCard()));
    } else {
      var autostart = toggle(!!S.autostart, function (v, el) {
        act(post('/api/autostart', { enabled: v }), v ? T('Автозапуск включён') : T('Автозапуск выключен')).then(null, function () { el.checked = !v; });
      }, T('Запускать бота вместе с Windows'));
      root.appendChild(h('div', { class: 'grid cols-2' },
        h('div', { class: 'stack' }, updatesCard(), backupCard()),
        h('div', { class: 'stack' },
          h('div', { class: 'card' }, h('h2', { text: T('Система') }),
            opt(T('Запускать бота вместе с Windows'), null, autostart),
            h('div', { style: 'margin-top:12px' }, settingField(T('Локальный порт'), 'port', { type: 'number', min: 1024, max: 65535, hint: T('Изменение вступит в силу после перезапуска. Сервер доступен только с этого компьютера (127.0.0.1).') })),
            h('div', { class: 'row' },
              btn('folder', T('Папка логов'), { onclick: function () { act(post('/api/open-folder', { which: 'logs' })); } }),
              btn('folder', T('Папка данных'), { onclick: function () { act(post('/api/open-folder', { which: 'data' })); } })),
            h('p', { class: 'small muted', style: 'margin:12px 0 0', text: T('Версия {0} · работает {1} мин', [S.status.version, Math.round(S.status.uptimeSec / 60)]) }),
            h('div', { class: 'sys-danger' },
              h('span', { class: 'small muted', text: T('Оповещения перестанут работать до следующего запуска.') }),
              btn('power', T('Остановить бота'), { class: 'danger', onclick: function () { if (confirm(T('Остановить бота? Оповещения перестанут работать до следующего запуска.'))) act(post('/api/shutdown'), T('Бот останавливается')); } }))),
          changelogCard())));
    }
  }

  // ---------------- События Twitch (2.42.0) ----------------
  var streamAlertsLoading = false;
  var streamAlertsSaveTimer = null;

  function loadStreamAlerts() {
    if (streamAlertsLoading) return;
    streamAlertsLoading = true;
    api('GET', '/api/stream-alerts').then(function (d) {
      streamAlertsLoading = false;
      S.streamAlerts = d;
      if (page === 'events') renderStreamAlerts();
    }, function (e) { streamAlertsLoading = false; toast(e.message, 'bad'); });
  }

  function saveStreamAlerts(nextCfg, opts) {
    opts = opts || {};
    var send = function () {
      api('PUT', '/api/stream-alerts', nextCfg).then(function (d) {
        S.streamAlerts = d;
        if (!opts.silent) toast(T('Сохранено'), 'ok');
        if (opts.rerender && page === 'events') renderStreamAlerts();
      }, function (e) { toast(e.message, 'bad'); });
    };
    if (opts.debounce) {
      clearTimeout(streamAlertsSaveTimer);
      streamAlertsSaveTimer = setTimeout(send, 450);
    } else {
      clearTimeout(streamAlertsSaveTimer);
      send();
    }
  }

  function renderStreamAlerts() {
    var root = clear(page === 'alerts' && TABS.alerts === 'events' && $('alerts-sub') ? $('alerts-sub') : $('page-events'));
    if (!S.streamAlerts) {
      root.appendChild(pageHead(T('События Twitch'), T('Оповещения на экране OBS и поздравления в чате вместо встроенных алертов Twitch.')));
      root.appendChild(h('div', { class: 'card' }, h('p', { class: 'muted', text: T('Загрузка…') })));
      loadStreamAlerts();
      return;
    }

    var data = S.streamAlerts;
    var cfg = data.config;
    var subs = data.subscriptions || {};
    var ch = data.channelAssets || { available: false, files: [], allBound: false };

    var cloneCfg = function () { return JSON.parse(JSON.stringify(cfg)); };

    root.appendChild(pageHead(
      T('События Twitch'),
      T('Оповещения о фолловерах, подписках, подарках, рейдах и битсах — в той же очереди и том же источнике overlay.html без новых источников в OBS.'),
      [
        h('label', { class: 'row', style: 'gap:8px' },
          h('span', { class: 'small muted', text: cfg.enabled ? T('Включены') : T('Выключены') }),
          toggle(!!cfg.enabled, function (v) {
            var n = cloneCfg(); n.enabled = v; cfg.enabled = v;
            saveStreamAlerts(n, { rerender: true });
          }, T('Включить оповещения событий Twitch')))
      ]
    ));

    // Карточка статуса EventSub по каждому типу событий
    var subDefs = [
      ['follow', T('Фолловеры')],
      ['sub', T('Подписки')],
      ['resub', T('Продления')],
      ['gift', T('Подарки')],
      ['raid', T('Рейды')],
      ['cheer', T('Битсы')],
    ];
    var missingAny = false;
    var pills = h('div', { class: 'sa-pills' });
    subDefs.forEach(function (pair) {
      var st = subs[pair[0]] || 'pending';
      var cls = st === 'ok' ? 'ok' : st === 'missing_scope' ? 'warn' : st === 'error' ? 'bad' : '';
      var note = st === 'ok' ? T('подключено')
        : st === 'missing_scope' ? T('нужен повторный вход')
        : st === 'logged_out' ? T('нет входа')
        : st === 'error' ? T('ошибка')
        : T('ожидание…');
      if (st === 'missing_scope') missingAny = true;
      pills.appendChild(h('span', { class: 'sa-pill ' + cls, text: '● ' + pair[1] + ' · ' + note }));
    });
    var statusCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h2', { text: T('Приём событий от Twitch') }),
        missingAny ? btn('plug', T('Войти заново (для прав)'), { class: 'small primary', onclick: function () { goTo('settings', 'twitch'); } }) : null),
      h('p', { class: 'small muted', text: T('Чтобы оповещения не дублировались, отключите старый источник встроенных алертов Twitch в OBS или Streamlabs — экран бота overlay.html покажет всё сам.') }),
      pills);
    root.appendChild(statusCard);

    // Общие настройки
    var volOut = h('span', { text: cfg.volume + '%' });
    var volIn = h('input', { type: 'range', min: '0', max: '100', value: String(cfg.volume) });
    volIn.addEventListener('input', function () {
      volOut.textContent = volIn.value + '%';
      cfg.volume = Number(volIn.value);
      saveStreamAlerts(cloneCfg(), { debounce: true, silent: true });
    });
    root.appendChild(h('div', { class: 'card' },
      h('h2', { text: T('Общий вид и правила') }),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' },
          h('label', { text: T('Оформление на экране') }),
          tabsCtl([['neon', T('Неон')], ['clean', T('Чистый текст')]], cfg.style || 'neon', function (v) {
            var n = cloneCfg(); n.style = v; cfg.style = v;
            saveStreamAlerts(n, { rerender: true });
          })),
        h('div', { class: 'field' },
          h('label', { text: T('Общая громкость событий') }),
          h('div', { class: 'sa-vol' }, volIn, volOut))),
      opt(T('Только во время эфира'), T('Не показывать и не писать в чат, когда стрим офлайн (кнопки «На экране» работают всегда).'),
        toggle(!!cfg.onlyLive, function (v) { var n = cloneCfg(); n.onlyLive = v; cfg.onlyLive = v; saveStreamAlerts(n); }, T('Только во время эфира'))),
      opt(T('Защита от повторных фолловеров'), T('Если зритель отпишется и сразу подпишется снова за этот стрим, оповещение не повторится.'),
        toggle(!!cfg.antiRefollow, function (v) { var n = cloneCfg(); n.antiRefollow = v; cfg.antiRefollow = v; saveStreamAlerts(n); }, T('Защита от повторных фолловеров')))));

    // Списки медиа из Медиатеки
    var visuals = (S.media || []).filter(function (m) { return m.kind === 'video' || m.kind === 'image'; });
    var audios = (S.media || []).filter(function (m) { return m.kind === 'audio'; });

    var eventDefs = [
      { id: 'follow', name: T('Новый фолловер'), color: '#FF3DD0', vars: '{user}', hasTts: false, minKind: null },
      { id: 'sub', name: T('Новая подписка'), color: '#FFC83D', vars: '{user}, {tier}', hasTts: false, minKind: null },
      { id: 'resub', name: T('Продление подписки'), color: '#FFC83D', vars: '{user}, {months}, {streak}, {tier}', hasTts: true, minKind: null },
      { id: 'gift', name: T('Подарочные подписки'), color: '#B791FF', vars: '{user}, {count}, {total}, {tier}', hasTts: false, minKind: null },
      { id: 'raid', name: T('Рейд на канал'), color: '#2EE6D6', vars: '{user}, {viewers}', hasTts: false, minKind: 'raid' },
      { id: 'cheer', name: T('Битсы (Cheer)'), color: '#5CC8FF', vars: '{user}, {bits}', hasTts: true, minKind: 'cheer' },
    ];

    var grid = h('div', { class: 'sa-grid' });
    eventDefs.forEach(function (def) {
      var rule = cfg.events[def.id];
      var updateRule = function (patch, opts) {
        var n = cloneCfg();
        for (var k in patch) { n.events[def.id][k] = patch[k]; rule[k] = patch[k]; }
        saveStreamAlerts(n, opts);
      };

      var visSel = h('select', { onchange: function () { updateRule({ visualMediaId: visSel.value }); } },
        h('option', { value: '', text: T('Без видео / картинки') }),
        visuals.map(function (m) { return h('option', { value: m.id, text: m.name, selected: rule.visualMediaId === m.id }); }));

      var sndModeSel = h('select', { onchange: function () { updateRule({ soundMode: sndModeSel.value }, { rerender: true }); } },
        h('option', { value: 'jingle', text: T('Встроенный джингл'), selected: rule.soundMode === 'jingle' }),
        h('option', { value: 'media', text: T('Свой звук из Медиатеки'), selected: rule.soundMode === 'media' }),
        h('option', { value: 'none', text: T('Без звука'), selected: rule.soundMode === 'none' }));

      var audSel = h('select', { onchange: function () { updateRule({ audioMediaId: audSel.value }); } },
        h('option', { value: '', text: T('— выберите звук —') }),
        audios.map(function (m) { return h('option', { value: m.id, text: m.name, selected: rule.audioMediaId === m.id }); }));

      var durIn = h('input', { type: 'number', min: '0', max: '30', value: String(rule.durationSec), onchange: function () { updateRule({ durationSec: Number(durIn.value) || 0 }); } });
      var volEvIn = h('input', { type: 'number', min: '0', max: '100', value: String(rule.volume), onchange: function () { updateRule({ volume: Number(volEvIn.value) || 0 }); } });

      var minField = null;
      if (def.minKind) {
        var minIn = h('input', { type: 'number', min: '1', max: '1000000', value: String(rule.minAmount || 1), onchange: function () { updateRule({ minAmount: Math.max(1, Number(minIn.value) || 1) }); } });
        minField = h('div', { class: 'field' },
          h('label', { text: def.minKind === 'raid' ? T('От зрителей') : T('От битсов') }),
          minIn);
      }

      var scrIn = h('input', { type: 'text', value: rule.screenTemplate || '', oninput: function () { updateRule({ screenTemplate: scrIn.value }, { debounce: true, silent: true }); } });
      var chatIn = h('input', { type: 'text', value: rule.chatTemplate || '', oninput: function () { updateRule({ chatTemplate: chatIn.value }, { debounce: true, silent: true }); } });

      var annColorSel = h('select', { onchange: function () { updateRule({ announceColor: annColorSel.value }); } },
        [['purple', T('Фиолетовый')], ['blue', T('Синий')], ['green', T('Зелёный')], ['orange', T('Оранжевый')], ['primary', T('Основной')]].map(function (c) {
          return h('option', { value: c[0], text: c[1], selected: (rule.announceColor || 'purple') === c[0] });
        }));

      var cardEl = h('div', { class: 'card sa-card' + (rule.enabled ? '' : ' is-off') },
        h('div', { class: 'sa-head' },
          h('div', { class: 'sa-title' },
            h('span', { class: 'sa-dot', style: 'background:' + def.color + ';box-shadow:0 0 8px ' + def.color }),
            h('span', { text: def.name })),
          toggle(!!rule.enabled, function (v) { updateRule({ enabled: v }, { rerender: true }); }, def.name)),
        h('div', { class: 'sa-two' },
          h('div', { class: 'field' }, h('label', { text: T('Видео / картинка') }), visSel),
          h('div', { class: 'field' }, h('label', { text: T('Звук') }), sndModeSel)),
        rule.soundMode === 'media'
          ? h('div', { class: 'field' }, h('label', { text: T('Аудиофайл из Медиатеки') }), audSel)
          : null,
        h('div', { class: minField ? 'sa-three' : 'sa-two' },
          h('div', { class: 'field' }, h('label', { text: T('Длительность, с (0 = авто)') }), durIn),
          h('div', { class: 'field' }, h('label', { text: T('Громкость, %') }), volEvIn),
          minField),
        h('div', { class: 'field' },
          h('label', { text: T('Подпись на экране') }),
          scrIn,
          h('span', { class: 'hint', text: T('Подстановки: {0}', [def.vars]) })),
        h('div', { class: 'sa-subbox' },
          opt(T('Писать в чат Twitch'), '',
            toggle(!!rule.chatEnabled, function (v) { updateRule({ chatEnabled: v }, { rerender: true }); }, T('Писать в чат Twitch'))),
          rule.chatEnabled ? h('div', { class: 'field' }, h('label', { text: T('Сообщение в чат') }), chatIn) : null,
          rule.chatEnabled ? h('div', { class: 'sa-two' },
            opt(T('Цветная полоска (/announce)'), '',
              toggle(!!rule.chatAnnounce, function (v) { updateRule({ chatAnnounce: v }, { rerender: true }); }, T('Цветная полоска (/announce)'))),
            rule.chatAnnounce ? h('div', { class: 'field' }, h('label', { text: T('Цвет полоски') }), annColorSel) : null) : null),
        def.hasTts
          ? opt(T('Озвучивать текст сообщения зрителя'), T('Работает через встроенную озвучку с фильтром запрещённых слов.'),
              toggle(!!rule.ttsEnabled, function (v) { updateRule({ ttsEnabled: v }); }, T('Озвучивать текст сообщения зрителя')))
          : null,
        h('div', { class: 'sa-acts' },
          btn('play', T('Проверить на экране'), { class: 'small primary', onclick: function () {
            act(post('/api/stream-alerts/test', { kind: def.id, sendChat: false }), T('Проверка отправлена на экран'));
          } }),
          rule.chatEnabled ? btn('chat', T('На экране + в чат'), { class: 'small', onclick: function () {
            act(post('/api/stream-alerts/test', { kind: def.id, sendChat: true }), T('Проверка отправлена на экран и в чат'));
          } }) : null));
      grid.appendChild(cardEl);
    });
    root.appendChild(grid);
  }


  function renderVoice() {
    var root = clear(page === 'alerts' && TABS.alerts === 'voice' && $('alerts-sub') ? $('alerts-sub') : $('page-voice'));
    var on = toggle(!!S.settings.ttsEnabled, function (v) { saveSetting('ttsEnabled', v).then(renderVoice); }, T('Озвучка включена'));
    root.appendChild(pageHead(T('Озвучка'), T('Награда с галочкой «Озвучить текст зрителя» читает вслух то, что зритель написал при получении награды. Голоса встроены в Windows, интернет не нужен.'),
      [h('label', { class: 'check', style: 'margin:0' }, h('span', { class: S.settings.ttsEnabled ? '' : 'muted', text: S.settings.ttsEnabled ? T('Озвучка включена') : T('Озвучка выключена') }), on)]));
    root.appendChild(h('p', { class: 'hint', style: 'margin:-8px 0 16px', text: T('Twitch советует выключать озвучку, когда вы отходите от компьютера: за то, что звучит на стриме, отвечает стример. Быстрый выключатель — кнопка 🗣 в доке у оповещений.') }));

    var voiceSel = h('select', { disabled: true }, h('option', { value: '', text: T('Загрузка…') }));
    var voiceEnSel = h('select', { disabled: true }, h('option', { value: '', text: T('Загрузка…') }));
    var enHint = h('span', { class: 'hint' });
    var viewerHint = h('span');
    api('GET', '/api/tts/voices').then(function (r) {
      var list = r.voices || [];
      clear(voiceSel); clear(voiceEnSel);
      voiceSel.appendChild(h('option', { value: '', text: T('Автоматически (русский голос)'), selected: !S.settings.ttsVoice }));
      voiceEnSel.appendChild(h('option', { value: '', text: T('Автоматически (английский голос)'), selected: !S.settings.ttsVoiceEn }));
      list.forEach(function (v) {
        voiceSel.appendChild(h('option', { value: v.id, text: v.name + ' (' + v.lang + ')', selected: S.settings.ttsVoice === v.id }));
        voiceEnSel.appendChild(h('option', { value: v.id, text: v.name + ' (' + v.lang + ')', selected: S.settings.ttsVoiceEn === v.id }));
      });
      voiceSel.disabled = voiceEnSel.disabled = !r.available;
      var hasEn = list.some(function (v) { return /^en/i.test(v.lang); });
      enHint.textContent = hasEn ? '' : T('Английского голоса нет — английский текст прочитает основной голос. Добавить: Параметры Windows → Время и язык → Речь → Добавить голоса → English (United States).');
      viewerHint.textContent = list.length ? ' ' + T('Голоса: {0}.', [list.map(function (v) { return v.name.replace(/^Microsoft\s+/i, ''); }).join(', ')]) : '';
    }, function () { /* нет связи */ });
    voiceSel.addEventListener('change', function () { saveSetting('ttsVoice', voiceSel.value); });
    voiceEnSel.addEventListener('change', function () { saveSetting('ttsVoiceEn', voiceEnSel.value); });
    // Нейросетевые голоса Piper (1.8.0): скачиваются по кнопке, работают без интернета.
    var piperBox = h('div', { class: 'piper-box' });
    var piperTimer = 0;
    var renderPiper = function (st) {
      clear(piperBox);
      piperBox.appendChild(h('div', { class: 'small' }, h('b', { text: T('Нейросетевые голоса Piper') + ' ' }),
        T('— живее голосов Windows, бесплатно и без интернета. Дмитрий и Денис (мужские) — лицензия CC0: можно на стриме.')));
      if (st.busy) piperBox.appendChild(h('div', { class: 'small', text: '⏳ ' + (st.step || T('Подождите…')) }));
      else if (st.installed) {
        piperBox.appendChild(h('div', { class: 'small ok', text: '✓ ' + T('Установлены: {0}. Выберите голос выше.', [st.voices.join(', ')]) }));
        piperBox.appendChild(h('button', { class: 'small danger', text: T('Удалить голоса Piper'), onclick: function () {
          if (confirm(T('Удалить голоса Piper? Их можно будет скачать снова.'))) act(post('/api/tts/piper/remove')).then(function () { render(); });
        } }));
      } else {
        if (st.error) piperBox.appendChild(h('div', { class: 'small bad', text: st.error }));
        piperBox.appendChild(btn('download', T('Скачать голоса Piper (≈{0} МБ)', [st.sizeMb]), { class: 'small primary', onclick: function () {
          act(post('/api/tts/piper/install')).then(function (r) { renderPiper(r); poll(); });
        } }));
        if (st.error) {
          // Ручная установка: скачать в браузере (например, с VPN) и положить в папку бота — бот проверит файлы.
          piperBox.appendChild(h('details', { class: 'small how' }, h('summary', null, icon('right'), T('Скачать голоса вручную')),
            h('ol', null,
              h('li', null, T('Скачайте в браузере эти файлы:'), h('ul', null, st.links.map(function (l) { return h('li', null, h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer', text: l.name })); }))),
              h('li', null, T('Положите их в папку:'), copyField(st.folder, T('Путь скопирован'))),
              h('li', null, T('Нажмите «Скачать голоса Piper» ещё раз — бот проверит файлы и докачает недостающее.')))));
        }
      }
    };
    var poll = function () {
      clearTimeout(piperTimer);
      piperTimer = setTimeout(function () {
        if (page !== 'voice') return;
        api('GET', '/api/tts/piper').then(function (st) { renderPiper(st); if (st.busy) poll(); else if (st.installed) render(); }, function () { /* */ });
      }, 1500);
    };
    api('GET', '/api/tts/piper').then(function (st) { renderPiper(st); if (st.busy) poll(); }, function () { /* нет связи */ });
    var ttsTest = h('input', { type: 'text', value: T('Привет! Спасибо за баллы, это проверка голоса.'), maxlength: 300 });
    var banned = h('textarea', { rows: 2, placeholder: T('слово1, слово2') });
    banned.value = S.settings.ttsBannedWords || '';
    banned.addEventListener('change', function () { saveSetting('ttsBannedWords', banned.value); });

    root.appendChild(h('div', { class: 'grid cols-2' },
      h('div', { class: 'card' }, h('h2', { text: T('Проверка перед озвучкой') }),
        settingField(T('Проверять текст перед озвучкой'), 'ttsReview', { type: 'select', options: [['off', T('Нет — озвучивать сразу')], ['new', T('Только у новых зрителей (их текст ещё ни разу не озвучивался)')], ['all', T('Всегда')]],
          hint: T('Текст появится в доке OBS и на «Эфире» с кнопками «Озвучить», «Без озвучки» и «Отклонить» (оповещения не будет, баллы вернутся зрителю). Пока вы решаете, остальные оповещения играют как обычно.') })),
      h('div', { class: 'card' }, h('h2', { text: T('Награда для озвучки') }),
        h('p', { class: 'small muted', text: T('Награда «🗣 Скажи голосом» — с вводом текста и перезарядкой 30 секунд. Появится в разделе «Награды» уже включённой.') }),
        btn('plus', T('Создать награду для озвучки в Twitch…'), { class: 'primary', onclick: function () {
          var c = prompt(T('Стоимость награды «🗣 Скажи голосом» в баллах:'), '300');
          if (!c) return;
          act(post('/api/tts/reward', { cost: Number(c) }), T('Награда создана — она уже в разделе «Награды»'));
        } }))));
    root.appendChild(h('div', { class: 'grid cols-2' },
      h('div', { class: 'stack' },
        h('div', { class: 'card' }, h('h2', { text: T('Голоса') }),
          h('div', { class: 'form-grid' },
            h('div', { class: 'field' }, h('label', { text: T('Голос') }), voiceSel, h('span', { class: 'hint', text: T('Ещё голоса: Параметры Windows → Время и язык → Речь → Добавить голоса') })),
            h('div', { class: 'field' }, h('label', { text: T('Голос для английского текста') }), voiceEnSel, enHint)),
          piperBox,
          h('div', { class: 'form-grid' },
            settingField(T('Скорость, %'), 'ttsRate', { type: 'number', min: 50, max: 300 }),
            settingField(T('Громкость, %'), 'ttsVolume', { type: 'number', min: 0, max: 100 }),
            settingField(T('Не длиннее, символов'), 'ttsMaxChars', { type: 'number', min: 20, max: 500 }))),
        h('div', { class: 'card' }, h('h2', { text: T('Проверить голос') }),
          h('div', { class: 'copy-field' }, ttsTest,
            btn('play', T('Озвучить'), { class: 'primary', onclick: function () { act(post('/api/tts/test', { text: ttsTest.value }), T('Добавлено в очередь')); } })))),
      h('div', { class: 'stack' },
        h('div', { class: 'card' }, h('h2', { text: T('Что читать') }),
          settingField(T('Что читать'), 'ttsTemplate', { hint: T('{user} — ник зрителя, {text} — его текст') }),
          settingField(T('Что читать по-английски'), 'ttsTemplateEn', { hint: T('Если текст на английском') }),
          settingField(T('Зритель может выбрать голос'), 'ttsViewerVoice', { type: 'check', hint: T('Если текст начинается с имени в квадратных скобках — [Павел] привет! — его прочитает этот голос.') }),
          h('div', { class: 'hint' }, viewerHint)),
        h('div', { class: 'card' }, h('h2', { text: T('Фильтр') }),
          settingField(T('Заменять мат на «пи-ип»'), 'ttsFilter', { type: 'check', hint: T('Ссылки всегда читаются как «ссылка», длинные повторы букв сокращаются.') }),
          h('div', { class: 'field', style: 'margin:12px 0 0' }, h('label', { text: T('Свои запрещённые слова (через запятую)') }), banned)))));
  }

  // ---------------- Резервная копия (1.9.0) ----------------
  function downloadBackup(name) {
    var a = h('a', { href: '/api/backup/download/' + encodeURIComponent(name), download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function backupCard() {
    var listBox = h('div', { class: 'backup-list' });
    var refresh = function () {
      api('GET', '/api/backup/list').then(function (r) {
        clear(listBox);
        if (!r.backups.length) return;
        listBox.appendChild(h('div', { class: 'small muted', text: T('Копии на этом компьютере (папка data\\backups):') }));
        r.backups.slice(0, 8).forEach(function (b) {
          listBox.appendChild(h('div', { class: 'list-item small' },
            h('span', { class: 'grow', text: fmtDateTime(b.createdAt) + ' · ' + fmtSize(b.size) + (b.kind === 'before-restore' ? ' · ' + T('перед восстановлением') : '') }),
            h('button', { class: 'small', text: T('Скачать'), onclick: function () { downloadBackup(b.name); } })));
        });
      }, function () { /* нет связи */ });
    };
    var fileInp = h('input', { type: 'file', accept: '.zip,application/zip', style: 'display:none' });
    fileInp.addEventListener('change', function () {
      var f = fileInp.files && fileInp.files[0];
      fileInp.value = '';
      if (!f) return;
      if (!confirm(T('Восстановить данные из «{0}»?\n\nНастройки, награды, медиатека, история и счётчики заменятся данными из копии. Текущие данные бот сначала сохранит в отдельную копию. После этого бот перезапустится.', [f.name]))) return;
      toast(T('Загрузка и проверка копии…'));
      api('PUT', '/api/backup/restore', f, { 'Content-Type': 'application/zip' }).then(function (r) {
        toast(r.restarting ? T('Копия проверена, бот перезапускается — панель обновится сама.') : T('Копия проверена. Перезапустите бота — данные заменятся при запуске.'), 'ok');
      }, function (e) { toast(e.message, 'bad'); });
    });
    refresh();
    return h('div', { class: 'card' }, h('h2', { text: T('Резервная копия') }),
      h('p', { class: 'small', text: T('Один файл со всем, что вы настроили: награды и их звуки и видео, медиатека, настройки, история стримов, счётчики. Пригодится при переустановке Windows, переезде на другой компьютер или если что-то сломалось.') }),
      h('p', { class: 'small muted', text: T('Не входят: вход в Twitch (войдите заново), голоса Piper (скачаются кнопкой), логи. На другом компьютере ключи Klipy и Freesound, пароль OBS и токен Telegram нужно будет вставить заново — они зашифрованы для этого компьютера.') }),
      h('div', { class: 'row' },
        h('button', { class: 'primary', text: T('Скачать резервную копию'), onclick: function (ev) {
          var b = ev.currentTarget;
          b.disabled = true;
          toast(T('Создаю копию…'));
          act(post('/api/backup/create')).then(function (r) {
            downloadBackup(r.name);
            toast(T('Копия создана: {0} ({1}). Сохраните файл в надёжное место — на флешку или в облако.', [r.name, fmtSize(r.size)]), 'ok');
            refresh();
          }).then(function () { b.disabled = false; }, function () { b.disabled = false; });
        } }),
        h('button', { text: T('Восстановить из копии…'), onclick: function () { fileInp.click(); } }),
        h('button', { text: T('Папка резервных копий бота'), onclick: function () { act(post('/api/open-folder', { which: 'botbackups' })); } })),
      fileInp, listBox);
  }

  // ---------------- Журнал ----------------
  // ---------------- Статистика ----------------
  var ST = null;          // ответ /api/stats
  var statsTimer = 0;
  var OVERLAY_FIELDS = [
    ['session', 'Время эфира'], ['viewers', 'Зрители'], ['chatters', 'В чате'], ['followers', 'Фолловеры'], ['followersSession', 'Новые фолловеры за стрим'],
    ['subs', 'Подписчики'], ['subPoints', 'Баллы подписок'], ['bitrate', 'Битрейт'], ['resolution', 'Разрешение и FPS'], ['dropped', 'Потери кадров'], ['health', 'Состояние трансляции'],
  ];

  function fileUrl(p) { return p ? 'file:///' + encodeURI(p.replace(/\\/g, '/')) : ''; }

  function obsStateView() {
    var o = ST.stats.obs;
    if (ST.setup.streamApp === 'streamlabs') {
      var sl = ST.setup.streamlabs || { port: 59650, mode: 'pipe', tokenSet: false };
      if (o.state === 'ok') return { cls: 'ok', text: T('Подключено'), detail: o.streaming ? T('Идёт трансляция') : T('Streamlabs подключён, трансляция не идёт') };
      if (o.state === 'off') return { cls: 'warn', text: T('Ждёт'), detail: T('Подключение начнётся, когда открыта док-панель, overlay статистики или эта страница.') };
      if (o.state === 'auth_failed') return { cls: 'bad', text: T('Неверный токен'), detail: T('Скопируйте API-токен из Streamlabs («Настройки» → «Удалённое управление») и вставьте ниже.') };
      return {
        cls: 'warn',
        text: T('Нет связи со Streamlabs'),
        detail: sl.mode === 'ws'
          ? T('Streamlabs Desktop не запущен или удалённое управление недоступно (порт {0}).', [sl.port])
          : T('Запустите Streamlabs Desktop (бот подключается автоматически по локальному каналу).'),
      };
    }
    var su = ST.setup.obs;
    if (o.state === 'ok') return { cls: 'ok', text: T('Подключено'), detail: o.streaming ? T('Идёт трансляция') : T('OBS подключён, трансляция не идёт') };
    if (o.state === 'off') return { cls: 'warn', text: T('Ждёт'), detail: T('Подключение начнётся, когда открыта док-панель, overlay статистики или эта страница.') };
    if (o.state === 'disabled' || (su.fileFound && su.enabled === false)) return { cls: 'bad', text: T('Сервер WebSocket выключен'), detail: T('Включите его в OBS (шаги ниже).') };
    if (o.state === 'auth_failed') return { cls: 'bad', text: T('Неверный пароль'), detail: T('Скопируйте пароль из OBS и вставьте ниже.') };
    return { cls: 'warn', text: T('Нет связи с OBS'), detail: T('OBS не запущен или сервер WebSocket недоступен (порт {0}).', [su.port]) };
  }

  /** Пароль OBS WebSocket: поле всегда пустое (сохранённый пароль в панель не приходит). */
  function obsPasswordField(su) {
    var inp = h('input', { type: 'password', autocomplete: 'off', placeholder: su.obs.passwordSet ? T('сохранён') : su.obs.fileFound ? T('берётся из настроек OBS') : '' });
    inp.addEventListener('change', function () { if (inp.value) saveSetting('obsWsPassword', inp.value).then(function () { inp.value = ''; loadStats(); }); });
    return h('div', { class: 'field' }, h('label', { text: T('Пароль WebSocket (если бот не нашёл сам)') }), inp,
      su.obs.passwordSet ? h('button', { class: 'small', style: 'margin-top:4px', text: T('Брать пароль из OBS'), onclick: function () { saveSetting('obsWsPassword', '').then(function () { loadStats().then(renderObs); }); } }) : null);
  }

  /** API-токен удалённого управления Streamlabs Desktop (необязателен: без него бот работает через локальный канал). */
  function streamlabsTokenField(su) {
    var sl = su.streamlabs || { tokenSet: false };
    var inp = h('input', { type: 'password', autocomplete: 'off', placeholder: sl.tokenSet ? T('сохранён') : T('необязателен (локальный канал)') });
    inp.addEventListener('change', function () { if (inp.value.trim()) saveSetting('streamlabsWsToken', inp.value.trim()).then(function () { inp.value = ''; loadStats().then(renderObs); }); });
    return h('div', { class: 'field' }, h('label', { text: T('API-токен Streamlabs (если нужен WebSocket)') }), inp,
      sl.tokenSet ? h('button', { class: 'small', style: 'margin-top:4px', text: T('Подключаться автоматически'), onclick: function () { saveSetting('streamlabsWsToken', '').then(function () { loadStats().then(renderObs); }); } }) : null);
  }

  function loadStats() {
    return api('GET', '/api/stats').then(function (r) { ST = r; if (page === 'stream') renderStatsStatus(); if (page === 'obs') renderObsStates(); }, function () { /* нет связи — баннер покажет */ });
  }

  function renderStatsStatus() {
    var box = $('stats-status');
    if (!box || !ST) return;
    clear(box);
    var a = S.status.auth;
    var miss = ST.stats.missingScopes || [];
    var tw = a.status !== 'ok' ? { cls: 'bad', text: T('Не подключено'), detail: T('Войдите в Twitch в «Настройках».') }
      : miss.length ? { cls: 'warn', text: T('Не все права'), detail: T('Нет прав: {0}. Нажмите «Войти заново» — Twitch спросит разрешение на статистику.', [miss.join(', ')]) }
        : { cls: 'ok', text: T('Подключено'), detail: T('Зрители, чат, фолловеры, подписчики') };
    box.appendChild(h('div', { class: 'grid cols-2' },
      statCard('OBS WebSocket', obsStateView()),
      statCard('Twitch', tw, a.status === 'ok' && miss.length ? [h('button', { class: 'small primary', text: T('Войти заново'), onclick: function () { act(post('/api/auth/login')).then(function () { goTo('settings', 'twitch'); }); } })] : null)));
  }

  // История стримов (итоги каждого эфира, 1.6.0).
  function fmtLenClock(ms) {
    if (!ms || ms < 0) return '—';
    var m = Math.round(ms / 60000);
    return Math.floor(m / 60) + ':' + (m % 60 < 10 ? '0' : '') + (m % 60);
  }

  function namesRow(label, names, total) {
    if (!names || !names.length) return null;
    return h('div', { class: 'small' }, h('b', { text: label + ': ' }),
      names.join(', ') + (total > names.length ? ' ' + T('и ещё {0}', [total - names.length]) : ''));
  }

  function hms(sec) {
    sec = Math.max(0, Math.round(sec));
    var h2 = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
    return h2 + ':' + (m < 10 ? '0' : '') + m + ':' + (x < 10 ? '0' : '') + x;
  }

  /** Топ наград и зрителей за всю сохранённую историю (1.7.0). */
  function renderTop(box, r) {
    var t = r.top;
    if (!t || !t.total) return;
    var list = function (title, rows, fmt) {
      return h('div', null, h('h3', { class: 'small', text: title }),
        h('ol', { class: 'small top-list' }, rows.map(function (x) { return h('li', null, fmt(x[0]), h('span', { class: 'muted', text: ' ×' + x[1] })); })));
    };
    box.appendChild(h('div', { class: 'top-box' },
      h('p', { class: 'small muted', text: T('За последние {0} дн. (столько хранится история): всего получено наград — {1}.', [r.retentionDays, t.total]) }),
      h('div', { class: 'grid cols-2' },
        list(T('Чаще всего брали'), t.rewards, function (k) { return '«' + k + '»'; }),
        list(T('Больше всех потратили баллов канала'), t.users, function (k) { return k; }))));
  }

  var historyMetric = 'viewers';

  function renderHistory(box) {
    api('GET', '/api/stats/history').then(function (r) {
      clear(box);
      var list = r.summaries || [];
      if (window.TABCharts && list.length) {
        var last = list[0];
        var sumFollows = list.reduce(function (a, b) { return a + (b.followers || 0); }, 0);
        var sumRew = list.reduce(function (a, b) { return a + (b.redemptions || 0); }, 0);
        box.appendChild(h('div', { class: 'kpi-4' },
          h('div', { class: 'kpi-card' }, h('div', { class: 'lbl', text: T('Зрители в среднем') }), h('div', { class: 'big cy', text: last.avgViewers === null || last.avgViewers === undefined ? '—' : String(last.avgViewers) })),
          h('div', { class: 'kpi-card' }, h('div', { class: 'lbl', text: T('Пик') }), h('div', { class: 'big', text: String(last.peakViewers || 0) })),
          h('div', { class: 'kpi-card' }, h('div', { class: 'lbl', text: T('Фолловеры') }), h('div', { class: 'big', text: String(sumFollows) })),
          h('div', { class: 'kpi-card' }, h('div', { class: 'lbl', text: T('Награды') }), h('div', { class: 'big gold', text: String(sumRew) }))));

        var tip = h('div', { class: 'chart-tip', hidden: true });
        var chartWrap = h('div', { class: 'chart-box' });
        var drawChart = function () {
          clear(chartWrap);
          chartWrap.appendChild(window.TABCharts.buildHistoryAreaChart(list, historyMetric, tip));
          chartWrap.appendChild(tip);
        };
        drawChart();
        box.appendChild(h('div', { class: 'card hero', style: 'margin-bottom:14px' },
          h('div', { class: 'card-head' },
            h('h2', { text: T('Динамика последних стримов') }),
            h('div', { class: 'chips', style: 'margin:0' }, [['viewers', T('Зрители')], ['chat', T('Чат и новички')], ['growth', T('Фолловеры и сабы')], ['rewards', T('Награды')]].map(function (m) {
              return h('button', { class: 'chip' + (historyMetric === m[0] ? ' active' : ''), text: m[1], onclick: function () {
                historyMetric = m[0];
                renderHistory(box);
              } });
            }))),
          chartWrap));

        box.appendChild(h('div', { class: 'charts-split' },
          h('div', { class: 'card' },
            h('h2', { text: T('Чаще всего брали') }),
            window.TABCharts.buildTopBars(r.top && r.top.rewards ? r.top.rewards : [], function (k) { return '«' + k + '»'; }, false)),
          h('div', { class: 'card' },
            h('h2', { text: T('Ритм стримов (12 недель)') }),
            window.TABCharts.buildStreamHeatmap(list))));
      } else {
        renderTop(box, r);
      }
      if (!list.length) { box.appendChild(h('div', { class: 'empty', text: T('Пока пусто: итоги появятся после первого стрима, во время которого был открыт док (или эта страница).') })); return; }
      var tb = h('tbody');
      list.forEach(function (s, i) {
        var prev = list[i + 1] || null;
        function cell(v, pv) {
          var td = h('td', { class: 'num', text: v === null || v === undefined ? '—' : String(v) });
          if (prev && v !== null && pv !== null && pv !== undefined && v !== pv) td.appendChild(h('span', { class: 'delta ' + (v > pv ? 'up' : 'down'), text: (v > pv ? ' ▲' : ' ▼') + Math.abs(v - pv) }));
          return td;
        }
        var details = h('tr', { class: 'hist-details', hidden: true }, h('td', { colspan: '9' },
          s.title ? h('div', { class: 'small muted', text: s.title + (s.game ? ' · ' + s.game : '') }) : null,
          namesRow(T('Новые фолловеры'), s.followerNames, s.followers),
          namesRow(T('Подписки'), s.subNames, s.subNames.length),
          namesRow(T('Впервые в чате'), s.newChatterNames, s.newChatters),
          namesRow(T('Рейды'), s.raids.map(function (x) { return x.name + ' (' + x.viewers + ')'; }), s.raids.length),
          namesRow(T('Чаще всего брали'), (s.topRewards || []).map(function (x) { return '«' + x[0] + '» ×' + x[1]; }), (s.topRewards || []).length),
          namesRow(T('Больше всех потратили баллов канала'), (s.topUsers || []).map(function (x) { return x[0] + ' ×' + x[1]; }), (s.topUsers || []).length),
          namesRow(T('Метки в записи'), (s.markers || []).map(function (sec) { return hms(sec); }), (s.markers || []).length),
          h('button', { class: 'small danger', text: T('Удалить запись'), onclick: function () {
            if (!confirm(T('Удалить итоги стрима от {0}?', [fmtDateTime(s.startedAt)]))) return;
            act(post('/api/stats/history/' + encodeURIComponent(s.id) + '/delete'), T('Удалено')).then(function () { renderHistory(box); });
          } })));
        var row = h('tr', { class: 'hist-row', title: T('Нажмите, чтобы увидеть имена') },
          h('td', { class: 'num', title: fmtDateTime(s.startedAt), text: new Date(s.startedAt).toLocaleDateString(I18N.locale(), { day: '2-digit', month: '2-digit', year: '2-digit' }) }),
          h('td', { class: 'num', text: fmtLenClock(s.endedAt - s.startedAt) }),
          cell(s.avgViewers, prev && prev.avgViewers),
          cell(s.peakViewers, prev && prev.peakViewers),
          cell(s.followers, prev && prev.followers),
          cell(s.subs + s.resubs, prev && prev.subs + prev.resubs),
          cell(s.chatters, prev && prev.chatters),
          cell(s.newChatters, prev && prev.newChatters),
          cell(s.redemptions, prev && prev.redemptions));
        row.addEventListener('click', function () { details.hidden = !details.hidden; });
        kbdClick(row);
        tb.appendChild(row);
        tb.appendChild(details);
      });
      box.appendChild(h('div', { class: 'table-wrap' }, h('table', { class: 'hist' },
        h('thead', null, h('tr', null,
          h('th', { text: T('Дата') }), h('th', { text: T('Длительность') }), h('th', { text: T('Зрители в среднем') }), h('th', { text: T('Пик') }),
          h('th', { text: T('Фолловеры') }), h('th', { text: T('Подписки') }), h('th', { text: T('В чате') }), h('th', { text: T('Впервые') }),
          h('th', { text: T('Награды') }))),
        tb)));
      box.appendChild(h('p', { class: 'small muted', text: T('▲▼ — по сравнению с предыдущим стримом. Нажмите на строку, чтобы увидеть имена.') }));
    }, function () { /* нет связи */ });
  }

  // ---------------- Центр данных канала Twitch (2.43.0) ----------------
  var tcState = { loading: false, tab: 'subs', subFilter: 'all', evFilter: 'all', q: '', sendChat: false };

  function loadTwitchChannel(force, silent) {
    if (tcState.loading) return;
    tcState.loading = true;
    api('GET', '/api/twitch/channel' + (force ? '?refresh=1' : '')).then(function (d) {
      tcState.loading = false;
      S.twitchChannel = d;
      if (page === 'stream' && TABS.stream === 'channel') {
        var ae = document.activeElement;
        if (silent && ae && $('page-stream').contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) return;
        renderStream();
      }
    }, function (e) {
      tcState.loading = false;
      if (!silent) toast(e.message, 'bad');
    });
  }

  function fmtDateTimeFull(v) {
    if (!v) return '—';
    var d = new Date(v);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString(I18N.locale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function renderTwitchChannelTab(root) {
    if (!S.twitchChannel) {
      root.appendChild(h('div', { class: 'card' }, h('p', { class: 'muted', text: T('Загрузка данных канала Twitch…') })));
      loadTwitchChannel(false, false);
      return;
    }
    var d = S.twitchChannel;
    if (!d.loggedIn) {
      root.appendChild(h('div', { class: 'card' },
        h('h2', { text: T('Вход в Twitch не выполнен') }),
        h('p', { class: 'small muted', text: T('Войдите в Twitch, чтобы видеть список подписчиков, фолловеров с датами и общую историю событий канала.') }),
        btn('plug', T('Открыть настройки Twitch'), { class: 'primary small', onclick: function () { goTo('settings', 'twitch'); } })));
      return;
    }

    var subs = d.subs || { available: false, total: 0, points: 0, tiers: { t1: 0, t2: 0, t3: 0, gifts: 0 }, items: [] };
    var foll = d.followers || { available: false, total: 0, items: [] };
    var evs = d.events || [];
    var ch = d.channel || { login: d.login, name: d.login, gameName: '', title: '' };

    root.appendChild(h('div', { class: 'tc-bar' },
      h('span', { class: 'small muted', text: T('Обновлено: {0}', [fmtDateTimeFull(d.fetchedAt)]) }),
      btn('refresh', tcState.loading ? T('Обновление…') : T('Обновить из Twitch'), {
        class: 'small', disabled: tcState.loading,
        onclick: function () { loadTwitchChannel(true, false); }
      })));

    if ((d.missingScopes && d.missingScopes.length) || (d.errors && d.errors.length)) {
      root.appendChild(h('div', { class: 'card', style: 'margin-bottom:12px;border-color:rgba(255,181,71,.45)' },
        h('div', { class: 'row', style: 'justify-content:space-between;flex-wrap:wrap;gap:10px' },
          h('div', { class: 'small' },
            d.missingScopes && d.missingScopes.length
              ? h('div', { text: T('Не хватает прав Twitch для части списков — нажмите «Войти заново» в «Настройки → Twitch».') })
              : null,
            d.errors && d.errors.length
              ? h('div', { class: 'muted', text: d.errors.join(' · ') })
              : null),
          d.missingScopes && d.missingScopes.length
            ? btn('plug', T('Войти заново'), { class: 'small primary', onclick: function () { goTo('settings', 'twitch'); } })
            : null)));
    }

    // Верхний блок: карточка канала + 3 KPI
    var chName = ch.name || d.login || 'Twitch';
    var chCard = h('div', { class: 'card' },
      h('div', { class: 'tc-ch-head' },
        h('div', { class: 'row', style: 'gap:10px;min-width:0' },
          h('div', { class: 'tc-avatar', text: chName.slice(0, 1).toUpperCase() }),
          h('div', { style: 'min-width:0' },
            h('div', { style: 'font-weight:700;font-size:15px', text: chName }),
            h('div', { class: 'small muted', text: 'twitch.tv/' + (ch.login || d.login) }))),
        d.live
          ? h('span', { class: 'badge live', text: T('В эфире · {0}', [d.viewers || 0]) })
          : h('span', { class: 'badge', text: T('Офлайн') })),
      h('div', { class: 'tc-ch-meta' },
        h('div', { class: 'tc-ch-row' }, h('span', { class: 'muted', text: T('Игра / категория') }), h('b', { class: 'cy', text: ch.gameName || '—' })),
        h('div', { class: 'tc-ch-row' }, h('span', { class: 'muted', text: T('Название') }), h('b', { text: ch.title || '—' }))));

    var tierParts = [];
    if (subs.tiers) {
      tierParts.push('T1: ' + (subs.tiers.t1 || 0));
      if (subs.tiers.t2) tierParts.push('T2: ' + subs.tiers.t2);
      if (subs.tiers.t3) tierParts.push('T3: ' + subs.tiers.t3);
      if (subs.tiers.gifts) tierParts.push(T('Подарки: {0}', [subs.tiers.gifts]));
    }
    var lastFollText = foll.items && foll.items.length
      ? T('Последний: {0}', [fmtDateTimeFull(foll.items[0].followedAt)])
      : T('Нет данных о датах');

    var kpis = h('div', { class: 'tc-kpis' },
      h('div', { class: 'card tc-kpi' },
        h('div', { class: 'tc-kpi-lbl', text: T('Подписчики') }),
        h('div', { class: 'tc-kpi-val gold', text: subs.available ? String(subs.total) : '—' }),
        h('div', { class: 'small muted', text: subs.available ? (tierParts.join(' · ') || T('Без зрителей-подписчиков')) : T('Нет права на подписчиков') })),
      h('div', { class: 'card tc-kpi' },
        h('div', { class: 'tc-kpi-lbl', text: T('Баллы подписок') }),
        h('div', { class: 'tc-kpi-val pur', text: subs.available ? String(subs.points) : '—' }),
        h('div', { class: 'small muted', text: T('Для слотов смайликов Twitch') })),
      h('div', { class: 'card tc-kpi' },
        h('div', { class: 'tc-kpi-lbl', text: T('Фолловеры') }),
        h('div', { class: 'tc-kpi-val mag', text: String(foll.total || 0) }),
        h('div', { class: 'small muted', text: lastFollText })));

    root.appendChild(h('div', { class: 'tc-top' }, chCard, kpis));
    if (window.TABCharts && subs.available && subs.items && subs.items.length) {
      var donut = window.TABCharts.buildSubsDonut(subs.items);
      if (donut) root.appendChild(h('div', { class: 'card', style: 'margin-bottom:14px' }, h('h2', { text: T('Разбивка подписчиков') }), donut));
    }

    // Основная карточка со списками
    var card = h('div', { class: 'card' });
    var subTabs = [
      ['subs', T('Подписчики'), subs.available ? subs.items.length : 0],
      ['followers', T('Фолловеры'), foll.total || foll.items.length],
      ['events', T('История событий'), evs.length],
    ];
    var listBox = h('div', { class: 'tc-list' });
    var chipsBox = h('div', { class: 'tc-chips' });

    var renderListOnly = function () {
      clear(chipsBox);
      clear(listBox);
      var q = tcState.q.trim().toLowerCase();

      if (tcState.tab === 'subs') {
        var sfList = [
          ['all', T('Все')], ['paid', T('Свои')], ['gift', T('Подарочные')],
          ['1000', T('Уровень 1')], ['2000', T('Уровень 2')], ['3000', T('Уровень 3')],
        ];
        sfList.forEach(function (p) {
          chipsBox.appendChild(h('button', {
            class: 'chip' + (tcState.subFilter === p[0] ? ' active' : ''),
            text: p[1],
            onclick: function () { tcState.subFilter = p[0]; renderListOnly(); }
          }));
        });
        chipsBox.hidden = false;

        if (!subs.available) {
          listBox.appendChild(h('div', { class: 'tc-item muted', text: T('Нет права читать список подписчиков Twitch.') }));
          return;
        }
        var rows = (subs.items || []).filter(function (s) {
          if (q && s.userName.toLowerCase().indexOf(q) < 0 && s.gifterName.toLowerCase().indexOf(q) < 0) return false;
          if (tcState.subFilter === 'paid' && s.isGift) return false;
          if (tcState.subFilter === 'gift' && !s.isGift) return false;
          if ((tcState.subFilter === '1000' || tcState.subFilter === '2000' || tcState.subFilter === '3000') && s.tier !== tcState.subFilter) return false;
          return true;
        });
        // Владельца канала опускаем в конец, чтобы зрители были сверху.
        rows.sort(function (a, b) { return (a.isSelf ? 1 : 0) - (b.isSelf ? 1 : 0); });
        if (!rows.length) {
          listBox.appendChild(h('div', { class: 'tc-item muted', text: T('Подписчиков по этому фильтру нет') }));
          return;
        }
        rows.forEach(function (s) {
          var tCls = s.tier === '3000' ? 't3' : s.tier === '2000' ? 't2' : 't1';
          var tLbl = s.tier === '3000' ? T('Уровень 3') : s.tier === '2000' ? T('Уровень 2') : T('Уровень 1');
          var replayPayload = s.isGift && s.gifterName
            ? { kind: 'gift', userName: s.userName, gifterName: s.gifterName, tier: s.tier, count: 1 }
            : { kind: 'sub', userName: s.userName, tier: s.tier };
          listBox.appendChild(h('div', { class: 'tc-item' },
            h('div', { class: 'tc-item-main' },
              h('div', { class: 'tc-item-line' },
                h('b', { text: s.userName }),
                h('span', { class: 'tc-tag ' + tCls, text: tLbl }),
                s.isSelf ? h('span', { class: 'tc-tag', text: T('Вы (владелец)') }) : null,
                s.isGift ? h('span', { class: 'tc-tag gift', text: s.gifterName ? T('Подарил: {0}', [s.gifterName]) : T('Подарочная') }) : null)),
            h('div', { class: 'tc-item-right' },
              h('span', { class: 'small muted', text: s.isGift ? T('Подарочная') : T('Личная подписка') }),
              !s.isSelf ? btn('play', T('Повторить'), {
                class: 'small',
                onclick: function () {
                  var p = Object.assign({}, replayPayload, { sendChat: tcState.sendChat });
                  act(post('/api/twitch/channel/replay', p), tcState.sendChat ? T('Оповещение отправлено на экран и в чат') : T('Оповещение отправлено на экран'));
                }
              }) : null)));
        });
      } else if (tcState.tab === 'followers') {
        chipsBox.hidden = true;
        if (!foll.available) {
          listBox.appendChild(h('div', { class: 'tc-item muted', text: T('Нет права читать список фолловеров Twitch.') }));
          return;
        }
        var frows = (foll.items || []).filter(function (f) { return !q || f.userName.toLowerCase().indexOf(q) >= 0; });
        if (!frows.length) {
          listBox.appendChild(h('div', { class: 'tc-item muted', text: T('Фолловеров по запросу не найдено') }));
          return;
        }
        frows.forEach(function (f, i) {
          listBox.appendChild(h('div', { class: 'tc-item' },
            h('div', { class: 'tc-item-line' },
              h('span', { class: 'mono small muted', text: '#' + (i + 1) }),
              h('b', { text: f.userName })),
            h('div', { class: 'tc-item-right' },
              h('span', { class: 'mono small muted', text: fmtDateTimeFull(f.followedAt) }),
              btn('play', T('Повторить'), {
                class: 'small',
                onclick: function () {
                  act(post('/api/twitch/channel/replay', { kind: 'follow', userName: f.userName, sendChat: tcState.sendChat }),
                    tcState.sendChat ? T('Оповещение отправлено на экран и в чат') : T('Оповещение отправлено на экран'));
                }
              }))));
        });
      } else {
        var efList = [
          ['all', T('Все события')], ['follow', T('Фолловеры')], ['sub', T('Подписки')],
          ['gift', T('Подарки')], ['raid', T('Рейды')], ['cheer', T('Битсы')],
        ];
        efList.forEach(function (p) {
          chipsBox.appendChild(h('button', {
            class: 'chip' + (tcState.evFilter === p[0] ? ' active' : ''),
            text: p[1],
            onclick: function () { tcState.evFilter = p[0]; renderListOnly(); }
          }));
        });
        chipsBox.hidden = false;

        var erows = evs.filter(function (e) {
          var uname = (e.user_name || '').toLowerCase();
          var umsg = (e.message || '').toLowerCase();
          if (q && uname.indexOf(q) < 0 && umsg.indexOf(q) < 0) return false;
          if (tcState.evFilter === 'sub') return e.kind === 'sub' || e.kind === 'resub';
          if (tcState.evFilter !== 'all' && e.kind !== tcState.evFilter) return false;
          return true;
        });
        if (!erows.length) {
          listBox.appendChild(h('div', { class: 'tc-item muted', text: T('Сохранённых событий пока нет — новые фолловеры, подписки, подарки, рейды и битсы будут записываться сюда автоматически.') }));
          return;
        }
        var kindMeta = {
          follow: { label: T('Фолловер'), color: '#FF3DD0' },
          sub: { label: T('Подписка'), color: '#FFC83D' },
          resub: { label: T('Продление'), color: '#FFC83D' },
          gift: { label: T('Подарки'), color: '#B791FF' },
          raid: { label: T('Рейд'), color: '#2EE6D6' },
          cheer: { label: T('Битсы'), color: '#5CC8FF' },
        };
        erows.forEach(function (e) {
          var km = kindMeta[e.kind] || { label: e.kind, color: '#9A6BFF' };
          var uDisplay = e.is_anonymous ? T('Аноним') : (e.user_name || e.user_login || T('Аноним'));
          var detail = '';
          if (e.kind === 'sub') detail = e.tier === 'prime' ? 'Prime' : (e.tier === '3000' ? T('Уровень 3') : e.tier === '2000' ? T('Уровень 2') : T('Уровень 1'));
          else if (e.kind === 'resub') detail = T('{0} мес.', [e.amount || 1]);
          else if (e.kind === 'gift') detail = T('подарил(а) ×{0}', [e.amount || 1]);
          else if (e.kind === 'raid') detail = T('{0} зр.', [e.amount || 0]);
          else if (e.kind === 'cheer') detail = T('{0} битсов', [e.amount || 0]);

          listBox.appendChild(h('div', { class: 'tc-item' },
            h('div', { class: 'tc-item-main' },
              h('div', { class: 'tc-item-line' },
                h('span', { class: 'tc-tag', style: 'color:' + km.color + ';border-color:' + km.color + '66;background:' + km.color + '20', text: km.label }),
                h('b', { text: uDisplay }),
                detail ? h('span', { class: 'small muted', text: detail }) : null),
              e.message ? h('div', { class: 'tc-item-msg', text: '«' + e.message + '»' }) : null),
            h('div', { class: 'tc-item-right' },
              h('span', { class: 'mono small muted', text: fmtDateTimeFull(e.ts) }),
              btn('refresh', T('Повторить'), {
                class: 'small',
                onclick: function () {
                  act(post('/api/twitch/channel/replay', { id: e.id, sendChat: tcState.sendChat }),
                    tcState.sendChat ? T('Оповещение отправлено на экран и в чат') : T('Оповещение отправлено на экран'));
                }
              }))));
        });
      }
    };

    var searchIn = h('input', {
      type: 'search', class: 'tc-search', value: tcState.q, placeholder: T('Поиск по нику…'),
      oninput: function () { tcState.q = searchIn.value; renderListOnly(); }
    });
    var chatReplayCtl = h('label', { class: 'row small muted', style: 'gap:8px;cursor:pointer' },
      h('span', { text: T('При повторе писать и в чат') }),
      toggle(tcState.sendChat, function (v) { tcState.sendChat = v; }, T('При повторе писать и в чат')));

    card.appendChild(h('div', { class: 'tc-toolbar' },
      pageTabs(subTabs, tcState.tab, function (nt) { tcState.tab = nt; renderStream(); }),
      h('div', { class: 'row', style: 'gap:12px;flex-wrap:wrap' }, chatReplayCtl, searchIn)));
    card.appendChild(chipsBox);
    card.appendChild(listBox);
    root.appendChild(card);
    renderListOnly();
  }

  function renderStream() {
    var root = clear($('page-stream'));
    root.appendChild(pageHead(T('Стрим'), T('Студия (OBS Studio / Streamlabs Desktop), графики и история эфиров, канал Twitch и счётчики.')));
    if ((TABS.stream === 'counters' && !moduleOn('counters')) || TABS.stream === 'telegram') TABS.stream = 'now';
    var stTabs = [['now', T('Студия')], ['channel', T('Канал Twitch')], ['history', T('История')]];
    if (moduleOn('counters')) stTabs.push(['counters', T('Счётчики')]);
    if (!stTabs.some(function (x) { return x[0] === TABS.stream; })) TABS.stream = 'now';
    root.appendChild(pageTabs(stTabs, TABS.stream, function (t) { TABS.stream = t; renderStream(); }));
    var t = TABS.stream;
    if (t !== 'now' && window.TABStudio && window.TABStudio.isMounted()) window.TABStudio.unmount();
    if (t === 'channel') { renderTwitchChannelTab(root); return; }
    if (t === 'now') {
      var studioBox = h('div', { id: 'obs-studio-root' });
      root.appendChild(studioBox);
      if (window.TABStudio) {
        window.TABStudio.mount(studioBox, {
          h: h, api: api, post: post, act: act, toggle: toggle, saveSetting: saveSetting, toast: toast,
          getSettings: function () { return S.settings; },
          getQueue: function () { return S.queue; },
          getRedemptions: function () { return S.redemptions; },
          moduleOn: moduleOn, markMoment: markMoment, goTo: goTo, fmtTime: fmtTime,
        });
      }
      return;
    }
    if (!ST) { root.appendChild(h('p', { class: 'muted', text: T('Загрузка…') })); loadStats().then(function () { if (page === 'stream') renderStream(); }); return; }
    if (t === 'history') {
      var hist = h('div');
      root.appendChild(h('div', { class: 'card' }, h('h2', { text: T('История стримов') }),
        h('p', { class: 'small muted', text: T('Итоги каждого эфира: зрители, новые фолловеры и подписки, сколько людей было в чате и сколько из них впервые. Бот считает, пока открыт док или эта страница.') }),
        hist));
      renderHistory(hist);
    } else if (t === 'counters') {
      root.appendChild(h('div', { class: 'card', id: 'counters-card' }));
      renderCountersCard();
    }
    startStatsPolling();
  }

  function startStatsPolling() {
    clearInterval(statsTimer);
    statsTimer = setInterval(function () { if (page !== 'stream' && page !== 'obs') { clearInterval(statsTimer); return; } loadStats(); }, 4000);
  }


  // ---------------- Общий чат (2.1.0) ----------------
  function chatTwitchView(c) {
    var tw = c.twitch;
    if (!tw.enabled) return { cls: '', text: T('Выключен'), detail: T('Чат Twitch не читается') };
    if (!tw.loggedIn) return { cls: 'bad', text: T('Нет входа'), detail: T('Требуется вход в Twitch') };
    if (!tw.read || !tw.write) return { cls: 'warn', text: T('Не все права'), detail: T('Нажмите «Войти заново» — Twitch спросит разрешение читать и писать в чат.') };
    return { cls: 'ok', text: T('Подключён'), detail: tw.login };
  }
  function chatYoutubeView(c) {
    var yt = c.youtube;
    if (!yt.enabled) return { cls: '', text: T('Выключен'), detail: T('Включите на вкладке «Площадки»') };
    if (!yt.configured) return { cls: 'bad', text: T('Не настроен'), detail: T('Укажите Client ID и Client secret Google') };
    if (yt.auth.status === 'pending') return { cls: 'warn', text: T('Ожидает подтверждения'), detail: T('Код: {0}', [yt.auth.userCode]) };
    if (yt.auth.status !== 'ok') return { cls: 'bad', text: T('Нет входа'), detail: yt.auth.message };
    var ch = yt.chat;
    if (ch.phase === 'live') return { cls: 'ok', text: T('Чат подключён'), detail: ch.title || yt.auth.channel };
    if (ch.phase === 'searching') return { cls: 'warn', text: T('Эфир не найден'), detail: ch.message };
    if (ch.phase === 'quota' || ch.phase === 'error') return { cls: 'bad', text: ch.phase === 'quota' ? T('Лимит исчерпан') : T('Ошибка'), detail: ch.message };
    if (ch.phase === 'idle') return { cls: '', text: T('На паузе'), detail: ch.message };
    return { cls: '', text: T('Подключено'), detail: yt.auth.channel };
  }

  function chatRelogin() {
    act(post('/api/auth/login')).then(function () { goTo('settings', 'twitch'); });
  }

  function renderChat() {
        if (TABS.chat === 'rules') TABS.chat = 'platforms';
    var root = clear($('page-chat'));
    var mc = moduleOn('multichat');
    root.appendChild(pageHead(T('Чат'), mc ? T('Сообщения с подключённых площадок собраны в одной ленте. Здесь же — свои команды, таймеры и модерация.') : T('Общий чат выключен в «Модулях». Здесь остаются чат-бот и команды для зрителей.')));
    var ctabs = mc ? [['chat', T('Лента')], ['platforms', T('Площадки')]] : [];
    if (moduleOn('chatBot')) {
      ctabs.push(['bot', T('Свои команды и таймеры')]);
      ctabs.push(['mod', T('Модерация')]);
    }
    if (!ctabs.length) ctabs.push(['chat', T('Лента')]);
    if (!ctabs.some(function (x) { return x[0] === TABS.chat; })) TABS.chat = ctabs[0][0];
    root.appendChild(pageTabs(ctabs, TABS.chat, function (t) { TABS.chat = t; renderChat(); }));
    var t = TABS.chat;
    if (t === 'bot') { renderChatBotPage(root); return; }
    if (t === 'mod') { renderChatModPage(root); return; }
    if (!S.chat) { root.appendChild(h('p', { class: 'muted', text: T('Загрузка…') })); return; }
    if (t === 'chat') {
      root.appendChild(h('div', { class: 'grid g-dock' },
        h('iframe', { class: 'chat-dock-frame', src: '/chat/dock?embed=1', title: T('Общий чат') }),
        h('div', { class: 'stack', id: 'chat-side' })));
      renderChatSide();
    } else if (t === 'platforms') {
      root.appendChild(h('div', { class: 'stack', id: 'chat-platforms' }));
      renderChatPlatforms();
    }
  }

  function renderChatSide() {
    var box = $('chat-side');
    if (!box || !S.chat) return;
    clear(box);
    var c = S.chat;
    var tw = chatTwitchView(c);
    var yt = chatYoutubeView(c);
    var statusRows = [
      h('div', { class: 'list-item' }, h('span', { class: 'dot ' + tw.cls }), h('b', { text: 'Twitch' }), h('span', { class: 'grow muted small', text: tw.text }),
        c.twitch.loggedIn && (!c.twitch.read || !c.twitch.write) ? h('button', { class: 'small primary', text: T('Войти заново'), onclick: chatRelogin }) : goLink(T('Настроить'), 'chat', 'platforms')),
      h('div', { class: 'list-item' }, h('span', { class: 'dot ' + yt.cls }), h('b', { text: 'YouTube' }), h('span', { class: 'grow muted small', text: yt.text }), goLink(T('Настроить'), 'chat', 'platforms')),
    ];
    box.appendChild(h('div', { class: 'card' },
      h('h2', { text: T('Площадки чата') }),
      h('div', { class: 'list' }, statusRows),
      c.youtube.enabled && c.youtube.auth.status === 'ok'
        ? h('p', { class: 'small muted', style: 'margin:10px 0 0', text: T('Квота YouTube сегодня: {0} из {1} единиц (≈ 1 800 в час, пока идёт эфир).', [(c.youtube.chat.unitsToday || 0).toLocaleString(I18N.locale()), (c.youtube.chat.quota || 10000).toLocaleString(I18N.locale())]) }) : null));
    var mode = c.overlay;
    box.appendChild(h('div', { class: mode === 'all' ? 'warnbox bad' : 'infobox', style: 'margin:0' },
      mode === 'all' ? T('Общий чат виден зрителям на экране стрима. Если вы стримите одновременно на Twitch и другие площадки, это нарушает правила Twitch.')
        : mode === 'twitch' ? T('На экране стрима — только чат Twitch. Общий чат видите только вы.')
          : T('Чат на экран стрима не выводится. Общий чат видите только вы.'),
      ' ', goLink(T('Настроить →'), 'obs', 'sources')));
    box.appendChild(h('div', { class: 'small' }, goLink(T('Как добавить док чата в OBS →'), 'obs', 'setup')));
  }

  function appendReadOnlyPlatforms(box, c) {
    [
      ['kick', 'Kick', 'chatKick', 'kickChannel'],
      ['vk', 'VK Video Live', 'chatVk', 'vkChannel'],
    ].forEach(function (platform) {
      var source = c[platform[0]];
      var state = source && source.enabled && source.chat || { status: 'off' };
      var label = { off: T('Выключено'), connecting: T('Подключение…'), connected: T('Подключено'), error: T('Ошибка') };
      box.appendChild(h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', { text: platform[1] }),
          h('span', { class: 'badge ' + ({ connected: 'ok', connecting: 'warn', error: 'bad' }[state.status] || ''), text: label[state.status] })),
        settingField(T('Имя канала'), platform[3]),
        settingField(T('Читать чат {0}', [platform[1]]), platform[2], { type: 'check', hint: T('Только чтение сообщений.') }),
        state.detail ? h('p', { class: 'small muted', text: state.detail }) : null));
    });
  }

  var translatorState = null, translatorTimer, translatorPending = false, translatorRequest = 0;
  function showTranslator() {
    var status = $('translator-status'), button = $('translator-install'), progress = $('translator-progress');
    if (!status || !button || !progress) return;
    var st = translatorState || {};
    var steps = {
      checking: T('Проверяем перевод в обе стороны…'),
      waiting: T('Установка уже идёт в другой копии бота…'),
      python: T('Скачиваем Python для переводчика…'),
      libraries: T('Устанавливаем библиотеки перевода…'),
      ru_en: T('Скачиваем модель для перевода на английский…'),
      en_ru: T('Скачиваем модель для перевода на русский…'),
      unpack: T('Распаковываем и проверяем модель…')
    };
    var message = T('Проверяем переводчик…');
    if (st.state === 'missing') message = T('Переводчик и обе языковые модели займут около 400 МБ при скачивании.');
    if (st.state === 'ready') message = T('Переводчик готов. Русский ↔ английский работает без интернета.');
    if (st.state === 'unsupported') message = T('Для установки переводчика нужна 64-разрядная Windows (x64).');
    if (st.state === 'busy') message = steps[st.step] || message;
    if (st.state === 'failed') message = T('Установка не завершена. Проверьте подключение и свободное место, затем повторите установку.');
    if (st.state === 'failed' && st.step === 'checking') message = T('Переводчик не прошёл проверку. Повторите установку, чтобы восстановить его.');
    if (st.state === 'offline') message = T('Нет связи с ботом. Проверьте, что он запущен.');
    if (st.state === 'busy' && st.total > 0) message += ' ' + T('{0} из {1} МБ', [Math.round(st.downloaded / 1048576), Math.round(st.total / 1048576)]);
    if (status.textContent !== message) status.textContent = message;
    progress.hidden = st.state !== 'busy';
    if (st.total > 0) { progress.max = st.total; progress.value = st.downloaded; }
    else progress.removeAttribute('value');
    button.textContent = st.state === 'failed' ? T('Повторить установку') : T('Установить переводчик');
    button.hidden = st.state === 'ready' || st.state === 'unsupported';
    button.disabled = st.state !== 'missing' && st.state !== 'failed';
  }

  function loadTranslator(install) {
    if ((!install && translatorPending) || page !== 'chat' || TABS.chat !== 'platforms') return;
    var requestId = ++translatorRequest;
    clearTimeout(translatorTimer);
    translatorPending = true;
    if (install) { translatorState = { state: 'busy' }; showTranslator(); }
    var request = install ? post('/api/chat/translator/install') : api('GET', '/api/chat/translator');
    request.catch(function () { return { state: 'offline' }; }).then(function (st) {
      if (requestId !== translatorRequest) return;
      translatorState = st;
      translatorPending = false;
      showTranslator();
      if (translatorState.state === 'busy') {
        translatorTimer = setTimeout(function () { loadTranslator(false); }, 650);
      } else if (translatorState.state === 'offline') {
        translatorTimer = setTimeout(function () { loadTranslator(false); }, 4000);
      }
    });
  }

  function renderChatPlatforms() {
    var box = $('chat-platforms');
    if (!box || !S.chat) return;
    // Пока вводят ключ — не перерисовываем.
    if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type !== 'checkbox') return;
    clear(box);
    var c = S.chat;
    var s = S.settings;

    var transCard = h('div', { class: 'card' },
      h('h2', { text: T('Перевод чата') }),
      h('p', { class: 'muted small', id: 'translator-status', role: 'status' }),
      h('progress', { id: 'translator-progress', hidden: true, 'aria-label': T('Ход установки') }),
      h('button', { id: 'translator-install', class: 'small primary', disabled: true, onclick: function () { loadTranslator(true); } }),
      settingField(T('Переводить входящие сообщения на язык панели'), 'chatAutoTranslate', { type: 'check', hint: T('Переводы появляются в доке OBS и на телефоне для всех включённых площадок.') }),
      settingField(T('Публиковать переводы Twitch в общий чат'), 'chatAutoTranslatePostToChat', { type: 'check', hint: T('Бот проверяет перевод на запрещённые слова и ссылки, указывает @ник зрителя и игнорирует других ботов. Переводы YouTube остаются только в доке и на телефоне для экономии квоты.') }),
      settingField(T('Пауза между переводами одного зрителя (с)'), 'chatAutoTranslateUserCooldownSec', { type: 'number', min: 0, max: 300, hint: T('Действует только на публикацию в общий чат Twitch; в доке и на телефоне переводятся все сообщения подряд.') }));

    // Twitch
    var tw = chatTwitchView(c);
    var twCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, icon('pulse'), ' Twitch'), h('span', { class: 'badge ' + tw.cls, text: tw.text })),
      settingField(T('Читать чат Twitch'), 'chatTwitch', { type: 'check', hint: T('Сообщения вашего канала в доке чата и (по желанию) на экране стрима.') }),
      c.twitch.loggedIn && (!c.twitch.read || !c.twitch.write) ? h('div', { class: 'warnbox', style: 'margin:10px 0 0' },
        T('Чтобы бот читал и писал в чат, Twitch должен разрешить это: нажмите «Войти заново» и подтвердите вход.'), ' ',
        h('button', { class: 'small primary', text: T('Войти заново'), onclick: chatRelogin })) : null,
      !c.twitch.loggedIn ? h('div', { class: 'warnbox', style: 'margin:10px 0 0' }, T('Бот не вошёл в Twitch. '), goLink(T('Войти →'), 'settings', 'twitch')) : null,
      h('p', { class: 'small muted', style: 'margin:10px 0 0', text: T('Ручные ответы из дока и с телефона отправляются от вашего имени. Ссылки на YouTube и другие площадки бот в чат Twitch не отправляет — это запрещено правилами одновременной трансляции.') }));

    // Аккаунт бота Twitch (2.30.0)
    var bot = c.bot || { auth: { status: 'logged_out', message: '' }, loggedIn: false, login: '', sameAsStreamer: false };
    var ba = bot.auth || { status: 'logged_out', message: '' };
    var botBadge = ba.status === 'ok'
      ? (bot.sameAsStreamer ? { cls: 'warn', text: T('Тот же аккаунт') } : { cls: 'ok', text: T('Подключено') })
      : ba.status === 'pending' ? { cls: 'warn', text: T('Ожидание…') }
        : { cls: '', text: T('Не подключено') };
    var botBox;
    if (ba.status === 'ok') {
      botBox = h('div', null,
        h('p', null, T('Аккаунт бота: '), h('b', { text: bot.login || '—' })),
        bot.sameAsStreamer ? h('div', { class: 'warnbox', style: 'margin:8px 0' }, T('Вы вошли тем же аккаунтом, что и стример. Чтобы бот писал от своего имени, выйдите и войдите отдельным аккаунтом бота.')) : null,
        h('div', { class: 'row' },
          h('button', { class: 'danger', text: T('Отключить аккаунт бота'), onclick: function () { if (confirm(T('Отключить аккаунт бота? Автосообщения снова будут отправляться от имени стримера.'))) act(post('/api/chat/bot/logout'), T('Аккаунт бота отключён')).then(refreshChat); } })));
    } else if (ba.status === 'pending') {
      botBox = h('div', null,
        h('p', { text: T('1. Откройте страницу Twitch (лучше в окне инкогнито, войдя аккаунтом бота). 2. Введите код ниже и разрешите доступ.') }),
        h('div', { class: 'code-box', text: ba.userCode }),
        h('div', { class: 'row' },
          h('a', { class: 'btn primary', href: ba.verificationUri, target: '_blank', rel: 'noopener noreferrer', text: T('Открыть twitch.tv/activate') }),
          h('button', { text: T('Отмена'), onclick: function () { act(post('/api/chat/bot/cancel')).then(refreshChat); } })),
        h('p', { class: 'small muted', style: 'margin-top:8px', text: T('Ожидание подтверждения… Код действует до {0}.', [fmtTime(ba.expiresAt)]) }));
    } else {
      botBox = h('div', null,
        ba.status === 'error' && ba.message ? h('p', { class: 'small muted', text: ba.message }) : null,
        h('button', { class: 'primary', text: T('Подключить аккаунт бота'), disabled: !s.clientId, onclick: function () { act(post('/api/chat/bot/login')).then(refreshChat); } }));
    }
    var botCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: T('Аккаунт бота Twitch') }), h('span', { class: 'badge ' + botBadge.cls, text: botBadge.text })),
      h('p', { class: 'small muted', style: 'margin:0 0 10px', text: T('Отдельный аккаунт для ответов бота (игры, переводы, сообщение о начале стрима). Если не подключён — бот пишет от имени стримера.') }),
      howTo(T('Как создать и подключить аккаунт бота'), h('ol', null,
        h('li', { text: T('Создайте второй бесплатный аккаунт на Twitch (в настройках безопасности основного аккаунта можно разрешить несколько аккаунтов на одну почту) и подтвердите почту или телефон.') }),
        h('li', { text: T('Выдайте новому аккаунту права модератора на вашем канале командой /mod ИмяБота в чате Twitch.') }),
        h('li', { text: T('Нажмите «Подключить аккаунт бота», откройте ссылку в окне инкогнито (под аккаунтом бота) и введите код.') }))),
      h('div', { style: 'margin-top:12px' }, botBox));

    // Сообщение о начале стрима (2.30.0 — замена Streamlabs)
    var annColorSel = h('select', null, [
      ['off', T('Обычное сообщение')],
      ['primary', T('Объявление (цвет канала)')],
      ['blue', T('Объявление (синее)')],
      ['green', T('Объявление (зелёное)')],
      ['orange', T('Объявление (оранжевое)')],
      ['purple', T('Объявление (фиолетовое)')],
    ].map(function (o) { return h('option', { value: o[0], text: o[1], selected: (s.streamOnlineAnnounceColor || 'off') === o[0] }); }));
    annColorSel.addEventListener('change', function () { saveSetting('streamOnlineAnnounceColor', annColorSel.value); });
    var annCard = h('div', { class: 'card' },
      h('h2', { text: T('Сообщение о начале стрима') }),
      settingField(T('Отправлять сообщение в чат Twitch при начале стрима'), 'streamOnlineAnnounce', { type: 'check', hint: T('Отправляется один раз за эфир от имени бота (или стримера).') }),
      settingField(T('Текст сообщения'), 'streamOnlineMessage', { hint: T('Подстановки: {channel} — канал, {title} — название стрима, {game} — категория/игра.') }),
      h('div', { class: 'field', style: 'margin-top:8px' }, h('label', { text: T('Оформление в чате') }), annColorSel),
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { class: 'small', text: T('Проверить в чате'), disabled: !c.twitch.loggedIn, onclick: function () { act(post('/api/chat/announce/test'), T('Сообщение отправлено в чат Twitch')); } })));

    // 2.45.0: смайлы 7TV / BTTV / FFZ и удобства Дока чата OBS
    var em = c.emotes || { counts: { sevenTv: 0, bttv: 0, ffz: 0, total: 0 }, loading: false };
    var emCounts = em.counts || { sevenTv: 0, bttv: 0, ffz: 0, total: 0 };
    var emBadge = em.loading ? { cls: 'warn', text: T('Загрузка…') }
      : emCounts.total > 0 ? { cls: 'ok', text: T('Загружено: {0}', [emCounts.total]) }
        : { cls: '', text: T('Нет смайлов') };
    var emotesCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: T('Смайлы 7TV, BTTV и FFZ') }), h('span', { class: 'badge ' + emBadge.cls, text: emBadge.text })),
      settingField(T('Смайлы 7TV'), 'chatEmotes7tv', { type: 'check', hint: T('Глобальные и канальные смайлы 7TV в Доке чата, на экране стрима и в пульте.') }),
      settingField(T('Смайлы BetterTTV (BTTV)'), 'chatEmotesBttv', { type: 'check', hint: T('Глобальные и общие смайлы канала BTTV.') }),
      settingField(T('Смайлы FrankerFaceZ (FFZ)'), 'chatEmotesFfz', { type: 'check', hint: T('Глобальные и канальные смайлы FFZ.') }),
      h('div', { class: 'row', style: 'margin-top:10px;align-items:center' },
        h('span', { class: 'badge', text: '7TV: ' + (emCounts.sevenTv || 0) }),
        h('span', { class: 'badge', text: 'BTTV: ' + (emCounts.bttv || 0) }),
        h('span', { class: 'badge', text: 'FFZ: ' + (emCounts.ffz || 0) }),
        h('button', { class: 'small', text: T('Обновить смайлы'), disabled: !!em.loading, onclick: function () { act(post('/api/chat/emotes/refresh'), T('Списки смайлов обновлены')).then(refreshChat); } })));

    var dockCard = h('div', { class: 'card' },
      h('h2', { text: T('Удобства Дока чата OBS') }),
      settingField(T('Пауза прокрутки при наведении мыши'), 'chatDockHoverPause', { type: 'check', hint: T('Чат в Доке OBS не «убегает», пока курсор над лентой сообщений.') }),
      settingField(T('Подсветка упоминаний (@ник) и ключевых слов'), 'chatDockHighlight', { type: 'check', hint: T('Выделяет важные строки неоновой полоской в Доке OBS (на экран стрима не влияет).') }),
      settingField(T('Ключевые слова для подсветки'), 'chatDockHighlightWords', { hint: T('Через запятую, например: рейд, клип, звук, микрофон.') }),
      settingField(T('Тихий звук при подсветке'), 'chatDockHighlightSound', { type: 'check', hint: T('Короткий сигнал в Доке OBS, когда приходит сообщение с упоминанием или ключевым словом.') }),
      h('p', { class: 'small muted', style: 'margin:10px 0 0', text: T('Кликните по нику в Доке чата OBS, чтобы открыть «Досье» зрителя с личной заметкой, историей и быстрой модерацией. При наведении на строку доступны кнопки закрепления (📌), удаления (🗑) и тайм-аута (⏱).') }));

    box.appendChild(h('div', { class: 'grid cols-2' }, twCard, botCard));
    box.appendChild(h('div', { class: 'grid cols-2' }, transCard, annCard));
    box.appendChild(h('div', { class: 'grid cols-2' }, emotesCard, dockCard));
    showTranslator();
    loadTranslator(false);

    var roGrid = h('div', { class: 'grid cols-2' });
    appendReadOnlyPlatforms(roGrid, c);
    box.appendChild(roGrid);

    // YouTube
    var yv = chatYoutubeView(c);
    var yt = c.youtube;
    var idInp = h('input', { type: 'text', value: s.youtubeClientId || '', autocomplete: 'off', spellcheck: 'false', placeholder: '123456789012-abc….apps.googleusercontent.com' });
    idInp.addEventListener('change', function () { saveSetting('youtubeClientId', idInp.value.trim()).then(refreshChat); });
    var secInp = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: s.youtubeClientSecret ? T('сохранён ({0}) — вставьте новый, чтобы заменить', [s.youtubeClientSecret]) : 'GOCSPX-…' });
    secInp.addEventListener('change', function () { if (secInp.value.trim()) saveSetting('youtubeClientSecret', secInp.value.trim()).then(function () { secInp.value = ''; refreshChat(); }); });
    var auth = yt.auth;
    var authBox;
    if (auth.status === 'ok') {
      authBox = h('div', null,
        h('p', null, h('span', { class: 'badge ok', text: T('Подключено') }), T(' Канал: '), h('b', { text: auth.channel })),
        h('div', { class: 'row' },
          h('button', { class: 'danger', text: T('Выйти из YouTube'), onclick: function () { if (confirm(T('Выйти из YouTube? Чат YouTube перестанет читаться.'))) act(post('/api/youtube/logout'), T('Вы вышли из YouTube')).then(refreshChat); } })));
    } else if (auth.status === 'pending') {
      authBox = h('div', null,
        h('p', { text: T('1. Откройте страницу Google (кнопка ниже). 2. Введите код. 3. Выберите аккаунт с вашим каналом и разрешите доступ.') }),
        h('div', { class: 'code-box', text: auth.userCode }),
        h('div', { class: 'row' },
          h('a', { class: 'btn primary', href: auth.verificationUrl, target: '_blank', rel: 'noopener noreferrer', text: T('Открыть google.com/device') }),
          h('button', { text: T('Отмена'), onclick: function () { act(post('/api/youtube/cancel')).then(refreshChat); } })),
        h('p', { class: 'small muted', style: 'margin-top:8px', text: T('Ожидание подтверждения… Код действует до {0}. Если Google пишет «Приложение не проверено» — это ваше собственное приложение: нажмите «Дополнительные настройки» → «Перейти на страницу…».', [fmtTime(auth.expiresAt)]) }));
    } else {
      authBox = h('div', null,
        auth.status !== 'not_configured' ? h('p', null, h('span', { class: 'badge bad', text: T('Не подключено') }), ' ', auth.message) : null,
        h('button', { class: 'primary', text: T('Войти в YouTube'), disabled: !yt.configured, onclick: function () { act(post('/api/youtube/login')).then(refreshChat); } }));
    }
    box.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, icon('play'), ' YouTube'), h('span', { class: 'badge ' + yv.cls, text: yv.text })),
      settingField(T('Читать чат YouTube'), 'chatYoutube', { type: 'check', hint: T('Бот находит ваш текущий эфир на YouTube и читает его чат. Только через официальный YouTube API — так требуют правила YouTube.') }),
      h('div', { class: 'form-grid', style: 'margin-top:10px' },
        h('div', { class: 'field' }, h('label', { text: T('Client ID Google') }), idInp),
        h('div', { class: 'field' }, h('label', { text: T('Client secret Google') }),
          h('div', { class: 'copy-field' }, secInp, s.youtubeClientSecret ? h('button', { class: 'danger', text: T('Удалить'), onclick: function () {
            if (confirm(T('Удалить Client secret Google? Чат YouTube перестанет работать.'))) saveSetting('youtubeClientSecret', '').then(refreshChat);
          } }) : null))),
      howTo(T('Как получить Client ID и Client secret (один раз, около 10 минут)'), h('ol', null,
        h('li', null, T('Откройте '), h('a', { href: 'https://console.cloud.google.com/', target: '_blank', rel: 'noopener noreferrer', text: 'console.cloud.google.com' }),
          T(' и войдите аккаунтом Google, на котором ваш канал YouTube. Создайте проект: «Select a project» → «New project», имя любое (например, «Alert Bot»).')),
        h('li', { text: T('Меню ☰ → «APIs & Services» → «Library» → найдите «YouTube Data API v3» → «Enable».') }),
        h('li', { text: T('«APIs & Services» → «OAuth consent screen» → «Get started»: название приложения любое, тип «External», ваша почта — как контакт.') }),
        h('li', null, T('«Branding»: «Application home page» — '), h('code', { text: YT_HOME }), T(', «Application privacy policy link» — '), h('code', { text: YT_PRIVACY }),
          T(', в «Authorized domains» добавьте '), h('code', { text: 'github.com' }), T(' → «Save».')),
        h('li', { text: T('«Audience» → «Publish app» → «Confirm» — иначе вход в YouTube будет сбрасываться каждые 7 дней. Проходить проверку Google не нужно. Если Google не даёт опубликовать — оставьте «Testing», добавьте свою почту в «Test users» и раз в неделю нажимайте «Войти в YouTube».') }),
        h('li', { text: T('«APIs & Services» → «Credentials» → «Create credentials» → «OAuth client ID». Тип приложения — «TVs and Limited Input devices», имя любое, галочку «Use this client for an AI-powered agent» не ставьте → «Create».') }),
        h('li', { text: T('Скопируйте «Client ID» и «Client secret» в поля выше, включите «Читать чат YouTube» и нажмите «Войти в YouTube».') }),
        h('li', { text: T('Google покажет предупреждение «Google hasn’t verified this app» — это ваше собственное приложение: «Advanced» → «Go to … (unsafe)» → «Continue».') }))),
      h('div', { style: 'margin-top:12px' }, authBox),
      auth.status === 'ok' && yt.enabled && yt.chat.phase !== 'live' && yt.chat.message ? h('p', { class: 'small muted', style: 'margin:8px 0 0', text: yt.chat.message }) : null,
      h('p', { class: 'small muted', style: 'margin:12px 0 0', text: T('Квота YouTube API — 10 000 единиц в сутки бесплатно: чтение чата раз в 10 секунд ≈ 1 800 единиц в час (хватает примерно на 5 часов эфира), сообщение — 20 единиц. Бот ищет эфир и читает чат, только пока открыт док чата, экран чата или эта страница.') }),
      h('p', { class: 'small muted', style: 'margin:6px 0 0' }, T('Подключая YouTube, вы соглашаетесь с '),
        h('a', { href: 'https://www.youtube.com/t/terms', target: '_blank', rel: 'noopener noreferrer', text: T('Условиями использования YouTube') }), T(' и '),
        h('a', { href: 'https://policies.google.com/privacy', target: '_blank', rel: 'noopener noreferrer', text: T('Политикой конфиденциальности Google') }),
        T('. Сообщения чата хранятся только в памяти бота. Отозвать доступ: '),
        h('a', { href: 'https://myaccount.google.com/permissions', target: '_blank', rel: 'noopener noreferrer', text: 'myaccount.google.com/permissions' }), '.')));
    box.appendChild(h('div', { class: 'card setup-ready-card' },
      h('details', null,
        h('summary', null, icon('help'), h('span', { text: T('Правила площадок (Twitch и YouTube)') }), icon('chev', 'chev')),
        h('div', { style: 'margin-top:12px' }, chatRulesCard()))));
  }

  function chatRulesCard() {
    return h('div', { class: 'grid cols-2' },
      h('div', { class: 'card' }, h('h2', { text: T('Twitch: одновременная трансляция') }),
        h('ul', { class: 'small' },
          h('li', { text: T('Общий чат в доке и на этой странице — можно: его видите только вы.') }),
          h('li', { text: T('Пока вы стримите одновременно на Twitch и другие площадки, нельзя показывать зрителям Twitch чат или активность других площадок: общий чат на экране, пересылку сообщений между чатами. Сначала Twitch присылает предупреждение.') }),
          h('li', { text: T('Нельзя в эфире и в чате Twitch звать зрителей смотреть стрим в другом месте. Ссылки в описании канала — можно. Бот не отправит в чат Twitch сообщение со ссылкой на другую площадку.') }),
          h('li', { text: T('Качество трансляции на Twitch не должно быть хуже, чем на других площадках.') })),
        h('p', { class: 'small' }, h('a', { href: 'https://help.twitch.tv/s/article/simulcasting-guidelines', target: '_blank', rel: 'noopener noreferrer', text: T('Правила Twitch об одновременной трансляции') }))),
      h('div', { class: 'card' }, h('h2', { text: 'YouTube' }),
        h('ul', { class: 'small' },
          h('li', { text: T('Бот читает и пишет в чат YouTube только через официальный YouTube Data API — читать сайт YouTube программами правила запрещают.') }),
          h('li', { text: T('Сообщения чата хранятся только в памяти бота (последние 200) и исчезают, когда бот закрыт.') }),
          h('li', { text: T('Ограничений на общий чат на экране у YouTube нет — ограничение только у Twitch.') })),
        h('p', { class: 'small' },
          h('a', { href: 'https://www.youtube.com/t/terms', target: '_blank', rel: 'noopener noreferrer', text: T('Условия использования YouTube') }), ' · ',
          h('a', { href: 'https://policies.google.com/privacy', target: '_blank', rel: 'noopener noreferrer', text: T('Политика конфиденциальности Google') }))));
  }

  function refreshChat() {
    return api('GET', '/api/chat').then(function (r) { S.chat = r.chat; if (page === 'chat') renderChatParts(); }, function () { /* нет связи */ });
  }
  function renderChatParts() { renderChatSide(); renderChatPlatforms(); }

  // ---------------- Свои команды и таймеры (2.31.0) ----------------
  var chatBotMem = { data: null, loading: false, editing: null };
  function loadChatBot(force) {
    if (chatBotMem.loading && !force) return;
    chatBotMem.loading = true;
    api('GET', '/api/chatbot').then(function (r) {
      chatBotMem.loading = false; chatBotMem.data = r.chatbot;
      if (page === 'chat' && TABS.chat === 'bot') renderChat();
    }, function (e) { chatBotMem.loading = false; toast(e.message, 'bad'); });
  }
  function renderChatBotPage(root) {
    if (!chatBotMem.data) { root.appendChild(h('p', { class: 'muted', text: T('Загрузка…') })); loadChatBot(false); return; }
    var D = chatBotMem.data;
    var roleLabels = { all: T('Все'), sub: T('Подписчики'), vip: 'VIP', mod: T('Модераторы'), broadcaster: T('Только стример') };
    var colorOpts = [
      ['off', T('Обычное сообщение')],
      ['primary', T('Объявление (цвет канала)')],
      ['blue', T('Объявление (синее)')],
      ['green', T('Объявление (зелёное)')],
      ['orange', T('Объявление (оранжевое)')],
      ['purple', T('Объявление (фиолетовое)')],
    ];

    // Общий выключатель + Импорт/Экспорт
    var fileInp = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
    fileInp.addEventListener('change', function () {
      var f = fileInp.files && fileInp.files[0];
      fileInp.value = '';
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        var parsed;
        try { parsed = JSON.parse(String(reader.result || '')); } catch (e) { toast(T('Файл не является корректным JSON'), 'bad'); return; }
        act(post('/api/chatbot/import', { data: parsed, mode: 'merge' }), T('Команды и таймеры импортированы')).then(function (r) {
          if (r && r.chatbot) { chatBotMem.data = r.chatbot; chatBotMem.editing = null; renderChat(); }
        });
      };
      reader.readAsText(f, 'utf-8');
    });
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'row' },
          h('h2', { text: T('Свой чат-бот') }),
          h('span', { class: 'badge ' + (D.enabled ? 'ok' : ''), text: D.enabled ? T('Включён') : T('Выключен') })),
        h('div', { class: 'row' },
          h('button', { class: 'small', text: T('Импорт из JSON'), onclick: function () { fileInp.click(); } }),
          h('button', { class: 'small', text: T('Экспорт в JSON'), onclick: function () {
            api('GET', '/api/chatbot/export').then(function (exp) {
              var blob = new Blob([JSON.stringify(exp, null, 2)], { type: 'application/json' });
              var url = URL.createObjectURL(blob);
              var a = document.createElement('a'); a.href = url; a.download = 'chatbot-commands.json'; a.click();
              setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
            }, function (e) { toast(e.message, 'bad'); });
          } }),
          fileInp)),
      opt(T('Включить свои команды и таймеры'),
        T('Ответы отправляются от имени подключённого аккаунта бота (или стримера, если аккаунт бота не подключён). Настройки попадают в резервную копию.'),
        toggle(!!D.enabled, function (v) {
          act(post('/api/chatbot/enabled', { enabled: v })).then(function (r) { if (r && r.chatbot) { chatBotMem.data = r.chatbot; renderChat(); } });
        }, T('Включить свои команды и таймеры')))));

    // Карточка: Свои команды
    var cmdCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h2', null, T('Команды чата'), ' ', h('span', { class: 'badge', text: String(D.commands.length) })),
        h('button', { class: 'small primary', text: T('+ Добавить команду'), onclick: function () { chatBotMem.editing = { kind: 'cmd', item: null }; renderChat(); } })));

    if (chatBotMem.editing && chatBotMem.editing.kind === 'cmd') {
      var cur = chatBotMem.editing.item || { name: '!', aliases: [], response: '', role: 'all', cooldownSec: 5, enabled: true };
      var cName = h('input', { type: 'text', value: cur.name, placeholder: '!tg', maxlength: 40 });
      var cAliases = h('input', { type: 'text', value: (cur.aliases || []).join(', '), placeholder: T('!тг') });
      var cResp = h('textarea', { rows: 3, maxlength: 480, placeholder: T('Текст ответа бота в чат…') });
      cResp.value = cur.response || '';
      var cRole = h('select', null, [['all', roleLabels.all], ['sub', roleLabels.sub], ['vip', roleLabels.vip], ['mod', roleLabels.mod], ['broadcaster', roleLabels.broadcaster]].map(function (o) {
        return h('option', { value: o[0], text: o[1], selected: (cur.role || 'all') === o[0] });
      }));
      var cCd = h('input', { type: 'number', min: 0, max: 3600, value: String(cur.cooldownSec != null ? cur.cooldownSec : 5) });
      var cEnVal = cur.enabled !== false;
      var saveCmd = function () {
        var payload = { name: cName.value.trim(), aliases: cAliases.value, response: cResp.value.trim(), role: cRole.value, cooldownSec: Number(cCd.value), enabled: cEnVal };
        var req = cur.id ? api('PUT', '/api/chatbot/command/' + encodeURIComponent(cur.id), payload) : post('/api/chatbot/command', payload);
        act(req, T('Команда сохранена')).then(function (r) {
          if (r && r.chatbot) { chatBotMem.data = r.chatbot; chatBotMem.editing = null; renderChat(); }
        });
      };
      cmdCard.appendChild(h('div', { class: 'infobox', style: 'margin:0 0 12px' },
        h('div', { class: 'form-grid' },
          h('div', { class: 'field' }, h('label', { text: T('Команда') }), cName),
          h('div', { class: 'field' }, h('label', { text: T('Псевдонимы (через запятую)') }), cAliases),
          h('div', { class: 'field' }, h('label', { text: T('Кому доступна') }), cRole),
          h('div', { class: 'field' }, h('label', { text: T('Пауза (секунды)') }), cCd)),
        h('div', { class: 'field', style: 'margin-bottom:6px' }, h('label', { text: T('Ответ бота') }), cResp,
          h('p', { class: 'hint', text: T('Подстановки: {user} — зритель, {target} — @ник из команды, {query} — текст после команды, {count} — счётчик вызовов, {channel}, {game}, {title}, {uptime}.') })),
        opt(T('Команда включена'), '', toggle(cEnVal, function (v) { cEnVal = v; }, T('Команда включена'))),
        h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'small primary', text: T('Сохранить'), onclick: saveCmd }),
          h('button', { class: 'small', text: T('Отмена'), onclick: function () { chatBotMem.editing = null; renderChat(); } }))));
    }

    if (!D.commands.length) {
      cmdCard.appendChild(h('p', { class: 'empty', text: T('Команд пока нет. Нажмите «+ Добавить команду» или «Импорт из JSON».') }));
    } else {
      var cmdList = h('div', { class: 'list' });
      D.commands.forEach(function (cmd) {
        var meta = [roleLabels[cmd.role] || cmd.role, T('{0} с', [cmd.cooldownSec])];
        if (cmd.aliases && cmd.aliases.length) meta.unshift(cmd.aliases.join(', '));
        cmdList.appendChild(h('div', { class: 'bot-item' + (cmd.enabled ? '' : ' off') },
          h('div', { class: 'bot-main' },
            h('div', { class: 'bot-head' },
              h('span', { class: 'bot-trig', text: cmd.name }),
              h('span', { class: 'small muted', text: meta.join(' · ') })),
            h('div', { class: 'bot-resp', text: cmd.response })),
          h('div', { class: 'bot-acts' },
            toggle(!!cmd.enabled, function (v) {
              act(api('PUT', '/api/chatbot/command/' + encodeURIComponent(cmd.id), { enabled: v })).then(function (r) { if (r && r.chatbot) { chatBotMem.data = r.chatbot; renderChat(); } });
            }, cmd.name),
            h('button', { class: 'ghost small', text: T('Проверить'), onclick: function () { act(post('/api/chatbot/command/' + encodeURIComponent(cmd.id) + '/test'), T('Сообщение отправлено в чат Twitch')); } }),
            h('button', { class: 'ghost small', text: T('Изменить'), onclick: function () { chatBotMem.editing = { kind: 'cmd', item: cmd }; renderChat(); } }),
            h('button', { class: 'danger small', text: T('Удалить'), onclick: function () {
              if (!confirm(T('Удалить команду {0}?', [cmd.name]))) return;
              act(api('DELETE', '/api/chatbot/command/' + encodeURIComponent(cmd.id)), T('Команда удалена')).then(function (r) { if (r && r.chatbot) { chatBotMem.data = r.chatbot; renderChat(); } });
            } }))));
      });
      cmdCard.appendChild(cmdList);
    }
    root.appendChild(cmdCard);

    // Карточка: Таймеры
    var tmrCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h2', null, T('Таймеры в чат'), ' ', h('span', { class: 'badge', text: String(D.timers.length) })),
        h('button', { class: 'small primary', text: T('+ Добавить таймер'), onclick: function () { chatBotMem.editing = { kind: 'tmr', item: null }; renderChat(); } })),
      h('p', { class: 'hint', style: 'margin:-6px 0 10px', text: T('Таймеры срабатывают только когда стрим в эфире и в чате написали указанное число сообщений зрителей.') }));

    if (chatBotMem.editing && chatBotMem.editing.kind === 'tmr') {
      var curT = chatBotMem.editing.item || { name: '', message: '', intervalMin: 30, minLines: 10, enabled: true, announceColor: 'off' };
      var tName = h('input', { type: 'text', value: curT.name, maxlength: 60, placeholder: T('Например, Соцсети') });
      var tMsg = h('textarea', { rows: 3, maxlength: 480, placeholder: T('Текст сообщения для таймера…') });
      tMsg.value = curT.message || '';
      var tInt = h('input', { type: 'number', min: 2, max: 240, value: String(curT.intervalMin != null ? curT.intervalMin : 30) });
      var tLines = h('input', { type: 'number', min: 0, max: 200, value: String(curT.minLines != null ? curT.minLines : 10) });
      var tCol = h('select', null, colorOpts.map(function (o) { return h('option', { value: o[0], text: o[1], selected: (curT.announceColor || 'off') === o[0] }); }));
      var tEnVal = curT.enabled !== false;
      var saveTmr = function () {
        var payload = { name: tName.value.trim(), message: tMsg.value.trim(), intervalMin: Number(tInt.value), minLines: Number(tLines.value), announceColor: tCol.value, enabled: tEnVal };
        var req = curT.id ? api('PUT', '/api/chatbot/timer/' + encodeURIComponent(curT.id), payload) : post('/api/chatbot/timer', payload);
        act(req, T('Таймер сохранён')).then(function (r) {
          if (r && r.chatbot) { chatBotMem.data = r.chatbot; chatBotMem.editing = null; renderChat(); }
        });
      };
      tmrCard.appendChild(h('div', { class: 'infobox', style: 'margin:0 0 12px' },
        h('div', { class: 'form-grid' },
          h('div', { class: 'field' }, h('label', { text: T('Название таймера') }), tName),
          h('div', { class: 'field' }, h('label', { text: T('Интервал (минуты)') }), tInt),
          h('div', { class: 'field' }, h('label', { text: T('Минимум сообщений в чате') }), tLines),
          h('div', { class: 'field' }, h('label', { text: T('Оформление в чате') }), tCol)),
        h('div', { class: 'field', style: 'margin-bottom:6px' }, h('label', { text: T('Текст сообщения') }), tMsg),
        opt(T('Таймер включён'), '', toggle(tEnVal, function (v) { tEnVal = v; }, T('Таймер включён'))),
        h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'small primary', text: T('Сохранить'), onclick: saveTmr }),
          h('button', { class: 'small', text: T('Отмена'), onclick: function () { chatBotMem.editing = null; renderChat(); } }))));
    }

    if (!D.timers.length) {
      tmrCard.appendChild(h('p', { class: 'empty', text: T('Таймеров пока нет. Нажмите «+ Добавить таймер» или «Импорт из JSON».') }));
    } else {
      var tmrList = h('div', { class: 'list' });
      D.timers.forEach(function (tmr) {
        tmrList.appendChild(h('div', { class: 'bot-item' + (tmr.enabled ? '' : ' off') },
          h('div', { class: 'bot-main' },
            h('div', { class: 'bot-head' },
              h('b', { text: tmr.name }),
              h('span', { class: 'small muted', text: T('каждые {0} мин · от {1} сообщ.', [tmr.intervalMin, tmr.minLines]) })),
            h('div', { class: 'bot-resp', text: tmr.message })),
          h('div', { class: 'bot-acts' },
            toggle(!!tmr.enabled, function (v) {
              act(api('PUT', '/api/chatbot/timer/' + encodeURIComponent(tmr.id), { enabled: v })).then(function (r) { if (r && r.chatbot) { chatBotMem.data = r.chatbot; renderChat(); } });
            }, tmr.name),
            h('button', { class: 'ghost small', text: T('Проверить'), onclick: function () { act(post('/api/chatbot/timer/' + encodeURIComponent(tmr.id) + '/test'), T('Сообщение отправлено в чат Twitch')); } }),
            h('button', { class: 'ghost small', text: T('Изменить'), onclick: function () { chatBotMem.editing = { kind: 'tmr', item: tmr }; renderChat(); } }),
            h('button', { class: 'danger small', text: T('Удалить'), onclick: function () {
              if (!confirm(T('Удалить таймер «{0}»?', [tmr.name]))) return;
              act(api('DELETE', '/api/chatbot/timer/' + encodeURIComponent(tmr.id)), T('Таймер удалён')).then(function (r) { if (r && r.chatbot) { chatBotMem.data = r.chatbot; renderChat(); } });
            } }))));
      });
      tmrCard.appendChild(tmrList);
    }
    root.appendChild(tmrCard);
  }

  // ---------------- Автомодерация чата (2.32.0) ----------------
  var chatModMem = { data: null, loading: false };
  function loadChatMod(force) {
    if (chatModMem.loading && !force) return;
    chatModMem.loading = true;
    api('GET', '/api/moderation').then(function (r) {
      chatModMem.loading = false; chatModMem.data = r.moderation;
      if (page === 'chat' && TABS.chat === 'mod') renderChat();
    }, function (e) { chatModMem.loading = false; toast(e.message, 'bad'); });
  }
  function renderChatModPage(root) {
    if (!chatModMem.data) { root.appendChild(h('p', { class: 'muted', text: T('Загрузка…') })); loadChatMod(false); return; }
    var D = chatModMem.data, st = D.settings, rd = D.ready || {};
    var ruleNames = { slurs: T('Чёрный список'), links: T('Ссылки'), caps: T('КАПС'), emotes: T('Смайлики'), repeats: T('Повторы') };

    function saveMod(patch, quiet) {
      return api('PUT', '/api/moderation/settings', patch).then(function (r) {
        if (r && r.moderation) { chatModMem.data = r.moderation; renderChat(); }
        if (!quiet) toast(T('Сохранено'), 'ok');
      }, function (e) { toast(e.message, 'bad'); });
    }
    function modNum(val, min, max, label, onChange) {
      var el = h('input', { type: 'number', min: min, max: max, value: String(val), class: 'mod-num', 'aria-label': label });
      el.addEventListener('change', function () { onChange(Number(el.value)); });
      return el;
    }
    function modPill(label, checked, onChange) {
      var on = !!checked;
      var btnEl = h('button', { type: 'button', class: 'pill-toggle' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false' },
        h('span', { class: 'pt-dot', 'aria-hidden': 'true' }), label);
      btnEl.addEventListener('click', function () {
        on = !on;
        btnEl.classList.toggle('on', on);
        btnEl.setAttribute('aria-pressed', on ? 'true' : 'false');
        onChange(on);
      });
      return btnEl;
    }

    // Верхняя карточка: состояние, главный тумблер и общие правила
    var statusStrip = rd.delete && rd.timeout
      ? h('div', { class: 'mod-status' },
          h('span', { class: 'dot ok' }),
          h('span', null, T('Права готовы: действует '), h('b', { text: rd.actor || '—' }), T(' · убедитесь, что ему выдан '), mono('/mod'), T(' в чате Twitch.')))
      : h('div', { class: 'warnbox', style: 'margin:0 0 12px' },
          T('Нет прав на удаление сообщений и тайм-ауты. Подключите аккаунт бота в '),
          goLink(T('«Чат» → «Площадки»'), 'chat', 'platforms'),
          T(' и выдайте ему /mod в чате.'));

    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'row' },
          h('h2', { text: T('Автомодерация чата Twitch') }),
          h('span', { class: 'badge ' + (st.enabled ? 'ok' : ''), text: st.enabled ? T('Включена') : T('Выключена') })),
        toggle(!!st.enabled, function (v) { saveMod({ enabled: v }); }, T('Автомодерация чата Twitch'))),
      statusStrip,
      rd.delete && rd.timeout && !rd.ownerDelete ? h('div', { class: 'hint', style: 'margin:0 0 10px' },
        T('Чтобы удалять запрещённые слова и у модераторов, нажмите «Войти заново» в основном аккаунте Twitch ('),
        goLink(T('Настройки → Twitch'), 'settings', 'twitch'), ').') : null,
      opt(T('Предупреждения в чат'),
        T('Бот коротко объяснит зрителю причину удаления или тайм-аута.'),
        toggle(!!st.replyInChat, function (v) { saveMod({ replyInChat: v }); }, T('Предупреждения в чат'))),
      opt(T('Освободить от спам-фильтров'),
        T('Не проверять на КАПС, смайлики и повторы. Стримера фильтры не трогают; у модераторов удаляются только запрещённые слова (без тайм-аута).'),
        h('div', { class: 'mod-pills' },
          modPill('VIP', st.exemptVip, function (v) { saveMod({ exemptVip: v }); }),
          modPill(T('Подписчики'), st.exemptSub, function (v) { saveMod({ exemptSub: v }); })))));

    // Сетка 2x2: Чёрный список | Ссылки | Спам-фильтры | Проверка фразы
    var slWords = h('textarea', { rows: 2, maxlength: 3000, placeholder: T('Например: слово1, слово2') });
    slWords.value = st.slurs.customWords || '';
    slWords.addEventListener('change', function () { saveMod({ slurs: { customWords: slWords.value } }); });

    var slCard = h('div', { class: 'card' + (st.slurs.on ? '' : ' mod-card-off') },
      h('div', { class: 'card-head' },
        h('h2', null, T('Чёрный список'), ' ', h('span', { class: 'badge accent', text: T('{0} правил', [D.slurCount || 30]) })),
        toggle(!!st.slurs.on, function (v) { saveMod({ slurs: { on: v } }); }, T('Чёрный список'))),
      h('div', { class: 'mod-body' },
        cLine(T('Тайм-аут'), modNum(st.slurs.timeoutSec, 0, 86400, T('Тайм-аут (секунды)'), function (n) { saveMod({ slurs: { timeoutSec: n } }); }), T('с · 0 = только удаление')),
        h('div', { class: 'field', style: 'margin:12px 0 0' },
          h('label', { text: T('Свои запрещённые слова') }),
          slWords,
          h('p', { class: 'hint', text: T('Через запятую или с новой строки. Обычный мат не блокируется; эти же правила работают при автопереводе чата.') }))));

    var lnWl = h('textarea', { rows: 2, maxlength: 3000, placeholder: 'twitch.tv, clips.twitch.tv' });
    lnWl.value = st.links.whitelist || '';
    lnWl.addEventListener('change', function () { saveMod({ links: { whitelist: lnWl.value } }); });

    var lnCard = h('div', { class: 'card' + (st.links.on ? '' : ' mod-card-off') },
      h('div', { class: 'card-head' },
        h('h2', null, T('Ссылки и !permit')),
        toggle(!!st.links.on, function (v) { saveMod({ links: { on: v } }); }, T('Ссылки и !permit'))),
      h('div', { class: 'mod-body' },
        cLine(T('Тайм-аут'), modNum(st.links.timeoutSec, 0, 86400, T('Тайм-аут за ссылку (с)'), function (n) { saveMod({ links: { timeoutSec: n } }); }),
          T('с ·'), mono('!permit'), modNum(st.links.permitSec, 10, 600, T('Время действия !permit @ник (с)'), function (n) { saveMod({ links: { permitSec: n } }); }), T('с')),
        h('div', { class: 'field', style: 'margin:12px 0 0' },
          h('label', { text: T('Белый список доменов и ссылок') }),
          lnWl),
        h('div', { class: 'mod-subrow' },
          h('span', { class: 'small muted', text: T('Разрешить ссылки без !permit:') }),
          h('div', { class: 'mod-pills' },
            modPill('VIP', st.links.allowVip, function (v) { saveMod({ links: { allowVip: v } }); }),
            modPill(T('Подписчики'), st.links.allowSub, function (v) { saveMod({ links: { allowSub: v } }); })))));

    var spamActive = (st.caps.on ? 1 : 0) + (st.emotes.on ? 1 : 0) + (st.repeats.on ? 1 : 0);
    var spamCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h2', null, T('Спам-фильтры'), ' ', h('span', { class: 'badge' + (spamActive ? ' ok' : ''), text: T('{0} из 3', [spamActive]) }))),
      h('div', { class: 'mod-rule' + (st.caps.on ? '' : ' off') },
        h('div', { class: 'mod-rule-top' },
          h('span', { class: 'opt-t', text: T('КАПС (заглавные буквы)') }),
          toggle(!!st.caps.on, function (v) { saveMod({ caps: { on: v } }); }, T('КАПС'))),
        cLine(T('От'), modNum(st.caps.maxPercent, 30, 100, T('Порог заглавных (%)'), function (n) { saveMod({ caps: { maxPercent: n } }); }),
          T('% · от'), modNum(st.caps.minChars, 4, 200, T('Минимум букв'), function (n) { saveMod({ caps: { minChars: n } }); }),
          T('букв · тайм-аут'), modNum(st.caps.timeoutSec, 0, 86400, T('Тайм-аут за КАПС (с)'), function (n) { saveMod({ caps: { timeoutSec: n } }); }), T('с'))),
      h('div', { class: 'mod-rule' + (st.emotes.on ? '' : ' off') },
        h('div', { class: 'mod-rule-top' },
          h('span', { class: 'opt-t', text: T('Смайлики и эмодзи') }),
          toggle(!!st.emotes.on, function (v) { saveMod({ emotes: { on: v } }); }, T('Смайлики и эмодзи'))),
        cLine(T('Больше'), modNum(st.emotes.maxCount, 1, 100, T('Максимум смайликов в сообщении'), function (n) { saveMod({ emotes: { maxCount: n } }); }),
          T('шт. · тайм-аут'), modNum(st.emotes.timeoutSec, 0, 86400, T('Тайм-аут за смайлики (с)'), function (n) { saveMod({ emotes: { timeoutSec: n } }); }), T('с'))),
      h('div', { class: 'mod-rule' + (st.repeats.on ? '' : ' off') },
        h('div', { class: 'mod-rule-top' },
          h('span', { class: 'opt-t', text: T('Повторы символов, слов и сообщений') }),
          toggle(!!st.repeats.on, function (v) { saveMod({ repeats: { on: v } }); }, T('Повторы'))),
        cLine(T('От'), modNum(st.repeats.maxChars, 4, 100, T('Одинаковых символов подряд'), function (n) { saveMod({ repeats: { maxChars: n } }); }),
          T('симв. или'), modNum(st.repeats.maxWords, 3, 30, T('Одинаковых слов подряд'), function (n) { saveMod({ repeats: { maxWords: n } }); }),
          T('слов · тайм-аут'), modNum(st.repeats.timeoutSec, 0, 86400, T('Тайм-аут за повторы (с)'), function (n) { saveMod({ repeats: { timeoutSec: n } }); }), T('с'))));

    // Проверка фразы без наказаний
    var testInp = h('input', { type: 'text', placeholder: T('Введите фразу для проверки…'), maxlength: 500 });
    var testOut = h('div', { class: 'mod-test-res', text: T('Проверяет по текущим настройкам — ничего не отправляет в чат.') });
    var runTest = function () {
      var pending = null;
      var dirty = {};
      if (slWords.value !== (st.slurs.customWords || '')) dirty.slurs = { customWords: slWords.value };
      if (lnWl.value !== (st.links.whitelist || '')) dirty.links = { whitelist: lnWl.value };
      pending = (dirty.slurs || dirty.links)
        ? api('PUT', '/api/moderation/settings', dirty).then(function (r) { if (r && r.moderation) chatModMem.data = r.moderation; })
        : Promise.resolve();
      pending.then(function () { return api('POST', '/api/moderation/test', { text: testInp.value }); }).then(function (r) {
        var res = r && r.result;
        if (!res || !res.hit) {
          testOut.className = 'mod-test-res ok';
          testOut.textContent = T('Нарушений не найдено — сообщение пройдёт.');
        } else {
          testOut.className = 'mod-test-res warn';
          var actTxt = res.timeoutSec > 0 ? T('тайм-аут {0} с', [res.timeoutSec]) : T('удаление сообщения');
          testOut.textContent = T('Сработает фильтр «{0}» ({1}).', [ruleNames[res.rule] || res.rule, actTxt]);
        }
      }, function (e) { toast(e.message, 'bad'); });
    };
    testInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); runTest(); } });

    var testCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h2', { text: T('Проверка фразы') }),
        h('span', { class: 'badge', text: T('без наказаний') })),
      h('div', { class: 'copy-field' }, testInp, h('button', { class: 'primary', text: T('Проверить'), onclick: runTest })),
      testOut,
      h('p', { class: 'hint', style: 'margin:12px 0 0' },
        T('Модераторы в чате могут временно разрешить зрителю ссылку командой '), mono(T('!permit @ник')), T(' или '), mono(T('!разрешить @ник')), '.'));

    root.appendChild(h('div', { class: 'grid cols-2' }, slCard, lnCard, spamCard, testCard));

    // Журнал модерации — нативная таблица
    var log = D.log || [];
    var logCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h2', null, T('Журнал модерации'), ' ', h('span', { class: 'badge', text: String(log.length) })),
        log.length ? h('button', { class: 'ghost small', text: T('Очистить'), onclick: function () {
          act(post('/api/moderation/log/clear'), T('Журнал модерации очищен')).then(function (r) { if (r && r.moderation) { chatModMem.data = r.moderation; renderChat(); } });
        } }) : null));
    if (!log.length) {
      logCard.appendChild(h('p', { class: 'empty', text: T('Срабатываний пока не было.') }));
    } else {
      var tbody = h('tbody');
      log.forEach(function (item) {
        var actTxt = item.action === 'timeout' ? T('тайм-аут {0} с', [item.durationSec]) : T('удаление');
        var badgeCls = item.rule === 'slurs' ? 'badge bad' : 'badge warn';
        tbody.appendChild(h('tr', null,
          h('td', { class: 'nw mono muted', text: fmtTime(item.at) }),
          h('td', { class: 'nw' }, h('b', { text: item.user })),
          h('td', { class: 'nw' }, h('span', { class: badgeCls, text: ruleNames[item.rule] || item.rule })),
          h('td', { class: 'nw muted', text: actTxt }),
          h('td', null,
            h('div', { text: item.excerpt }),
            item.error ? h('div', { class: 'small bad-text', text: item.error }) : null)));
      });
      logCard.appendChild(h('div', { class: 'table-wrap' },
        h('table', { class: 'mod-log-table' },
          h('thead', null, h('tr', null,
            h('th', { text: T('Время') }),
            h('th', { text: T('Зритель') }),
            h('th', { text: T('Фильтр') }),
            h('th', { text: T('Действие') }),
            h('th', { text: T('Сообщение') }))),
          tbody)));
    }
    root.appendChild(logCard);
  }

  /** Карточки «Док чата» и «Чат на экране» для страницы OBS. */
  function chatObsCards(su) {
    var cur = S.settings.chatOverlay || 'off';
    var modeSel = h('select', { 'aria-label': T('Что показывать') }, [['off', T('Выключен')], ['twitch', T('Только Twitch')], ['all', T('Все площадки (риск — на вас)')]].map(function (o) {
      return h('option', { value: o[0], text: o[1], selected: cur === o[0] });
    }));
    modeSel.addEventListener('change', function () {
      var v = modeSel.value;
      if (v === 'all' && !confirm(T('Показать общий чат (Twitch + YouTube) зрителям на экране стрима?\n\nЕсли вы стримите одновременно на Twitch и другие площадки, это нарушает правила Twitch: сначала придёт предупреждение, затем возможны санкции. Ответственность — на вас.'))) { modeSel.value = cur; return; }
      saveSetting('chatOverlay', v).then(renderObs);
    });
    return [
      srcCard('dock', T('Док чата'), T('по желанию'), 'st-chatdock', h('span', null, T('Общий чат в одном окне {0}. Отправка сообщений доступна для Twitch и YouTube. Настройки — в разделе ', [appShort()]), goLink(T('«Чат» → «Площадки»'), 'chat', 'platforms'), '.'), [
        su.chatDockLoader ? copyField(fileUrl(su.chatDockLoader), T('Адрес скопирован')) : copyField(su.chatDockUrl, T('Адрес скопирован')),
        howTo(T('Как добавить'), h('div', null,
          h('ol', null,
            h('li', { text: T('В OBS откройте меню «Док-панели» → «Пользовательские док-панели браузера…».') }),
            h('li', { text: T('В пустой строке: имя — «Чат», адрес — скопируйте сюда:') }),
            h('li', { text: T('Нажмите «Применить» и перетащите окно к краю OBS.') })),
          h('p', { class: 'small' }, h('b', { text: T('Streamlabs Desktop:') + ' ' }),
            T('слева «Editor» → «Layout Editor» → перетащите элемент «Website» в свободное место, вставьте адрес ниже и нажмите «Save Changes».')),
          h('div', { class: 'field', style: 'margin:0' }, h('label', { text: T('Если адрес файла не открывается — используйте этот (тогда запускайте бота раньше OBS):') }),
            copyField(su.chatDockUrl, T('Адрес скопирован'), h('a', { class: 'btn', href: '/chat/dock', target: '_blank', text: T('Открыть') }))))),
      ]),
      srcCard('list', T('Чат на экране'), T('по желанию'), 'st-chatoverlay', T('Сообщения чата поверх стрима для зрителей: значок площадки, ник, текст, смайлики Twitch. Команды «!…» и известные боты не показываются.'), [
        h('div', { class: 'chat-overlay-editor' },
          h('div', { class: 'chat-overlay-controls' },
            h('div', { class: 'form-grid' },
              h('div', { class: 'field' }, h('label', { text: T('Что показывать') }), modeSel),
              settingField(T('Стиль'), 'chatOverlayStyle', { type: 'select', options: [['neon', T('Неон')], ['dark', T('Тёмный')], ['light', T('Светлый')], ['clear', T('Без фона')]] }),
              settingField(T('Размер, %'), 'chatOverlayScale', { type: 'number', min: 50, max: 300 }),
              settingField(T('Сообщений на экране'), 'chatOverlayMax', { type: 'number', min: 3, max: 30, step: 1 }),
              settingField(T('Значок площадки'), 'chatOverlayPlatformIcon', { type: 'select', options: [['auto', T('Только для общего чата')], ['always', T('Всегда')], ['never', T('Скрыть')]] }),
              settingField(T('Исчезать через, с'), 'chatOverlayHideSec', { type: 'number', min: 0, max: 3600, hint: T('0 — не исчезать') })),
            settingField(T('Значки ролей'), 'chatOverlayBadges', { type: 'check' }),
            cur === 'all' ? h('div', { class: 'warnbox bad', style: 'margin:0' }, T('Общий чат виден зрителям. При одновременной трансляции на Twitch и другие площадки это нарушает правила Twitch («Чат» → «Правила площадок»).'))
              : cur === 'twitch' ? h('div', { class: 'infobox', style: 'margin:0' }, T('На экране — только чат Twitch: так можно и при одновременной трансляции.'))
                : h('div', { class: 'infobox', style: 'margin:0' }, T('Сейчас выключено: источник можно добавить заранее, на экране ничего не появится.'))),
          h('figure', { class: 'chat-overlay-example' },
            h('figcaption', null, T('Пример чата'), h('span', { class: 'mono', text: '500 × 920' })),
            h('div', { class: 'chat-overlay-preview' }, h('iframe', { src: '/chat/overlay?embed=1&demo=1', title: T('Предпросмотр чата на экране') })),
            h('a', { class: 'btn small', href: '/chat/overlay?demo=1', target: '_blank', rel: 'noopener', text: T('Открыть пример в окне') }))),
        su.chatOverlayLoader ? copyField(su.chatOverlayLoader, T('Путь скопирован')) : copyField(su.chatOverlayUrl, T('Адрес скопирован')),
        howTo(T('Как добавить'), h('div', null,
          h('ol', null,
            h('li', { text: T('В OBS в нужной сцене: «+» в «Источниках» → «Браузер». Название: «Чат».') }),
            h('li', { text: T('Поставьте галочку «Локальный файл» и выберите файл (путь можно вставить в строку «Имя файла»):') }),
            h('li', { text: T('Для колонки как в примере укажите ширину 500 и высоту 920. Нажмите «ОК» и разместите чат в сцене.') })),
          su.chatOverlayLoader ? h('div', { class: 'field', style: 'margin:0' }, h('label', { text: T('Или адрес (URL) — тогда запускайте бота раньше OBS:') }), copyField(su.chatOverlayUrl, T('Адрес скопирован'))) : null)),
      ]),
    ];
  }

  // ---------------- OBS / Streamlabs (2.0.0: все источники на одной странице) ----------------
  function srcCard(ic, title, req, stateId, desc, body) {
    return h('div', { class: 'src' }, h('div', { class: 'src-ic' }, icon(ic)),
      h('div', { class: 'src-h' }, h('h2', { text: title }), req ? h('span', { class: 'req', text: req }) : null, h('span', { class: 'badge', id: stateId })),
      h('div', { class: 'src-d' }, desc),
      h('div', { class: 'src-body' }, body));
  }
  function howTo(summary, content) { return h('details', { class: 'how' }, h('summary', null, icon('right'), summary), content); }

  /** Шаги добавления источника оповещений (2.0.0: из «Помощи» перенесены сюда). */
  function sourceSteps(ha) {
    // Файл-загрузчик: источник открывается всегда и ждёт бота, поэтому неважно, что запущено раньше.
    var fileStep = function (where) {
      return S.overlayLoader ? h('li', null, T('Поставьте галочку «Локальный файл» (Local file), нажмите «Обзор» (Browse) и выберите файл '), h('code', { text: S.overlayLoader }),
        T(' — путь можно вставить в строку «Имя файла». Так источник сам дождётся бота, даже если {0} запущен раньше. ', [where]))
        : h('li', null, 'URL: ', h('code', { text: S.overlayUrl }));
    };
    return ha === 'streamlabs' ? h('ol', null,
      h('li', { text: T('В Streamlabs Desktop: в блоке «Источники» (Sources) нажмите «+» → «Веб-источник» (Browser Source) → «Добавить источник». Название: «Alert Bot».') }),
      fileStep('Streamlabs'),
      h('li', { text: T('Ширина 1920, высота 1080 (источник растянется на весь экран; при другом разрешении он масштабируется сам).') }),
      h('li', { text: T('Включите «Управление аудио через Streamlabs Desktop» (Control audio via Streamlabs Desktop) — звук оповещений появится в «Микшере» и попадёт в эфир. Выключите «Отключать источник, когда не видим» — иначе оповещения ждут, пока сцена неактивна.') }),
      h('li', { text: T('Чтобы слышать оповещения в наушниках: «Микшер» → шестерёнка → «Дополнительные настройки звука» → у «Alert Bot» в столбце «Мониторинг звука» выберите «Мониторинг и вывод звука».') }),
      h('li', { text: T('Добавьте ОДИН источник. В других сценах: «+» → «Веб-источник» → «Добавить существующий источник» → «Alert Bot» — иначе звук будет двоиться.') }),
      h('li', { text: T('Нажмите «Проверить оповещение» на «Эфире». Звук играет сам, без кликов — как и в OBS.') }))
      : h('ol', null,
        h('li', { text: T('В OBS: «Источники» → «+» → «Браузер». Название: «Alert Bot».') }),
        fileStep('OBS'),
        h('li', { text: T('Ширина 1920, высота 1080 (источник растянется на весь экран; при другом разрешении он масштабируется сам).') }),
        h('li', { text: T('Включите «Управлять аудио через OBS». Выключите «Отключать источник, когда он не виден» — иначе оповещения ждут, пока сцена неактивна.') }),
        h('li', { text: T('Чтобы слышать оповещения в наушниках: «Расширенные свойства аудио» → «Мониторинг звука» → «Монитор и вывод».') }),
        h('li', { text: T('Добавьте ОДИН источник и используйте его во всех сценах через «Добавить существующий» — иначе звук будет двоиться.') }),
        h('li', { text: T('Нажмите «Проверить оповещение» на «Эфире».') }));
  }


  function renderObs() {
    var root = clear($('page-obs'));
    var cur = streamApp();
    var appSwitch = h('div', { class: 'tabs', style: 'margin:0', role: 'group', 'aria-label': T('Где идёт стрим') }, ['obs', 'streamlabs'].map(function (k) {
      return h('button', { class: cur === k ? 'active' : '', 'aria-pressed': cur === k ? 'true' : 'false', text: APPS[k].name, onclick: function () { saveSetting('streamApp', k).then(loadStats).then(renderObs); } });
    }));
    root.appendChild(pageHead('OBS / Streamlabs', T('Подключение, доки и источники на экране стрима. Зелёный значок — источник сейчас на связи с ботом.'), [appSwitch]));
    var obsTabs = [['setup', T('Подключение и доки')], ['sources', T('Источники на экране')]];
    if (!obsTabs.some(function (x) { return x[0] === TABS.obs; })) TABS.obs = 'setup';
    root.appendChild(pageTabs(obsTabs, TABS.obs, function (t) { TABS.obs = t; renderObs(); }));
    if (!ST) { root.appendChild(h('p', { class: 'muted', text: T('Загрузка…') })); loadStats().then(function () { if (page === 'obs') renderObs(); }); return; }
    var su = ST.setup;
    var st = S.status;
    var s = S.settings;
    var isSl = cur === 'streamlabs';
    var tab = TABS.obs;
    if (streamlabsDetected(st)) root.appendChild(h('div', { class: 'tips' }, switchToStreamlabsBox()));
    if (loaderTipNeeded(st)) root.appendChild(h('div', { class: 'tips' }, loaderTipBox()));

    if (tab === 'setup') {
      root.appendChild(h('div', { class: 'card' }, h('h2', { text: T('Программа для стрима') }),
        h('p', { class: 'hint', text: T('Оповещения, статистика, Студия, действия со сценами и моменты работают в обеих программах. Выбор влияет на способ подключения, запуск, резервную копию сцен и подсказки.') }),
        h('div', { class: 'form-grid' },
          isSl ? settingField(T('Путь к Streamlabs Desktop («Streamlabs OBS.exe» / «Streamlabs Desktop.exe»)'), 'streamlabsExePath', { hint: T('Оставьте пустым — бот сам найдёт программу в Program Files.') })
            : settingField(T('Путь к OBS (obs64.exe)'), 'obsExePath'),
          isSl ? settingField(T('Папка настроек Streamlabs (slobs-client)'), 'streamlabsConfigDir')
            : settingField(T('Папка настроек OBS'), 'obsConfigDir')),
        settingField(T('Запускать {0} при автозапуске бота', [appShort()]), 'launchObsWithBot', { type: 'check' }),
        h('div', { class: 'row', style: 'margin-top:12px' },
          btn('power', T('Запустить {0}', [appShort()]), { onclick: function () { act(post('/api/obs/launch')).then(function (r) { toast(r.already ? T('{0} уже запущен', [appName()]) : T('{0} запускается', [appName()]), 'ok'); }); } }),
          btn('download', T('Резервная копия сцен {0}', [appShort()]), { onclick: function () { act(post('/api/obs/backup')).then(function (r) { toast(T('Копия сохранена: {0}', [r.dir]), 'ok'); }); } }),
          btn('folder', T('Папка копий сцен {0}', [appShort()]), { class: 'ghost', onclick: function () { act(post('/api/open-folder', { which: 'backups' })); } }))));

      root.appendChild(isSl
        ? srcCard('layers', T('Подключение к Streamlabs Desktop'), T('для битрейта, кадров, Студии, действий и моментов'), 'st-ws',
            T('Битрейт, разрешение, потери кадров, микрофоны, сцены, действия и буфер повтора бот получает из Streamlabs Desktop. На этом компьютере подключение работает автоматически по локальному каналу — токен нужен только при подключении через WebSocket.'), [
              h('div', { class: 'form-grid' },
                streamlabsTokenField(su),
                settingField(T('Порт (0 — авто, обычно 59650)'), 'streamlabsWsPort', { type: 'number', min: 0, max: 65535 })),
              howTo(T('Как включить (если автоподключение не сработало)'), h('ol', null,
                h('li', { text: T('Откройте в Streamlabs Desktop: «Настройки» → «Удалённое управление» (Remote Control).') }),
                h('li', { text: T('Нажмите на QR-код и выберите «Показать подробности» (Show Details).') }),
                h('li', { text: T('Скопируйте API Token в поле выше и при необходимости укажите порт (по умолчанию 59650).') }))),
            ])
        : srcCard('layers', T('Подключение к OBS (WebSocket)'), T('для битрейта, кадров, Студии и точного времени'), 'st-ws',
            T('Битрейт, разрешение, потери кадров, сцены и микшер бот берёт прямо из OBS — через встроенный сервер WebSocket.'), [
              h('div', { class: 'form-grid' },
                obsPasswordField(su),
                settingField(T('Порт (0 — как в OBS)'), 'obsWsPort', { type: 'number', min: 0, max: 65535 })),
              howTo(T('Как включить'), h('ol', null,
                h('li', { text: T('В OBS: меню «Сервис» → «Настройки сервера WebSocket».') }),
                h('li', { text: T('Поставьте галочку «Включить сервер WebSocket» и нажмите «Применить».') }),
                h('li', { text: su.obs.fileFound ? T('Пароль вводить не нужно — бот прочитает его из настроек OBS сам.') : T('Нажмите «Показать сведения о подключении», скопируйте пароль и вставьте выше.') }))),
            ]));

      root.appendChild(h('h3', { class: 'obs-group', text: isSl ? T('Доки в Streamlabs Desktop') : T('Доки в OBS') }));
      var dockFile = fileUrl(su.dockLoader);
      root.appendChild(srcCard('dock', T('Док статистики'), T('по желанию'), 'st-dock', T('Окно рядом со «Сценами»: время эфира, зрители, чат, очередь, проверка текста, счётчики, метки.'), [
        isSl ? copyField(su.dockUrl, T('Адрес скопирован'), h('a', { class: 'btn', href: '/stats/dock', target: '_blank', text: T('Открыть') }))
          : (dockFile ? copyField(dockFile, T('Адрес скопирован')) : copyField(su.dockUrl, T('Адрес скопирован'))),
        howTo(T('Как добавить'), h('div', null,
          isSl ? h('ol', null,
            h('li', { text: T('В Streamlabs Desktop: слева «Editor» → «Layout Editor».') }),
            h('li', { text: T('Перетащите элемент «Website» в свободное место, вставьте адрес выше и нажмите «Save Changes».') }),
            h('li', { text: T('Значок ⚙ в доке — какие плитки и разделы показывать и за какими микрофонами следить.') }))
          : h('ol', null,
            h('li', { text: T('В OBS откройте меню «Док-панели» → «Пользовательские док-панели браузера…».') }),
            h('li', { text: T('В пустой строке: имя — «Статистика», адрес — скопируйте сюда:') }),
            h('li', { text: T('Нажмите «Применить». Появится окно — перетащите его к краю OBS, рядом с «Микшером» или «Сценами».') }),
            h('li', { text: T('Значок ⚙ в доке — какие плитки и разделы показывать и за какими микрофонами следить.') })),
          !isSl ? h('p', { class: 'small' }, h('b', { text: T('Streamlabs Desktop:') + ' ' }),
            T('слева «Editor» → «Layout Editor» → перетащите элемент «Website» в свободное место, вставьте адрес ниже и нажмите «Save Changes».')) : null,
          !isSl ? h('div', { class: 'field', style: 'margin:0' }, h('label', { text: T('Если адрес файла не открывается — используйте этот (тогда запускайте бота раньше OBS):') }),
            copyField(su.dockUrl, T('Адрес скопирован'), h('a', { class: 'btn', href: '/stats/dock', target: '_blank', text: T('Открыть') }))) : null)),
        howTo(T('Предпросмотр док-панели'), h('iframe', { class: 'stats-dock-frame', src: '/stats/dock?embed=1', title: T('Предпросмотр док-панели') })),
      ]));
      if (moduleOn('multichat')) root.appendChild(chatObsCards(su)[0]);
    } else {
      // 1. Оповещения
      root.appendChild(srcCard('bolt', T('Оповещения'), T('обязательно'), 'st-alerts', T('Показывает звук, видео, события Twitch и подписи наград поверх стрима.'), [
        S.overlayLoader ? h('div', { class: 'field' }, h('label', { text: T('Файл для источника — рекомендуется') }),
          copyField(S.overlayLoader, T('Путь скопирован'), btn('folder', T('Папка'), { onclick: function () { act(post('/api/open-folder', { which: 'data' })); } })),
          h('div', { class: 'hint', text: T('В свойствах источника «Браузер» поставьте галочку «Локальный файл» и выберите этот файл. Тогда неважно, что запущено раньше — {0} или бот: источник дождётся бота и подключится сам.', [appShort()]) })) : null,
        howTo(T('Как добавить'), h('div', null, sourceSteps(cur),
          S.overlayLoader ? h('p', { class: 'small muted', style: 'margin:0 0 6px', text: T('Источник уже добавлен по адресу? Откройте его свойства, поставьте «Локальный файл», выберите файл выше и нажмите «ОК» — остальное менять не нужно.') }) : null,
          h('p', { class: 'small muted', style: 'margin:0', text: T('Не держите источник одновременно в OBS и в Streamlabs: если обе программы открыты, оповещение прозвучит дважды.') }))),
        howTo(S.overlayLoader ? T('Или адрес (URL) — тогда запускайте бота раньше {0}', [appShort()]) : T('Адрес для Browser Source (OBS Studio или Streamlabs Desktop)'),
          copyField(S.overlayUrl, T('Адрес скопирован'), h('a', { class: 'btn', href: '/overlay', target: '_blank', text: T('Открыть') }))),
      ]));

      // 2. Статистика на экране (без обычных галочек — чипы-переключатели)
      var chosen = String(s.statsOverlayFields || '').split(',').filter(Boolean);
      var checks = h('div', { class: 'chips' }, OVERLAY_FIELDS.map(function (f) {
        var on = chosen.indexOf(f[0]) >= 0;
        var b = h('button', { type: 'button', class: 'pill-toggle' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false' },
          h('span', { class: 'pt-dot', 'aria-hidden': 'true' }), T(f[1]));
        b.addEventListener('click', function () {
          var isOn = chosen.indexOf(f[0]) >= 0;
          var next = OVERLAY_FIELDS.map(function (x) { return x[0]; }).filter(function (id) {
            return id === f[0] ? !isOn : chosen.indexOf(id) >= 0;
          });
          chosen = next;
          b.classList.toggle('on', !isOn);
          b.setAttribute('aria-pressed', !isOn ? 'true' : 'false');
          saveSetting('statsOverlayFields', next.join(','));
        });
        return b;
      }));
      root.appendChild(srcCard('chart', T('Статистика на экране'), T('по желанию'), 'st-overlay', T('Зрители увидят выбранные показатели поверх стрима. Изменения применяются сразу — источник в {0} трогать не нужно.', [appShort()]), [
        h('div', { class: 'stats-overlay-preview' }, h('iframe', { src: '/stats/overlay?preview=1', title: T('Предпросмотр экрана статистики') })),
        howTo(T('Что показывать и как'), h('div', null, checks,
          h('div', { class: 'form-grid' },
            settingField(T('Расположение'), 'statsOverlayLayout', { type: 'select', options: [['row', T('В строку')], ['column', T('В столбик')]] }),
            settingField(T('Стиль'), 'statsOverlayStyle', { type: 'select', options: [['dark', T('Тёмный')], ['light', T('Светлый')], ['clear', T('Без фона')], ['twitch', T('Фиолетовый')]] }),
            settingField(T('Размер, %'), 'statsOverlayScale', { type: 'number', min: 50, max: 300 })),
          settingField(T('Подписи под числами'), 'statsOverlayLabels', { type: 'check' }))),
        su.overlayLoader ? copyField(su.overlayLoader, T('Путь скопирован')) : copyField(su.overlayUrl, T('Адрес скопирован')),
        howTo(T('Как добавить'), h('div', null,
          h('ol', null,
            h('li', { text: isSl ? T('В Streamlabs Desktop в нужной сцене: «+» в «Источниках» → «Веб-источник» (Browser Source). Название: «Статистика».') : T('В OBS в нужной сцене: «+» в «Источниках» → «Браузер». Название: «Статистика».') }),
            h('li', { text: T('Поставьте галочку «Локальный файл» и выберите файл (путь можно вставить в строку «Имя файла»):') }),
            h('li', { text: T('Ширина 1920, высота 300 (для столбика — 400 × 800). Нажмите «ОК» и перетащите источник куда удобно.') })),
          su.overlayLoader ? h('div', { class: 'field', style: 'margin:0' }, h('label', { text: T('Или адрес (URL) — тогда запускайте бота раньше {0}:', [appShort()]) }), copyField(su.overlayUrl, T('Адрес скопирован'))) : null)),
      ]));

      // 3. Счётчики на экране
      if (moduleOn('counters')) root.appendChild(srcCard('hash', T('Счётчики на экране'), T('по желанию'), 'st-counter',
        h('span', null, T('Числа «Смерти», «Победы» и другие. Сами счётчики, их стиль и размер — в разделе '), goLink(T('«Стрим» → «Счётчики»'), 'stream', 'counters'), '.'), [
          su.counterLoader ? copyField(su.counterLoader, T('Путь скопирован')) : copyField(su.counterUrl, T('Адрес скопирован')),
          howTo(T('Как добавить'), h('ol', null,
            h('li', { text: isSl ? T('В Streamlabs Desktop в нужной сцене: «+» в «Источниках» → «Веб-источник» (Browser Source). Название: «Счётчики».') : T('В OBS в нужной сцене: «+» в «Источниках» → «Браузер». Название: «Счётчики».') }),
            h('li', { text: T('Поставьте галочку «Локальный файл» и выберите файл (путь можно вставить в строку «Имя файла»):') }),
            h('li', { text: T('Ширина 600, высота 400. Нажмите «ОК» и перетащите источник куда удобно. Счётчики без галочки «на экране» видны только в доке.') }))),
        ]));

      // 4. Чат на экране
      if (moduleOn('multichat')) root.appendChild(chatObsCards(su)[1]);
    }

    renderObsStates();
    startStatsPolling();
  }

  /** Метки «на связи» у источников (обновляются при каждом опросе статистики и смене состояния бота). */
  function renderObsStates() {
    if (page !== 'obs' || !ST) return;
    var set = function (id, v) { var el = $(id); if (!el) return; el.className = 'badge ' + (v.cls || ''); el.textContent = v.text; el.title = v.detail || ''; };
    var ov = overlayView(S.status);
    set('st-alerts', { cls: ov.cls, text: ov.text, detail: ov.detail });
    var src = ST.setup.sources || {};
    var appLabel = function (a) { return a === 'streamlabs' ? 'Streamlabs' : a === 'obs' ? 'OBS' : T('браузер'); };
    [['st-dock', 'dock'], ['st-overlay', 'overlay'], ['st-counter', 'counter'], ['st-chatdock', 'chatDock'], ['st-chatoverlay', 'chatOverlay']].forEach(function (x) {
      var v = src[x[1]];
      set(x[0], v && v.count ? { cls: 'ok', text: T('На связи · {0}', [appLabel(v.app)]) } : { cls: '', text: T('Не открыт') });
    });
    set('st-ws', obsStateView());
  }

  // ---------------- Счётчики (1.9.0) ----------------
  function renderCountersCard() {
    var card = $('counters-card');
    if (!card || !ST) return;
    api('GET', '/api/counters').then(function (r) {
      // Пока вводят название — не перерисовываем (иначе курсор пропадёт).
      if (card.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type === 'text') return;
      clear(card);
      var upd = function (id, patch) { return act(post('/api/counters/' + encodeURIComponent(id), patch)); };
      card.appendChild(h('h2', { text: T('Счётчики на экране (+1 / −1 в доке)') }));
      card.appendChild(h('p', { class: 'small muted', text: T('Например, «Смерти», «Победы» или «Сколько раз сказал “короче”». Кнопки + и − — в доке OBS, число сразу меняется на экране стрима.') }));
      var list = h('div', { class: 'counters-edit' });
      r.counters.forEach(function (c) {
        var name = h('input', { type: 'text', value: c.name, maxlength: 30, 'aria-label': T('Название') });
        name.addEventListener('change', function () { upd(c.id, { name: name.value }); });
        var val = h('input', { type: 'number', value: c.value, class: 'counter-value', 'aria-label': T('Значение') });
        val.addEventListener('change', function () { upd(c.id, { value: Number(val.value) }); });
        var show = toggle(!!c.show, function (v) { upd(c.id, { show: v }); }, T('на экране'));
        list.appendChild(h('div', { class: 'counter-row' }, name,
          h('button', { class: 'small sq', text: '−', onclick: function () { upd(c.id, { delta: -1 }); } }), val,
          h('button', { class: 'small sq', text: '+', onclick: function () { upd(c.id, { delta: 1 }); } }),
          h('button', { class: 'small ghost', text: T('Сбросить'), onclick: function () { if (confirm(T('Обнулить счётчик «{0}»?', [c.name]))) upd(c.id, { value: 0 }); } }),
          h('label', { class: 'check small' }, show, T('на экране')),
          h('button', { class: 'small ghost sq', title: T('Удалить'), 'aria-label': T('Удалить'), onclick: function () { if (confirm(T('Удалить счётчик «{0}»?', [c.name]))) act(post('/api/counters/' + encodeURIComponent(c.id) + '/delete')); } }, icon('trash'))));
      });
      if (!r.counters.length) list.appendChild(h('div', { class: 'empty', text: T('Счётчиков пока нет.') }));
      card.appendChild(list);
      var newName = h('input', { type: 'text', maxlength: 30, placeholder: T('Название, например «Смерти»') });
      var add = function () { if (!newName.value.trim()) return; act(post('/api/counters', { name: newName.value })).then(function () { newName.value = ''; renderCountersCard(); }); };
      newName.addEventListener('keydown', function (e) { if (e.key === 'Enter') add(); });
      card.appendChild(h('div', { class: 'copy-field', style: 'margin:12px 0 16px' }, newName, btn('plus', T('Добавить счётчик'), { class: 'primary', onclick: add })));
      card.appendChild(h('div', { class: 'form-grid' },
        settingField(T('Стиль'), 'counterStyle', { type: 'select', options: [['dark', T('Тёмный')], ['light', T('Светлый')], ['clear', T('Без фона')], ['twitch', T('Фиолетовый')]] }),
        settingField(T('Размер, %'), 'counterScale', { type: 'number', min: 50, max: 300 })));
      card.appendChild(h('div', { class: 'stats-overlay-preview' }, h('iframe', { src: '/stats/counter?preview=1', title: T('Предпросмотр счётчиков') })));
      card.appendChild(h('p', { class: 'small', style: 'margin:0' }, goLink(T('Как добавить счётчики на экран стрима →'), 'obs')));
    }, function () { /* нет связи */ });
  }

  // ---------------- Итоги в Telegram (1.9.0) ----------------
  function telegramCard() {
    var s = S.settings;
    var token = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: s.telegramToken ? T('сохранён ({0}) — вставьте новый, чтобы заменить', [s.telegramToken]) : T('вставьте токен от @BotFather') });
    token.addEventListener('change', function () { if (token.value.trim()) saveSetting('telegramToken', token.value.trim()).then(function () { token.value = ''; load(); }); });
    var chats = h('div');
    var find = function () {
      act(post('/api/telegram/chats')).then(function (r) {
        clear(chats);
        if (!r.chats.length) { toast(T('Чатов не найдено: напишите своему боту любое сообщение в Telegram и нажмите «Найти чат» ещё раз.'), 'bad'); return; }
        if (r.chats.length === 1) { saveSetting('telegramChatId', r.chats[0].id).then(load); return; }
        var sel = h('select', null, h('option', { value: '', text: T('— выберите чат —') }), r.chats.map(function (c) { return h('option', { value: c.id, text: c.title + ' (' + c.type + ')' }); }));
        sel.addEventListener('change', function () { if (sel.value) saveSetting('telegramChatId', sel.value).then(load); });
        chats.appendChild(h('div', { class: 'field' }, h('label', { text: T('Найдено несколько чатов — выберите, куда присылать итоги:') }), sel));
      });
    };
    return [h('div', { class: 'card' }, h('h2', { text: T('Бот Telegram') }),
      h('p', { class: 'small muted', text: T('Один бот для итогов стрима и для помощника на телефоне. Токен хранится только на этом компьютере.') }),
      h('ol', { class: 'small' },
        h('li', null, T('В Telegram откройте '), h('a', { href: 'https://t.me/BotFather', target: '_blank', rel: 'noopener noreferrer', text: '@BotFather' }), T(', отправьте /newbot и придумайте имя боту. BotFather пришлёт токен — длинную строку вида 123456789:AAH…')),
        h('li', { text: T('Вставьте токен сюда:') })),
      h('div', { class: 'field' }, h('div', { class: 'copy-field' }, token,
        s.telegramToken ? h('button', { class: 'danger', text: T('Удалить'), onclick: function () { if (confirm(T('Удалить токен бота Telegram? Итоги перестанут приходить.'))) saveSetting('telegramToken', '').then(load); } }) : null)),
      h('ol', { class: 'small', start: '3' },
        h('li', { text: T('Откройте своего бота в Telegram, нажмите «Запустить» и напишите ему что угодно. Для канала — добавьте бота в администраторы и опубликуйте в канале любой пост.') }),
        h('li', { text: T('Нажмите «Найти чат» — бот найдёт чат сам.') })),
      h('div', { class: 'row' },
        h('button', { text: T('Найти чат'), disabled: !s.telegramToken, onclick: find }),
        h('span', { class: 'small ' + (s.telegramChatId ? 'tg-ok' : 'muted'), text: s.telegramChatId ? '✓ ' + T('Чат выбран: {0}', [s.telegramChatId]) : T('Чат не выбран') })),
      chats),
      h('div', { class: 'card' }, h('h2', { text: T('Итоги стрима в Telegram') }),
      h('p', { class: 'small muted', text: T('После каждого стрима бот пришлёт в Telegram сводку: время эфира, зрители, новые фолловеры и подписки, рейды, кто впервые был в чате, топ наград. Если эфир прервался ненадолго и продолжился, сообщение обновится.') }),
      moduleOn('telegram') ? settingField(T('Присылать итоги после каждого стрима'), 'telegramEnabled', { type: 'check', hint: T('Итоги считаются, пока открыт док OBS (или страница «Стрим»).') })
        : h('div', { class: 'infobox' }, T('Итоги стрима выключены в «Модулях». Токен и чат сохранены.')),
      moduleOn('telegram') ? h('button', { class: 'primary', disabled: !s.telegramToken || !s.telegramChatId, text: T('Отправить проверку'), onclick: function () {
        act(post('/api/telegram/test')).then(function (r) { toast(r.withSummary ? T('Отправлено: проверка и итоги прошлого стрима') : T('Проверка отправлена — посмотрите в Telegram'), 'ok'); });
      } }) : null)];
  }

  function renderLog() {
    var root = clear($('page-log'));
    root.appendChild(pageHead(T('Журнал'), T('Что происходило с ботом: награды, подключения, ошибки.'),
      [btn('folder', T('Открыть папку логов'), { class: 'ghost', onclick: function () { act(post('/api/open-folder', { which: 'logs' })); } })]));
    root.appendChild(pageTabs([['events', T('События')], ['redemptions', T('Активации наград')], ['tech', T('Технический лог')]], TABS.log,
      function (t) { TABS.log = t; renderLog(); }));
    var logTab = TABS.log;
    if (logTab === 'events') {
      var tb = h('tbody');
      S.events.forEach(function (e) { tb.appendChild(h('tr', null, h('td', { class: 'muted mono', style: 'white-space:nowrap', text: fmtDateTime(e.ts) }), h('td', null, levelBadge(e.level)), h('td', { text: e.message }))); });
      root.appendChild(h('div', { class: 'card' }, S.events.length ? h('div', { class: 'table-wrap' }, h('table', null, tb)) : h('div', { class: 'empty', text: T('Пусто') })));
    } else if (logTab === 'redemptions') {
      root.appendChild(renderRedemptionsCard());
    } else {
      var box = h('div', { class: 'log-lines', text: T('Загрузка…') });
      root.appendChild(h('div', { class: 'card' }, h('h2', { text: T('Технический лог (сегодня)') }), box));
      api('GET', '/api/logs').then(function (r) {
        clear(box);
        r.lines.forEach(function (l) {
          box.appendChild(h('div', { class: /\[ERROR\]/.test(l) ? 'lvl-error' : /\[WARN\]/.test(l) ? 'lvl-warn' : '', text: l }));
        });
        box.scrollTop = box.scrollHeight;
      });
    }
  }

  // ---------------- Помощь ----------------
  function helpSection(n, title, body, open) {
    return h('details', { class: 'acc', open: !!open }, h('summary', null, h('span', { class: 'n', text: String(n) }), title, icon('chev', 'chev')), h('div', { class: 'acc-b' }, body));
  }


  function renderHelp() {
    var root = clear($('page-help'));
    root.appendChild(pageHead(T('Помощь'), T('Пошаговые инструкции. Нажмите на пункт, чтобы раскрыть.')));
    root.appendChild(h('p', { class: 'hint', style: 'margin:-8px 0 14px' }, setupAgainLink()));
    root.appendChild(helpSection(1, T('Приложение Twitch (один раз)'),
      h('ol', null,
        h('li', null, T('Откройте '), h('a', { href: 'https://dev.twitch.tv/console/apps/create', target: '_blank', rel: 'noopener noreferrer', text: 'dev.twitch.tv/console/apps/create' }), T(' и войдите своим аккаунтом Twitch.')),
        h('li', { text: T('Название — любое, например «My Alert Bot <ваш ник>».') }),
        h('li', { text: T('OAuth Redirect URL: http://localhost (бот его не использует, но поле обязательное).') }),
        h('li', { text: T('Категория: Broadcaster Suite. Тип клиента: «Общедоступный» (Public).') }),
        h('li', { text: T('Нажмите «Создать», затем «Управление» и скопируйте Client ID (секрет клиента НЕ нужен).') }),
        h('li', { text: T('Вставьте Client ID в «Настройки → Twitch» и нажмите «Войти через Twitch».') })), S.status.auth.status !== 'ok'));
    root.appendChild(helpSection(2, T('Источник в программе для стрима'),
      h('p', null, T('Пошаговые инструкции для OBS Studio и Streamlabs Desktop, пути к файлам и состояние каждого источника — на странице '), goLink('OBS / Streamlabs', 'obs'), '.')));
    root.appendChild(helpSection(3, T('Как добавить новую награду'), [
      h('ol', null,
        h('li', null, h('b', { text: T('Подготовьте файлы. ') }), T('Раздел «Медиатека» → перетащите звук (MP3, WAV, OGG, M4A) и, если нужно, видео (MP4 H.264 или WebM), GIF или картинку. Бот проверит каждый файл.')),
        h('li', null, h('b', { text: T('Создайте награду. ') }), T('Раздел «Награды» → «Новая награда в Twitch» → название (до 45 символов), стоимость в баллах и перезарядку в секундах → подтвердите. Награда сразу появится у зрителей — если файлы ещё не готовы, раскройте её и нажмите «Поставить на паузу в Twitch».')),
        h('li', null, h('b', { text: T('Назначьте файлы. ') }), T('Нажмите на награду, чтобы раскрыть настройки, и выберите «Звук (основной файл)» и при желании «Видео / GIF / картинка». Для ролика на зелёном фоне поставьте галочку «Убрать зелёный фон».')),
        h('li', null, h('b', { text: T('Выберите режим. ') }), T('«С видео» — показывается видео со своим звуком; «Только звук» — играет только звук. Здесь же громкость, длительность (0 — до конца файла), задержка и антиспам.')),
        h('li', null, h('b', { text: T('Включите. ') }), T('Переключатель «Включена» в строке награды.')),
        h('li', null, h('b', { text: T('Проверьте. ') }), T('Кнопка «Проверить» проигрывает оповещение в OBS или Streamlabs без списания баллов. Учтите: во время эфира тест видят и слышат зрители.')),
        h('li', null, h('b', { text: T('Значок (по желанию). ') }), T('Twitch не даёт ботам загружать картинки — значок ставится вручную: '), h('a', { href: 'https://dashboard.twitch.tv', target: '_blank', rel: 'noopener noreferrer', text: T('панель автора Twitch') }), T(' → «Награды для зрителей» → «Баллы канала» → «Управление наградами» → награда → «Изображение награды». Нужен PNG 112×112 с прозрачным фоном, не больше ~25 КБ.'))),
      h('div', { class: 'infobox', style: 'margin-top:8px' },
        h('p', { style: 'margin:0 0 6px' }, h('b', { text: T('Награда создана на сайте Twitch, а не в боте? ') }), T('Нажмите «Обновить из Twitch» — бот увидит её и сможет проигрывать. Но менять её из панели и возвращать зрителям баллы при сбое он не сможет: для этого нажмите у неё «Создать свою копию в Twitch…», удалите оригинал на сайте Twitch, затем у копии — «Переименовать…» и «Снять с паузы в Twitch».')),
        h('p', { style: 'margin:0' }, h('b', { text: T('Временно убрать видео у всех наград ') }), T('(например, на игровой сцене): «Эфир» → плитка «Видео».')))]));
    root.appendChild(helpSection(4, T('Мемы и звуки из интернета'), [
      h('ol', null,
        h('li', null, h('b', { text: T('Ключи (один раз). ') }), 'Klipy — ', h('a', { href: 'https://partner.klipy.com', target: '_blank', rel: 'noopener noreferrer', text: 'partner.klipy.com' }), ' → API Keys; Freesound — ',
          h('a', { href: 'https://freesound.org/apiv2/apply', target: '_blank', rel: 'noopener noreferrer', text: 'freesound.org/apiv2/apply' }), T('. Вставьте их в «Настройки» → «Ключи сервисов».')),
        h('li', null, h('b', { text: T('Найдите. ') }), T('«Медиатека» → «Найти в интернете» → Klipy (клипы со звуком, GIF, стикеры) или Freesound (звуки). Лучше искать по-английски.')),
        h('li', null, h('b', { text: T('Добавьте. ') }), T('«＋ В медиатеку», затем «▶ В {0}» для проверки или «＋ Награда» — бот создаст награду в Twitch с этим файлом.', [appShort()])),
        h('li', null, h('b', { text: T('Запасной звук. ') }), T('Мемы Klipy не скачиваются (правила Klipy) — они загружаются с сервера Klipy во время показа. Выберите награде «Звук (основной файл)»: он сыграет, если Klipy или интернет недоступны.'))),
      h('p', { class: 'small muted', style: 'margin:0', text: T('Звуки Freesound скачиваются и работают без интернета; автора звуков с лицензией CC BY нужно указывать (например, в описании канала) — он записан у файла в «Медиатеке».') })]));
    root.appendChild(helpSection(5, T('Чат-бот, команды, таймеры и автомодерация'),
      h('ol', null,
        h('li', { text: T('Свои команды и таймеры: «Чат» → «Свои команды и таймеры» — добавляйте команды (!тг, !пк…), синонимы, откаты и таймеры, которые срабатывают только в эфире.') }),
        h('li', { text: T('Отдельный аккаунт бота: «Чат» → «Площадки» → «Аккаунт бота Twitch». Выдайте боту /mod на канале — тогда ответы и автомодерация пойдут от его имени.') }),
        h('li', { text: T('Автомодерация: «Чат» → «Модерация» — чёрный список запрещённых слов, фильтр ссылок с !permit, КАПС, смайлики и повторы. Встроенная проверка фразы помогает сразу протестировать правила.') }),
        h('li', { text: T('Перевод чата: включается в «Чат» → «Площадки» и работает локально без интернета; переводы видны в доке и на телефоне, а публикация в общий чат Twitch включается отдельно.') }))));
      root.appendChild(helpSection(6, T('Переход с TriggerFyre'), [
      h('p', { class: 'muted', style: 'margin-top:0' }, T('Полная инструкция с таблицей настроек: '),
        h('a', { href: 'https://github.com/darkspiteman/twitch-points-alert-bot/blob/main/docs/MIGRATION-TRIGGERFYRE.md', target: '_blank', rel: 'noopener noreferrer', text: T('docs/MIGRATION-TRIGGERFYRE.md на GitHub') }),
        T(' (этот же файл есть в папке программы: docs\\MIGRATION-TRIGGERFYRE.md).')),
      h('ol', null,
        h('li', null, h('b', { text: T('Наблюдение. ') }), T('«Пульт» → плитка «Режим» → выключите. Пока TriggerFyre работает, бот только записывает активации и ничего не проигрывает.')),
        h('li', null, h('b', { text: T('Перепишите триггеры. ') }), T('В TriggerFyre для каждого триггера запишите Reward name, файл, громкость, длительность, задержку и кулдаун (удобно сделать скриншоты).')),
        h('li', null, h('b', { text: T('Сохраните файлы. ') }), T('Возьмите исходные картинки, видео и звуки или сохраните их со страницы TriggerFyre (правой кнопкой → «Сохранить как…»).')),
        h('li', null, h('b', { text: T('Загрузите и привяжите. ') }), T('«Медиатека» → перетащите файлы. «Награды» → «Обновить из Twitch»: награды TriggerFyre появятся с меткой «Другое приложение» — это нормально. Назначьте файлы, громкость, длительность, задержку, антиспам и включите переключатель «Включена».')),
        h('li', null, h('b', { text: T('Положение и размер. ') }), T('«Оповещения» → «Экран и громкость» — они общие для всех наград.')),
        h('li', null, h('b', { text: T('Проверьте. ') }), T('Вне эфира нажмите «Тест» у каждой награды. Проведите один стрим в режиме наблюдения и убедитесь, что все активации есть в «Журнал» → «Активации наград».')),
        h('li', null, h('b', { text: T('Переключитесь. ') }), T('В {0} скройте (значок глаза) источник TriggerFyre во всех сценах, затем в боте включите плитку «Режим» на Пульте. Откат: снова выключить «Режим» и показать источник TriggerFyre.', [appShort()])),
        h('li', null, h('b', { text: T('Отключите TriggerFyre ') }), T('(после 2–3 удачных стримов): удалите его источник из {0} и отключите доступ в twitch.tv → «Настройки» → «Подключения».', [appShort()]))),
      h('div', { class: 'infobox', style: 'margin-top:8px' },
        h('p', { style: 'margin:0' }, h('b', { text: T('Чего нет в боте: ') }), T('случайного выбора файла и «% шанса», лимита срабатываний, своего положения для каждой награды.')))]));
    root.appendChild(helpSection(7, T('Студия (OBS Studio и Streamlabs Desktop)'), [
      h('p', { style: 'margin-top:0' }, T('В разделе '), goLink(T('«Стрим» → «Студия»'), 'stream', 'now'), T(' собраны превью (или подсказка по виртуальной камере для Streamlabs), сцены, источники, микшер активной сцены, кнопки эфира/записи/повтора, очередь оповещений, мультичат, лента событий и виджет пульта (счётчики, действия, итоги прошлого стрима).')),
      h('p', { class: 'small muted', style: 'margin:0' }, T('Блоки можно переставлять и менять по размеру — нажмите значок замка в шапке Студии, чтобы разблокировать раскладку. В Streamlabs Desktop живое превью недоступно через API программы, поэтому используйте «Виртуальную веб-камеру» Streamlabs (60 к/с).'))]));
    root.appendChild(helpSection(8, T('События Twitch, чат-бот и выбор мема'), [
      h('ul', { class: 'small' },
        h('li', null, h('b', { text: T('События Twitch: ') }), T('фолловеры, подписки, подарки, рейды и битсы — в разделе '), goLink(T('«Оповещения» → «События Twitch»'), 'alerts', 'events'), T('. Доступны стили «Неон» и «Чистый текст», короткие звуковые джинглы и повтор любого события во вкладке «Канал Twitch».')),
        h('li', null, h('b', { text: T('Чат-бот и модерация: ') }), T('свои команды, таймеры, фильтры спама/ссылок/слов, отдельный аккаунт бота и объявление о начале стрима — в разделе '), goLink(T('«Чат»'), 'chat', 'bot'), T('.')),
        h('li', null, h('b', { text: T('Выбор мема зрителями: ') }), T('создайте награду кнопкой «＋ Выбор мема» в разделе '), goLink(T('«Оповещения» → «Награды»'), 'alerts', 'rewards'), T(' и отметьте файлы кнопкой «В каталог» в «Медиатеке». Зрители смогут выбирать по номеру #N, названию или поиску на Klipy; список номеров подскажет команда !мемы.')))]));
  }


  function loadRemote() {
    return api('GET', '/api/remote').then(function (r) { R = r; if (page === 'remote') renderRemote(); }, function (e) { toast(e.message, 'bad'); });
  }
  function remoteSet(r) { R = r; if (page === 'remote') renderRemote(); }
  /** «был 5 мин назад» для устройств и помощников. */
  function remoteAgo(ts) {
    if (!ts) return T('ещё не подключался');
    var s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return T('был {0} с назад', [s]);
    if (s < 3600) return T('был {0} мин назад', [Math.round(s / 60)]);
    if (s < 86400) return T('был {0} ч назад', [Math.round(s / 3600)]);
    return T('был {0} дн назад', [Math.round(s / 86400)]);
  }

  /** QR-код ссылки на <canvas>: рисуется здесь же (vendor/qrcodegen.js), ссылка никуда не отправляется. */
  function qrCanvas(text, big) {
    var cv = h('canvas', { class: big ? 'qr qr-big' : 'qr', role: 'img', 'aria-label': T('QR-код для входа в пульт') });
    try {
      var q = window.qrcodegen.encodeText(text, 'M');
      // Крупно и целыми пикселями на модуль: мелкий код телефон с экрана не читает (проверено 23.11).
      var border = 4, n = q.size, scale = Math.max(6, Math.floor((big ? 640 : 320) / (n + border * 2)));
      cv.width = cv.height = (n + border * 2) * scale;
      var c = cv.getContext('2d');
      c.fillStyle = '#ffffff'; c.fillRect(0, 0, cv.width, cv.height);
      c.fillStyle = '#000000';
      for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) if (q.getModule(x, y)) c.fillRect((x + border) * scale, (y + border) * scale, scale, scale);
    } catch (e) {
      return h('p', { class: 'small warn-text', text: T('Не удалось нарисовать QR-код. Скопируйте ссылку.') });
    }
    return cv;
  }
  function copyToClipboard(value, done) {
    (navigator.clipboard ? navigator.clipboard.writeText(value) : Promise.reject()).then(function () { toast(done, 'ok'); }, function () {
      var ta = h('textarea', { readonly: true, style: 'position:fixed;opacity:0', value: value });
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast(done, 'ok'); } catch (e) { toast(T('Не удалось скопировать'), 'bad'); }
      ta.remove();
    });
  }
  /** Ссылка с замазанным секретом (полная — только в буфере и в QR). */
  function maskedLink(url) { return url.replace(/#t=.*$/, '') + '#' + T('[секрет]'); }

  function remoteMakeLink() {
    if (remoteBusy) return;
    remoteBusy = true;
    act(post('/api/remote/link', { role: 'owner' })).then(function (r) {
      remoteBusy = false;
      ownerLink = r.url;
      loadRemote();
    }, function () { remoteBusy = false; });
  }
  function qrBlock() {
    var url = ownerLink;
    var hasOwner = !!(R && R.devices.some(function (d) { return d.role === 'owner'; }));
    if (!url) {
      return h('div', { class: 'remote-qrwrap' },
        h('div', { class: 'remote-qrempty' }, icon('phone'), h('span', { class: 'small muted', text: hasOwner ? T('Ссылка показывается один раз. Нажмите «Новая ссылка», чтобы получить QR-код снова.') : T('Нажмите кнопку, чтобы получить QR-код.') })),
        h('div', { class: 'row' }, h('button', { class: 'primary', text: hasOwner ? T('Новая ссылка') : T('Показать QR-код'),
          onclick: function () {
            if (hasOwner && !confirm(T('Сделать новую ссылку? Старая ссылка (и телефон, открытый по ней) перестанет работать.'))) return;
            remoteMakeLink();
          } })));
    }
    return h('div', { class: 'remote-qrwrap' },
      h('div', { class: 'remote-qrrow' },
        h('div', { class: 'remote-qrcol' },
          qrCanvas(url),
          btn('search', T('Показать крупно'), { onclick: function () {
            modal(T('Наведите камеру телефона'), qrCanvas(url, true), [h('button', { class: 'primary', text: T('Закрыть'), onclick: closeModal })]);
          } })),
        h('div', { class: 'remote-qrside' },
          h('b', { text: T('Наведите камеру телефона') }),
          h('p', { class: 'hint', text: T('Телефон должен быть в той же домашней сети, что и компьютер (компьютер может быть на проводе). Гостевой Wi-Fi не подойдёт.') }),
          h('span', { class: 'mono small muted remote-url', text: maskedLink(url) }),
          h('div', { class: 'row' },
            btn('copy', T('Скопировать ссылку'), { onclick: function () { copyToClipboard(url, T('Ссылка скопирована')); } }),
            h('button', { class: 'danger', text: T('Новая ссылка'), onclick: function () {
              if (confirm(T('Сделать новую ссылку? Старая ссылка (и телефон, открытый по ней) перестанет работать.'))) remoteMakeLink();
            } })),
          h('p', { class: 'hint', text: T('«Новая ссылка» — старая сразу перестаёт работать.') }))));
  }

  function remoteWifiCard() {
    var L = R.listener, on = R.wifiOn;
    var tag = on ? (L.running ? h('span', { class: 'badge ok', text: T('включён') }) : h('span', { class: 'badge bad', text: T('не запущен') })) : h('span', { class: 'badge', text: T('выключен') });
    var kids = [h('div', { class: 'card-head' }, h('h2', null, T('По Wi-Fi'), tag))];
    kids.push(opt(T('Пульт по Wi-Fi включён'), T('Выключено — бот снова виден только с этого компьютера.'),
      toggle(on, function (v, inp) {
        inp.disabled = true;
        act(api('PUT', '/api/remote', { wifiOn: v })).then(function (r) {
          if (!v) { ownerLink = null; }
          else toast(T('Если Windows спросит про сеть — выберите «Частные сети».'), 'ok');
          remoteSet(r);
        }, function () { inp.checked = !v; inp.disabled = false; });
      }, T('Пульт по Wi-Fi включён'))));
    if (L.error) kids.push(h('div', { class: 'warnbox bad', role: 'alert' }, h('b', { text: T('Пульт не запустился: ') }), L.error));
    if (R.ips.length > 1 || R.bindIp !== 'auto') {
      var sel = h('select', { 'aria-label': T('Сеть') }, h('option', { value: 'auto', text: T('Домашняя сеть (автоматически)') }),
        R.ips.map(function (i) { return h('option', { value: i.ip, text: i.name + ' — ' + i.ip }); }));
      sel.value = R.bindIp === 'auto' || R.ips.some(function (i) { return i.ip === R.bindIp; }) ? R.bindIp : 'auto';
      sel.addEventListener('change', function () {
        ownerLink = null;
        act(api('PUT', '/api/remote', { bindIp: sel.value })).then(remoteSet, function () { loadRemote(); });
      });
      kids.push(opt(T('Сеть'), T('Если у компьютера несколько сетей, выберите домашний Wi-Fi или провод.'), sel));
    }
    if (on && L.running) kids.push(qrBlock());
    else if (!on) kids.push(h('p', { class: 'hint', text: T('Включите пульт, чтобы получить QR-код для телефона.') }));
    kids.push(h('div', { class: 'warnbox' }, T('При первом включении Windows спросит разрешение для сети — выберите «Частные сети».')));
    return h('div', { class: 'card remote-card' }, kids);
  }

  function remoteWhoCard() {
    var rows = [];
    R.devices.forEach(function (d) {
      rows.push(h('div', { class: 'remote-who' },
        h('span', null, h('b', { text: T('Вы') }), ' · ', T('телефон'), ' · Wi-Fi'),
        d.online ? h('span', { class: 'badge ok', text: T('на связи') }) : h('span', { class: 'small muted', text: remoteAgo(d.lastSeenAt) }),
        h('button', { class: 'small', text: T('Отключить'), onclick: function () {
          if (!confirm(T('Отключить это устройство? Оно больше не сможет управлять ботом.'))) return;
          ownerLink = null;
          act(post('/api/remote/devices/' + encodeURIComponent(d.id) + '/revoke'), T('Устройство отключено')).then(remoteSet);
        } })));
    });
    return h('div', { class: 'card remote-card' },
      h('div', { class: 'card-head' }, h('h2', { text: T('Кто подключён') })),
      rows.length ? h('div', { class: 'remote-whol' }, rows) : h('p', { class: 'muted', text: T('Пока никто не подключён.') }),
      h('p', { class: 'hint', text: T('Каждое подключение видно здесь. Отключить — и человек больше не сможет управлять, пока вы не пригласите снова.') }));
  }
  function renderRemote() {
    var root = clear($('page-remote'));
    root.appendChild(pageHead(T('Пульт с телефона'), T('Управляйте ботом с телефона, пока играете: кнопки Пульта, «Момент!», очередь оповещений.')));
    if (!R) { root.appendChild(h('p', { class: 'muted', text: T('Загрузка…') })); loadRemote(); return; }
    root.appendChild(h('div', { class: 'grid remote-grid' }, remoteWifiCard(), remoteWhoCard()));
  }
  function remoteWsUpdate(r) {
    R = r;
    if (page !== 'remote') return;
    var ae = document.activeElement;
    if (ae && $('page-remote').contains(ae) && ae.tagName === 'SELECT') return; // не мешаем выбору сети
    renderRemote();
  }

  // ---------------- старт ----------------
  renderStatic();
  go();
  connectWs();
  setInterval(function () { if (S && page === 'pult') renderPultTop(); }, 5000);

  // ---------------- быстрый поиск Ctrl+K (3.0.0) ----------------
  function cmdkItems() {
    return [
      { label: T('Студия — сцены, микшер, очередь и чат'), path: T('Стрим → Студия'), page: 'stream', tab: 'now' },
      { label: T('Эфир — кнопки и очередь'), path: T('Эфир'), page: 'pult' },
      { label: T('История стримов и графики'), path: T('Стрим → История'), page: 'stream', tab: 'history' },
      { label: T('Канал Twitch — подписчики и фолловеры'), path: T('Стрим → Канал Twitch'), page: 'stream', tab: 'channel' },
      { label: T('Награды за баллы канала'), path: T('Оповещения → Награды'), page: 'alerts', tab: 'rewards' },
      { label: T('События Twitch (фоллоу, саб, рейд, битсы)'), path: T('Оповещения → События Twitch'), page: 'alerts', tab: 'events' },
      { label: T('Озвучка сообщений'), path: T('Оповещения → Озвучка'), page: 'alerts', tab: 'voice' },
      { label: T('Положение оповещений 3×3 и громкость'), path: T('Оповещения → Экран и громкость'), page: 'alerts', tab: 'screen' },
      { label: T('Медиатека'), path: T('Контент'), page: 'media' },
      { label: T('Действия в OBS / Streamlabs'), path: T('Контент'), page: 'actions' },
      { label: T('Моменты и Shorts'), path: T('Контент'), page: 'moments' },
      { label: T('Чат-бот: команды и таймеры'), path: T('Чат → Команды и таймеры'), page: 'chat', tab: 'bot' },
      { label: T('Автомодерация чата'), path: T('Чат → Модерация'), page: 'chat', tab: 'mod' },
      { label: T('Пульт с телефона'), path: T('Контент'), page: 'remote' },
      { label: T('Модули'), path: T('Система'), page: 'modules' },
      { label: T('OBS / Streamlabs'), path: T('Подключения'), page: 'obs' },
      { label: T('Внешний вид, палитры и анимации'), path: T('Настройки → Основное'), page: 'settings', tab: 'main' },
      { label: T('Палитра: Неон OLED'), path: T('Тема'), action: function () { saveSetting('panelTheme', 'neon').then(function () { applyPalette(); render(); }); } },
      { label: T('Палитра: Аметист'), path: T('Тема'), action: function () { saveSetting('panelTheme', 'amethyst').then(function () { applyPalette(); render(); }); } },
      { label: T('Палитра: Полночь'), path: T('Тема'), action: function () { saveSetting('panelTheme', 'midnight').then(function () { applyPalette(); render(); }); } },
      { label: T('Палитра: Графит'), path: T('Тема'), action: function () { saveSetting('panelTheme', 'graphite').then(function () { applyPalette(); render(); }); } },
    ];
  }
  function closeCmdk() {
    var m = $('cmdk-modal');
    if (!m) return;
    m.hidden = true;
    clear(m);
  }
  function openCmdk() {
    var m = $('cmdk-modal');
    if (!m) return;
    clear(m);
    var res = h('div', { class: 'cmdk-results' });
    var inp = h('input', { type: 'text', placeholder: T('Найти раздел, вкладку или палитру…'), 'aria-label': T('Поиск') });
    var draw = function () {
      clear(res);
      var q = inp.value.trim().toLowerCase();
      var list = cmdkItems().filter(function (it) { return !q || (it.label + ' ' + it.path).toLowerCase().indexOf(q) >= 0; });
      if (!list.length) { res.appendChild(h('div', { class: 'small muted', style: 'padding:12px', text: T('Ничего не найдено') })); return; }
      list.forEach(function (it, i) {
        res.appendChild(h('button', {
          class: 'cmdk-item' + (i === 0 ? ' active' : ''),
          onclick: function () { closeCmdk(); if (it.action) it.action(); else goTo(it.page, it.tab); },
        }, icon('search'), h('span', { text: it.label }), h('span', { class: 'path', text: it.path })));
      });
    };
    inp.addEventListener('input', draw);
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeCmdk();
      else if (e.key === 'Enter') { var first = res.querySelector('.cmdk-item'); if (first) first.click(); }
    });
    m.onclick = function (e) { if (e.target === m) closeCmdk(); };
    m.appendChild(h('div', { class: 'cmdk-box', role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'cmdk-input-wrap' }, icon('search'), inp, h('span', { class: 'kbd', text: 'Esc' })),
      res));
    m.hidden = false;
    draw();
    setTimeout(function () { inp.focus(); }, 20);
  }

  // ---------------- старт ----------------
  var btnCollapse = $('btn-collapse');
  if (btnCollapse) btnCollapse.addEventListener('click', function () {
    var lay = $('app-layout');
    if (lay) applySidebarCollapsed(!lay.classList.contains('collapsed'));
  });
  var sideLivePill = $('side-live-pill');
  if (sideLivePill) sideLivePill.addEventListener('click', function () { goTo('stream', 'now'); });
  var btnCmdk = $('btn-cmdk');
  if (btnCmdk) btnCmdk.addEventListener('click', openCmdk);
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmdk(); }
    else if (e.key === 'Escape' && $('cmdk-modal') && !$('cmdk-modal').hidden) closeCmdk();
  });
  window.addEventListener('resize', function () { moveTabInk(); });

  renderStatic();
  go();
  connectWs();
  setInterval(function () { if (S && page === 'pult') renderPultTop(); }, 5000);
})();
