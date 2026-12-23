// Настраиваемая «Студия» (2.46.0): превью 16:9, сцены, источники, микшер активной сцены,
// очередь алертов с проверкой текста, общий чат/события/зрители и «Пульт стрима» (бывший док OBS).
// Все пользовательские строки выводятся только через textContent.
(function () {
  'use strict';
  var T = I18N.t;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var LAYOUT_KEY = 'tab-studio-layout-v2';

  var activeCtx = null;
  var rootEl = null;
  var statsWs = null;
  var wsData = null;
  var statsData = null;
  var studioData = null;
  var pollTimer = 0;
  var meterTimer = 0;
  var previewTimer = 0;
  var stopTimer = 0;
  var stopConfirm = false;
  var rightTab = 'chat';
  var previewAlive = false;
  var previewObjectUrl = '';
  var previewVideo = null;
  var vcamStream = null;
  var vcamState = 'idle'; // idle | starting | live | error
  var vcamError = '';
  var showHiddenSources = false;
  var mounted = false;
  var dragWidgetId = null;

  var meterEls = {};
  var rootNodes = {};
  var chatIframe = null;
  var queueSig = '';
  var feedSig = '';
  var feedWidgetSig = '';
  var toolsSig = '';

  var WIDGET_IDS = ['preview', 'mixer', 'chat', 'scenes', 'queue', 'feed', 'tools'];

  function presetLayout(name) {
    if (name === 'vertBottom') {
      return [
        { id: 'preview', w: 12, r: 4, hidden: false },
        { id: 'mixer', w: 6, r: 3, hidden: false },
        { id: 'scenes', w: 6, r: 3, hidden: false },
        { id: 'queue', w: 6, r: 3, hidden: false },
        { id: 'tools', w: 6, r: 3, hidden: false },
        { id: 'feed', w: 12, r: 3, hidden: false },
        { id: 'chat', w: 12, r: 6, hidden: false },
      ];
    }
    if (name === 'vertSide') {
      return [
        { id: 'preview', w: 12, r: 4, hidden: false },
        { id: 'chat', w: 7, r: 7, hidden: false },
        { id: 'mixer', w: 5, r: 3, hidden: false },
        { id: 'queue', w: 5, r: 4, hidden: false },
        { id: 'scenes', w: 6, r: 3, hidden: false },
        { id: 'feed', w: 6, r: 3, hidden: false },
        { id: 'tools', w: 6, r: 3, hidden: false },
      ];
    }
    return [
      { id: 'preview', w: 5, r: 3, hidden: false },
      { id: 'mixer', w: 3, r: 3, hidden: false },
      { id: 'chat', w: 4, r: 6, hidden: false },
      { id: 'scenes', w: 5, r: 3, hidden: false },
      { id: 'queue', w: 3, r: 3, hidden: false },
      { id: 'feed', w: 6, r: 3, hidden: false },
      { id: 'tools', w: 6, r: 3, hidden: false },
    ];
  }

  function defaultLayout() { return presetLayout('wide'); }

  function widgetLabel(id) {
    switch (id) {
      case 'preview': return T('Экран 16:9');
      case 'mixer': return T('Микшер');
      case 'chat': return T('Чат');
      case 'scenes': return T('Сцены');
      case 'queue': return T('Очередь');
      case 'feed': return T('Лента и зрители');
      case 'tools': return T('Пульт стрима');
      default: return id;
    }
  }

  function clampInt(n, min, max, fallback) {
    n = Math.round(Number(n));
    if (!isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function loadLayout(settings) {
    var defs = defaultLayout();
    var raw = (settings && settings.studioLayout) || '';
    if (!raw) {
      try { raw = localStorage.getItem(LAYOUT_KEY) || ''; } catch (e) { raw = ''; }
    }
    if (!raw) return defs;
    try {
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || !parsed.length) return defs;
      var map = {}, seen = {}, out = [];
      defs.forEach(function (d) { map[d.id] = d; });
      for (var i = 0; i < parsed.length; i++) {
        var it = parsed[i];
        if (!it || !map[it.id] || seen[it.id]) continue;
        seen[it.id] = true;
        out.push({
          id: it.id,
          w: clampInt(it.w, 3, 12, map[it.id].w),
          r: clampInt(it.r, 2, 12, map[it.id].r),
          hidden: Boolean(it.hidden),
        });
      }
      // Обратная совместимость: добавляем новые виджеты (например, tools), если их не было в сохранённой раскладке.
      defs.forEach(function (d) {
        if (!seen[d.id]) out.push({ id: d.id, w: d.w, r: d.r, hidden: false });
      });
      if (!out.some(function (x) { return !x.hidden; })) out[0].hidden = false;
      return out;
    } catch (e) { return defs; }
  }

  function saveLayout(layout) {
    var clean = layout.map(function (x) {
      var o = { id: x.id, w: x.w, r: x.r };
      if (x.hidden) o.hidden = true;
      return o;
    });
    var json = JSON.stringify(clean);
    try { localStorage.setItem(LAYOUT_KEY, json); } catch (e) { /* */ }
    if (activeCtx && activeCtx.saveSetting) activeCtx.saveSetting('studioLayout', json);
  }

  function svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (var k in attrs) if (attrs[k] !== undefined && attrs[k] !== null) el.setAttribute(k, String(attrs[k]));
    }
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) el.appendChild(arguments[i]);
    return el;
  }

  function clearEl(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  }

  function h() {
    return activeCtx.h.apply(null, arguments);
  }

  function toast(msg, kind) {
    if (activeCtx && activeCtx.toast) activeCtx.toast(msg, kind || 'ok');
  }

  function modOn(k) {
    if (wsData && wsData.modules && wsData.modules[k] === false) return false;
    if (activeCtx && activeCtx.moduleOn) return activeCtx.moduleOn(k);
    return true;
  }

  function fmtClock(ms) {
    if (!ms || ms < 0) return '0:00:00';
    var s = Math.floor(ms / 1000);
    var hh = Math.floor(s / 3600);
    var mm = Math.floor((s % 3600) / 60);
    var ss = s % 60;
    return hh + ':' + (mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss;
  }

  function fmtAgo(ts) {
    if (!ts) return '';
    var s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 20) return T('только что');
    if (s < 60) return T('{0} с', [s]);
    var m = Math.floor(s / 60);
    if (m < 60) return T('{0} мин', [m]);
    return T('{0} ч', [Math.floor(m / 60)]);
  }

  function fmtDb(vol, muted) {
    if (muted || vol <= 0.0005) return 'MUTE';
    var db = 20 * Math.log10(vol);
    if (db > -0.05) return T('{0} дБ', ['0.0']);
    return T('{0} дБ', [db.toFixed(1)]);
  }

  function mmss(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
  }

  function currentFps() {
    var s = activeCtx && activeCtx.getSettings ? activeCtx.getSettings() : null;
    var v = s && s.studioPreviewFps !== undefined ? Number(s.studioPreviewFps) : 2;
    return [0, 1, 2, 5, 60].indexOf(v) >= 0 ? v : 2;
  }


  function appLabel() {
    var d = studioData;
    var s = activeCtx && activeCtx.getSettings ? activeCtx.getSettings() : null;
    var app = (d && d.streamApp) || (s && s.streamApp) || 'obs';
    return app === 'streamlabs' ? 'Streamlabs Desktop' : 'OBS Studio';
  }
  function isSlobs() {
    var d = studioData;
    var s = activeCtx && activeCtx.getSettings ? activeCtx.getSettings() : null;
    return ((d && d.streamApp) || (s && s.streamApp) || 'obs') === 'streamlabs';
  }
  function previewSupported() {
    if (studioData && studioData.previewSupported === false) return false;
    return !isSlobs();
  }

  function isLocked() {
    var s = activeCtx && activeCtx.getSettings ? activeCtx.getSettings() : null;
    return !(s && s.studioLocked === false);
  }

  function ensureChatIframe() {
    if (!chatIframe) {
      chatIframe = h('iframe', {
        class: 'studio-chat-frame',
        src: '/chat/dock?embed=1&studio=1',
        title: T('Общий чат'),
      });
    }
    return chatIframe;
  }

  function postAction(path, body, okMsg) {
    return activeCtx.api('POST', path, body || {}).then(function (res) {
      if (okMsg) toast(okMsg, 'ok');
      return res;
    }, function (err) {
      toast((err && err.message) || T('Ошибка'), 'bad');
    });
  }

  function connectStatsWs() {
    if (statsWs) return;
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    try {
      var ws = new WebSocket(proto + '//' + location.host + '/ws/stats?kind=studio&preview=1');
      statsWs = ws;
      ws.onmessage = function (ev) {
        try {
          var m = JSON.parse(ev.data);
          if (m && m.type === 'stats' && m.stats) {
            var prevLive = Boolean(statsData && statsData.live);
            wsData = m;
            statsData = m.stats;
            updateTelemetryStrip();
            updateQueueWidget();
            updateChatSubtabs();
            updateFeedWidget();
            updateToolsWidget();
            var nextLive = Boolean(statsData && statsData.live);
            if (prevLive !== nextLive && mounted) render();
          }
        } catch (e) { /* */ }
      };
      ws.onclose = function () {
        if (statsWs === ws) statsWs = null;
      };
    } catch (e) { /* */ }
  }

  function disconnectStatsWs() {
    if (statsWs) {
      try { statsWs.close(); } catch (e) { /* */ }
      statsWs = null;
    }
  }


  function updateTelemetryStrip() {
    var el = rootNodes.metrics;
    if (!el) return;
    clearEl(el);
    var st = statsData;
    var live = Boolean((studioData && studioData.streaming) || (st && st.obs && st.obs.streaming) || (st && st.live));
    var startTs = st && st.sessionStart ? st.sessionStart : 0;
    el.appendChild(live
      ? h('span', { class: 'st-chip live' }, h('span', { class: 'live-dot' }), h('b', { text: 'LIVE' }), startTs ? fmtClock(Date.now() - startTs) : '')
      : h('span', { class: 'st-chip' }, h('span', { class: 'dot' }), h('b', { text: T('ОФЛАЙН') })));
    var fps = st && st.obs && st.obs.fps ? Number(st.obs.fps).toFixed(1) : '—';
    var kbps = st && st.obs && st.obs.bitrateKbps !== null && st.obs.bitrateKbps !== undefined ? String(Math.round(st.obs.bitrateKbps)) : '—';
    var drop = st && st.obs && st.obs.droppedPct !== null && st.obs.droppedPct !== undefined ? Number(st.obs.droppedPct).toFixed(1) + '%' : '—';
    var cpu = st && st.obs && st.obs.cpu !== null && st.obs.cpu !== undefined ? Number(st.obs.cpu).toFixed(1) + '%' : '—';
    var viewers = st && st.viewers !== null && st.viewers !== undefined ? String(st.viewers) : '—';
    var chatters = st && st.chatters !== null && st.chatters !== undefined ? String(st.chatters) : '—';
    el.appendChild(h('span', { class: 'st-chip ok' }, h('b', { text: fps }), 'fps'));
    el.appendChild(h('span', { class: 'st-chip cy' }, h('b', { text: kbps }), 'kbps'));
    el.appendChild(h('span', { class: 'st-chip' }, T('Пропуски'), ' ', h('b', { text: drop })));
    el.appendChild(h('span', { class: 'st-chip' }, 'CPU ', h('b', { text: cpu })));
    el.appendChild(h('span', { class: 'st-chip cy' }, h('b', { text: viewers }), T('зр.')));
    el.appendChild(h('span', { class: 'st-chip' }, h('b', { text: chatters }), T('в чате')));
    if (st && st.obs && (st.obs.health === 'warn' || st.obs.health === 'bad')) {
      el.appendChild(h('span', {
        class: 'st-chip ' + st.obs.health,
        text: st.obs.health === 'bad' ? T('Связь плохая') : T('Помехи'),
      }));
    }
  }

  function fetchStudio(silent) {
    if (!mounted) return;
    activeCtx.api('GET', '/api/obs/studio').then(function (d) {
      if (!mounted) return;
      var prevSig = studioData ? JSON.stringify({
        ok: studioData.ok, state: studioData.state, cur: studioData.currentScene,
        sc: studioData.scenes, src: studioData.sources, st: studioData.streaming,
        rec: studioData.recording, rp: studioData.replayActive, ra: studioData.replayAvailable,
        mm: studioData.micMuted, mix: (studioData.mixer || []).map(function (c) { return [c.name, c.muted, Math.round(c.volume * 100)]; }),
      }) : '';
      studioData = d;
      var nextSig = JSON.stringify({
        ok: d.ok, state: d.state, cur: d.currentScene,
        sc: d.scenes, src: d.sources, st: d.streaming,
        rec: d.recording, rp: d.replayActive, ra: d.replayAvailable,
        mm: d.micMuted, mix: (d.mixer || []).map(function (c) { return [c.name, c.muted, Math.round(c.volume * 100)]; }),
      });
      if (!silent || prevSig !== nextSig) render();
      else updateTelemetryStrip();
    }, function () { /* transient */ });
  }

  function pollMeters() {
    if (!mounted || document.hidden || !studioData || !studioData.ok) return;
    activeCtx.api('GET', '/api/obs/studio/meters').then(function (m) {
      if (!mounted || !m || !m.ok) return;
      var lv = m.levels || {};
      var mu = m.muted || {};
      for (var name in meterEls) {
        var fill = meterEls[name];
        if (!fill) continue;
        var val = mu[name] ? 0 : Math.max(0, Math.min(1, Number(lv[name]) || 0));
        fill.style.transform = 'scaleX(' + val.toFixed(3) + ')';
      }
    }, function () { /* */ });
  }

  function stopPreviewLoop() {
    previewAlive = false;
    clearTimeout(previewTimer);
    previewTimer = 0;
  }

  function ensurePreviewVideo() {
    if (!previewVideo) {
      previewVideo = h('video', { class: 'obs-preview-video', autoplay: true, playsinline: true, muted: true, hidden: true });
      previewVideo.muted = true;
      previewVideo.playsInline = true;
    }
    return previewVideo;
  }

  function updatePreviewVisual() {
    var fps = currentFps();
    var vid = rootNodes.previewVideo || previewVideo;
    var img = rootNodes.previewImg;
    var empty = rootNodes.previewEmpty;
    var badge = rootNodes.vcamBadge;
    var d = studioData;
    var isVcamLive = fps === 60 && vcamState === 'live' && Boolean(vcamStream);
    var isJpegLive = fps > 0 && fps !== 60 && Boolean(previewObjectUrl && d && d.ok);
    if (vid) vid.hidden = !isVcamLive;
    if (img) img.hidden = !(isJpegLive && !isVcamLive);
    if (badge) badge.hidden = !isVcamLive;
    if (!empty) return;
    if (isVcamLive || isJpegLive) {
      empty.hidden = true;
      return;
    }
    empty.hidden = false;
    clearEl(empty);
    if (fps === 0) {
      empty.appendChild(h('b', { text: T('Превью выключено · 0 % нагрузки') }));
      empty.appendChild(h('span', { class: 'small muted', text: isSlobs() ? T('Включите 60 к/с (Виртуальная камера Streamlabs) выше.') : T('Выберите 1–5 к/с или 60 к/с выше.') }));
      return;
    }
    if (fps === 60) {
      if (vcamState === 'starting') {
        empty.appendChild(h('b', { text: isSlobs() ? T('Подключаю виртуальную камеру Streamlabs (60 fps)…') : T('Подключаю Virtual Camera (60 fps)…') }));
        empty.appendChild(h('span', { class: 'small muted', text: T('Если браузер спросит доступ к камере — нажмите «Разрешить».') }));
      } else {
        empty.appendChild(h('b', { text: vcamError || isSlobs() ? T('Ожидание виртуальной камеры Streamlabs…') : T('Ожидание Virtual Camera…') }));
        empty.appendChild(h('button', {
          class: 'small primary',
          text: T('Повторить'),
          onclick: function () { startVirtualCamPreview(); },
        }));
      }
      return;
    }
    var msg = !d ? T('Загрузка…') : (!d.supported ? d.reason : (!d.ok ? isSlobs() ? T('Нет связи со Streamlabs Desktop') : T('Нет связи с OBS WebSocket') : isSlobs() ? T('Для живого превью Streamlabs выберите 60 к/с (виртуальная камера).') : T('Ожидание кадра из OBS…')));
    empty.appendChild(h('b', { text: msg }));
  }

  function stopVirtualCamPreview() {
    if (vcamStream) {
      try { vcamStream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e) { /* */ }
      vcamStream = null;
    }
    if (previewVideo) {
      try { previewVideo.srcObject = null; } catch (e) { /* */ }
      previewVideo.hidden = true;
    }
    vcamState = 'idle';
    vcamError = '';
  }

  function findObsCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return Promise.resolve(null);
    return navigator.mediaDevices.enumerateDevices().then(function (list) {
      var vids = list.filter(function (d) { return d.kind === 'videoinput'; });
      var exact = vids.filter(function (d) { return isSlobs() ? /streamlabs.*virtual|virtual.*webcam/i.test(d.label || '') : /obs\s*virtual\s*camera/i.test(d.label || ''); })[0];
      if (exact) return exact;
      return vids.filter(function (d) { return /\b(obs|streamlabs)\b.*virtual|virtual\s*(camera|webcam)/i.test(d.label || ''); })[0] || null;
    });
  }

  function startVirtualCamPreview() {
    stopPreviewLoop();
    stopVirtualCamPreview();
    if (!mounted || currentFps() !== 60) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      vcamState = 'error';
      vcamError = T('Браузер не поддерживает захват виртуальной камеры.');
      updatePreviewVisual();
      return;
    }
    vcamState = 'starting';
    vcamError = '';
    updatePreviewVisual();

    var ensureStarted = (studioData && studioData.ok && !studioData.virtualCamActive && studioData.virtualCamMode !== 'manual')
      ? activeCtx.api('POST', '/api/obs/studio/virtualcam', { action: 'start' }).then(function () {
          if (studioData) studioData.virtualCamActive = true;
          return new Promise(function (r) { setTimeout(r, 400); });
        }, function () { return null; })
      : Promise.resolve(null);

    ensureStarted
      .then(function () { return navigator.mediaDevices.enumerateDevices(); })
      .then(function (devs) {
        var hasLabels = devs.some(function (d) { return d.kind === 'videoinput' && d.label; });
        if (hasLabels) return null;
        return navigator.mediaDevices.getUserMedia({ video: true, audio: false }).then(function (tmp) {
          tmp.getTracks().forEach(function (tr) { tr.stop(); });
        });
      })
      .then(function () { return findObsCamera(); })
      .then(function (cam) {
        if (!mounted || currentFps() !== 60) return;
        if (!cam) {
          vcamState = 'error';
          vcamError = isSlobs() ? T('Камера Streamlabs Virtual Webcam не найдена. Включите «Виртуальную веб-камеру» в Streamlabs Desktop и нажмите «Повторить».') : T('Камера «Virtual Camera» не найдена. Включите «Запустить виртуальную камеру» в OBS и нажмите «Повторить».');
          updatePreviewVisual();
          return;
        }
        return navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: cam.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
          audio: false,
        }).then(function (stream) {
          if (!mounted || currentFps() !== 60) {
            stream.getTracks().forEach(function (tr) { tr.stop(); });
            return;
          }
          vcamStream = stream;
          vcamState = 'live';
          vcamError = '';
          var vid = ensurePreviewVideo();
          vid.srcObject = stream;
          vid.play().catch(function () { /* */ });
          stream.getVideoTracks().forEach(function (tr) {
            tr.onended = function () {
              if (vcamStream !== stream) return;
              vcamStream = null;
              vcamState = 'error';
              vcamError = T('Виртуальная камера остановлена.');
              updatePreviewVisual();
            };
          });
          updatePreviewVisual();
        });
      })
      .catch(function (err) {
        if (!mounted || currentFps() !== 60) return;
        var name = err && err.name ? String(err.name) : '';
        vcamState = 'error';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          vcamError = T('Разрешите браузеру доступ к камере для 127.0.0.1 (значок камеры в адресной строке) и нажмите «Повторить».');
        } else {
          vcamError = T('Не удалось подключить Virtual Camera. Проверьте, что она запущена в OBS, и нажмите «Повторить».');
        }
        updatePreviewVisual();
      });
  }

  function onVisibilityChange() {
    if (!previewVideo || !vcamStream) return;
    if (document.hidden) { try { previewVideo.pause(); } catch (e) { /* */ } }
    else { previewVideo.play().catch(function () { /* */ }); }
  }

  function startPreviewLoop() {
    stopPreviewLoop();
    var fps = currentFps();
    if (!mounted || fps <= 0 || fps === 60 || !previewSupported() || !studioData || !studioData.ok) return;
    previewAlive = true;
    var delayMs = Math.max(180, Math.round(1000 / fps));

    var tick = function () {
      if (!previewAlive || !mounted) return;
      if (document.hidden) {
        previewTimer = setTimeout(tick, 1000);
        return;
      }
      var img = rootNodes.previewImg;
      if (!img) {
        previewTimer = setTimeout(tick, 400);
        return;
      }
      fetch('/api/obs/studio/preview?t=' + Date.now(), { cache: 'no-store' }).then(function (res) {
        if (!previewAlive || !mounted) return;
        if (res.status !== 200) {
          previewTimer = setTimeout(tick, Math.max(1000, delayMs));
          return;
        }
        return res.blob().then(function (blob) {
          if (!previewAlive || !mounted || !rootNodes.previewImg) return;
          var url = URL.createObjectURL(blob);
          var prevUrl = previewObjectUrl;
          previewObjectUrl = url;
          rootNodes.previewImg.src = url;
          rootNodes.previewImg.hidden = false;
          if (rootNodes.previewEmpty) rootNodes.previewEmpty.hidden = true;
          if (prevUrl) setTimeout(function () { URL.revokeObjectURL(prevUrl); }, 500);
          previewTimer = setTimeout(tick, delayMs);
        });
      }).catch(function () {
        if (previewAlive && mounted) previewTimer = setTimeout(tick, 1500);
      });
    };
    tick();
  }

  // ---------------- Очередь и проверка текста ----------------

  function currentQueueData() {
    if (wsData && wsData.queue) return wsData.queue;
    return activeCtx.getQueue() || { paused: false, current: null, items: [], held: [] };
  }

  function updateQueueWidget(force) {
    var body = rootNodes.queueBody;
    if (!body) return;
    var q = currentQueueData();
    var s = activeCtx.getSettings();
    var items = q.items || [];
    var held = q.held || [];
    var ttsOn = wsData && wsData.tts ? Boolean(wsData.tts.enabled) : Boolean(s && s.ttsEnabled);
    var sig = JSON.stringify([q.paused, q.current, items.slice(0, 6), held, ttsOn, isLocked()]);
    if (!force && sig === queueSig) return;
    queueSig = sig;
    if (rootNodes.queueCount) rootNodes.queueCount.textContent = String(items.length + (held.length ? held.length : 0));
    clearEl(body);

    if (held.length) {
      var hWrap = h('div', { class: 'studio-held' });
      held.forEach(function (it) {
        var sendHeld = function (action) {
          return function () { postAction('/api/queue/held/' + encodeURIComponent(it.id) + '/' + action); };
        };
        hWrap.appendChild(h('div', { class: 'held-card' },
          h('div', { class: 'held-who' }, h('b', { text: it.userName }), ' · ' + it.rewardTitle),
          h('div', { class: 'held-say', text: '«' + it.text + '»' }),
          h('div', { class: 'held-actions' },
            h('button', { class: 'small primary', text: T('✔ С озвучкой'), onclick: sendHeld('voice') }),
            it.hasMedia ? h('button', { class: 'small', title: T('Показать без озвучки'), text: '🔇', onclick: sendHeld('mute') }) : null,
            h('button', { class: 'small danger', title: T('Отклонить'), text: '✕', onclick: sendHeld('reject') })
          )
        ));
      });
      body.appendChild(hWrap);
    }

    var qList = h('div', { class: 'studio-q-list' });
    if (q.current) {
      qList.appendChild(h('div', { class: 'studio-q-row cur' },
        h('div', { class: 'eq' + (q.paused ? ' paused' : '') }, h('i'), h('i'), h('i')),
        h('span', { class: 'grow' }, h('b', { text: q.current.rewardTitle }), q.current.userName ? h('span', { class: 'muted', text: ' — ' + q.current.userName }) : null),
        h('button', { class: 'studio-q-btn', title: T('Пропустить'), 'aria-label': T('Пропустить'), text: '⏭', onclick: function () { postAction('/api/queue/skip'); } })
      ));
    }
    items.slice(0, 5).forEach(function (it) {
      qList.appendChild(h('div', { class: 'studio-q-row' },
        h('span', { class: 'grow' }, h('b', { text: it.rewardTitle }), it.userName ? h('span', { class: 'muted', text: ' — ' + it.userName }) : null),
        h('button', { class: 'studio-q-btn', title: T('Убрать'), 'aria-label': T('Убрать'), text: '✕', onclick: function () { postAction('/api/queue/remove/' + encodeURIComponent(it.id)); } })
      ));
    });
    if (items.length > 5) {
      qList.appendChild(h('div', { class: 'small dim', text: T('И ещё {0}', [items.length - 5]) }));
    }
    if (!q.current && !items.length && !held.length) {
      qList.appendChild(h('div', { class: 'empty small', text: q.paused ? T('Очередь на паузе') : T('Сейчас ничего не играет') }));
    }
    body.appendChild(qList);

    body.appendChild(h('div', { class: 'studio-q-grid' },
      h('button', { class: 'small' + (q.paused ? ' warn-btn' : ''), text: q.paused ? T('▶ Продолжить') : T('⏸ Пауза'), onclick: function () { activeCtx.act(activeCtx.post(q.paused ? '/api/queue/resume' : '/api/queue/pause')); } }),
      h('button', { class: 'small', text: ttsOn ? T('🗣 Озвучка: вкл.') : T('🔇 Озвучка: выкл.'), onclick: function () { activeCtx.saveSetting('ttsEnabled', !ttsOn); } }),
      h('button', { class: 'small', text: T('↻ Повторить'), onclick: function () { activeCtx.act(activeCtx.post('/api/queue/replay'), T('Повтор добавлен в очередь')); } }),
      h('button', { class: 'small primary', text: T('Проверить'), onclick: function () { activeCtx.act(activeCtx.post('/api/test'), T('Проверка добавлена в очередь')); } })
    ));
  }

  // ---------------- События и список зрителей (вкладки виджета «Чат») ----------------

  function feedText(f) {
    switch (f.kind) {
      case 'follow': return T('подписался на канал');
      case 'sub': return T('оформил подписку') + (f.tier && f.tier !== '1' ? ' (T' + f.tier + ')' : '');
      case 'resub': return T('продлил подписку ({0} мес.)', [f.n || 1]);
      case 'gift': return T('подарил подписки: {0}', [f.n || 1]);
      case 'raid': return T('рейд: {0} зр.', [f.n || 0]);
      case 'cheer': return T('прислал битсы: {0}', [f.n || 0]) + (f.text ? ' — ' + f.text : '');
      case 'join': return f.first ? T('впервые в чате') : (f.n > 1 ? T('зашёл ×{0}', [f.n]) : T('зашёл в чат'));
      case 'redeem': return '— ' + (f.text || '');
      case 'marker': return T('метка') + ' · ' + fmtClock((f.n || 0) * 1000);
      case 'donation': return '· ' + (f.text || T('донат'));
      default: return f.text || '';
    }
  }

  function renderFeedItems(container, feed, reds) {
    if (feed.length) {
      feed.slice(0, 40).forEach(function (f) {
        var row = h('div', { class: 'st-feed-row' + (f.first ? ' first' : '') },
          h('span', { class: 'st-ev-dot k-' + (f.kind || 'other') }),
          h('span', { class: 'grow' },
            f.name ? h('b', { text: f.name }) : null,
            ' ' + feedText(f)
          ),
          f.kind === 'raid' && f.uid
            ? (f.so
              ? h('span', { class: 'small ok-t', text: '✓ ' + T('Шаутаут') })
              : h('button', {
                  class: 'st-so-btn',
                  text: T('📣 Шаутаут'),
                  onclick: function (ev) {
                    ev.target.disabled = true;
                    postAction('/api/stats/shoutout', { uid: f.uid, name: f.name }, T('Шаутаут отправлен'));
                  },
                }))
            : null,
          h('span', { class: 'feed-time', text: fmtAgo(f.at) })
        );
        container.appendChild(row);
      });
      return;
    }
    var list = (reds || []).slice(0, 18);
    if (!list.length) {
      container.appendChild(h('div', { class: 'empty small', text: T('Пока событий нет') }));
      return;
    }
    list.forEach(function (r) {
      container.appendChild(h('div', { class: 'st-feed-row' },
        h('span', { class: 'st-ev-dot k-redeem' }),
        h('span', { class: 'grow' }, h('b', { text: r.user_name || r.user_login }), h('span', { class: 'muted', text: ' — ' + r.reward_title })),
        h('span', { class: 'feed-time', text: fmtAgo(r.received_at) || activeCtx.fmtTime(r.received_at) })
      ));
    });
  }

  function renderChattersItems(container, chatters, knownEmpty) {
    if (!chatters.length) {
      container.appendChild(h('div', {
        class: 'empty small',
        text: knownEmpty ? T('В чате никого (кроме вас и ботов)') : T('В чате пока никого нет'),
      }));
      return;
    }
    var now = Date.now();
    chatters.forEach(function (c) {
      var badges = [];
      if (c.first) badges.push(h('span', { class: 'st-badge-first', text: T('Впервые') }));
      else if (c.visits > 1) badges.push(h('span', { class: 'st-badge-visits', text: '×' + c.visits }));
      if (c.since && now - c.since < 10 * 60000) badges.push(h('span', { class: 'small dim', text: T('новый') }));
      container.appendChild(h('div', { class: 'st-chatter-row' + (c.first ? ' first' : '') },
        h('span', { class: 'grow', text: c.name }),
        badges
      ));
    });
  }

  function updateChatSubtabs(force) {
    if (rootNodes.chatCount) {
      var cnt = statsData && statsData.chatters !== null && statsData.chatters !== undefined ? String(statsData.chatters) : '';
      rootNodes.chatCount.textContent = cnt ? ' (' + cnt + ')' : '';
    }
    var box = rootNodes.chatFeedBody;
    if (!box || rightTab === 'chat') return;
    var feed = (statsData && statsData.feed) || [];
    var chatters = (statsData && statsData.chattersList) || [];
    var reds = activeCtx.getRedemptions() || [];
    var sig = JSON.stringify([rightTab, feed.slice(0, 30), reds.slice(0, 10), chatters.slice(0, 80)]);
    if (!force && sig === feedSig) return;
    feedSig = sig;
    clearEl(box);

    if (rightTab === 'events') {
      renderFeedItems(box, feed, reds);
      return;
    }
    renderChattersItems(box, chatters, Boolean(statsData && statsData.chatters === 0));
  }

  // ---------------- Отдельный виджет «Лента и зрители» ----------------

  function updateFeedWidget(force) {
    var body = rootNodes.feedWidgetBody;
    if (!body) return;
    var feed = (statsData && statsData.feed) || [];
    var reds = activeCtx.getRedemptions() || [];
    var chatters = (statsData && statsData.chattersList) || [];
    var chattersCount = statsData && statsData.chatters !== null && statsData.chatters !== undefined ? statsData.chatters : chatters.length;
    var sig = JSON.stringify([feed.slice(0, 30), reds.slice(0, 15), chatters.slice(0, 80), chattersCount]);
    if (!force && sig === feedWidgetSig) return;
    feedWidgetSig = sig;
    clearEl(body);
    var feedList = h('div', { class: 'st-mini-scroll' });
    renderFeedItems(feedList, feed, reds);
    var chatList = h('div', { class: 'st-mini-scroll' });
    renderChattersItems(chatList, chatters, Boolean(!statsData || statsData.chatters === 0));
    body.appendChild(h('div', { class: 'st-live-split st-feed-widget' },
      h('div', { class: 'st-sec' },
        h('div', { class: 'st-sec-head' },
          h('h3', { class: 'st-sec-title', text: T('Лента') }),
          h('span', { class: 'st-count', text: String(feed.length || reds.length) })
        ),
        feedList
      ),
      h('div', { class: 'st-sec' },
        h('div', { class: 'st-sec-head' },
          h('h3', { class: 'st-sec-title', text: T('Кто в чате') }),
          h('span', { class: 'st-count', text: String(chattersCount) })
        ),
        chatList
      )
    ));
  }

  // ---------------- Пульт стрима ----------------

  function updateToolsWidget(force) {
    var body = rootNodes.toolsBody;
    if (!body) return;
    var w = wsData || {};
    var counters = modOn('counters') ? (w.counters || []) : [];
    var A = modOn('actions') ? (w.actions || { buttons: [], runs: [] }) : { buttons: [], runs: [] };
    var live = Boolean(statsData && statsData.live);
    var summary = !live && statsData && statsData.summaries && statsData.summaries[0] ? statsData.summaries[0] : null;

    var sig = JSON.stringify([
      counters, A,
      summary ? [summary.startedAt, summary.avgViewers, summary.followers, summary.subs, summary.chatters] : null,
    ]);
    if (!force && sig === toolsSig) return;
    toolsSig = sig;
    clearEl(body);

    var grid = h('div', { class: 'studio-tools-grid' });
    var sections = 0;

    if (counters.length) {
      sections++;
      grid.appendChild(h('div', { class: 'st-sec' },
        h('div', { class: 'st-sec-head' }, h('h3', { class: 'st-sec-title', text: T('Счётчики') })),
        h('div', { class: 'st-counter-grid' }, counters.map(function (c) {
          return h('div', { class: 'st-counter-row' },
            h('span', { class: 'st-counter-name', title: c.name, text: c.name }),
            h('button', { class: 'st-c-btn', text: '−', onclick: function () { postAction('/api/counters/' + encodeURIComponent(c.id), { delta: -1 }); } }),
            h('span', { class: 'st-counter-val', text: String(c.value) }),
            h('button', { class: 'st-c-btn', text: '+', onclick: function () { postAction('/api/counters/' + encodeURIComponent(c.id), { delta: 1 }); } })
          );
        }))
      ));
    }

    if ((A.buttons && A.buttons.length) || (A.runs && A.runs.length)) {
      sections++;
      var actSec = h('div', { class: 'st-sec' },
        h('div', { class: 'st-sec-head' },
          h('h3', { class: 'st-sec-title', text: T('Действия') }),
          h('button', { class: 'small danger', text: T('Стоп всё'), onclick: function () { postAction('/api/action-runs/stop-all'); } })
        )
      );
      if (A.runs && A.runs.length) {
        A.runs.forEach(function (r) {
          actSec.appendChild(h('div', { class: 'st-act-run' },
            h('span', { class: 'dot ' + (r.state === 'running' ? 'ok' : 'warn') }),
            h('span', { class: 'grow', text: r.name }),
            h('button', { class: 'studio-q-btn', text: '×', onclick: function () { postAction('/api/action-runs/' + encodeURIComponent(r.id) + '/stop'); } })
          ));
        });
      }
      if (A.buttons && A.buttons.length) {
        actSec.appendChild(h('div', { class: 'st-act-grid' }, A.buttons.map(function (b) {
          return h('button', {
            class: 'st-act-btn sw-' + b.color,
            title: b.name,
            text: b.name,
            onclick: function () { postAction('/api/actions/' + encodeURIComponent(b.id) + '/run'); },
          });
        })));
      }
      grid.appendChild(actSec);
    }

    if (summary) {
      sections++;
      grid.appendChild(h('div', { class: 'st-sec' },
        h('div', { class: 'st-sec-head' }, h('h3', { class: 'st-sec-title', text: T('Итоги прошлого стрима') })),
        h('div', { class: 'st-sum-grid' },
          h('div', { class: 'st-sum-cell' }, h('span', { text: T('Ср. зрители') }), h('b', { text: String(summary.avgViewers || 0) })),
          h('div', { class: 'st-sum-cell' }, h('span', { text: T('Фолловеры') }), h('b', { text: '+' + String(summary.followers || 0) })),
          h('div', { class: 'st-sum-cell' }, h('span', { text: T('Подписки') }), h('b', { text: '+' + String(summary.subs || 0) })),
          h('div', { class: 'st-sum-cell' }, h('span', { text: T('В чате') }), h('b', { text: summary.chatters === null ? '—' : String(summary.chatters) }))
        )
      ));
    }

    if (!sections) {
      body.appendChild(h('div', { class: 'empty small', text: T('Здесь появятся счётчики, быстрые действия и итоги прошлого эфира.') }));
      return;
    }
    body.appendChild(grid);
  }

  function buildWidgetContent(id) {
    var d = studioData;
    if (id === 'preview') {
      var fps = currentFps();
      var vid = ensurePreviewVideo();
      rootNodes.previewVideo = vid;
      var img = h('img', { class: 'obs-preview-img', alt: T('Предпросмотр сцены'), hidden: true });
      if (previewObjectUrl && fps > 0 && fps !== 60) img.src = previewObjectUrl;
      rootNodes.previewImg = img;
      var empty = h('div', { class: 'obs-preview-empty' });
      rootNodes.previewEmpty = empty;
      var vcamBadge = h('span', { class: 'obs-vcam-badge', text: '60 fps · GPU', hidden: true });
      rootNodes.vcamBadge = vcamBadge;
      updatePreviewVisual();
      var seg = h('div', { class: 'tabs small', style: 'margin:0' }, [[0, T('Выкл')], [1, '1 fps'], [2, '2 fps'], [5, '5 fps'], [60, '60 fps']].map(function (f) {
        return h('button', {
          class: 'small' + (fps === f[0] ? ' active' : ''),
          text: f[1],
          onclick: function () {
            activeCtx.saveSetting('studioPreviewFps', f[0]).then(function () {
              if (f[0] === 60) {
                stopPreviewLoop();
                startVirtualCamPreview();
              } else {
                stopVirtualCamPreview();
                if (f[0] > 0) startPreviewLoop();
                else stopPreviewLoop();
              }
              render();
            });
          },
        });
      }));
      return [
        h('div', { class: 'card-head', style: 'margin-bottom:8px;flex:none' },
          h('h2', { text: T('Живой экран 16:9') }),
          seg
        ),
        h('div', { class: 'sw-preview-stage' }, vid, img, vcamBadge, empty),
      ];
    }

    if (id === 'scenes') {
      if (!d || !d.ok) {
        return [
          h('div', { class: 'card-head', style: 'margin-bottom:8px;flex:none' }, h('h2', { text: T('Сцены и источники') })),
          h('div', { class: 'empty small', text: d && !d.supported ? d.reason : isSlobs() ? T('Подключите Streamlabs Desktop, чтобы переключать сцены и источники.') : T('Подключите OBS WebSocket, чтобы переключать сцены и источники.') }),
        ];
      }
      var allSources = d.sources || [];
      var visibleSources = allSources.filter(function (s) { return s.enabled; });
      var hiddenSources = allSources.filter(function (s) { return !s.enabled; });
      var renderSourceRow = function (src) {
        return h('div', { class: 'src-row' + (src.enabled ? '' : ' off') },
          h('span', { title: src.name, text: src.name }),
          activeCtx.toggle(src.enabled, function (v) {
            activeCtx.act(activeCtx.post('/api/obs/studio/source', { scene: d.currentScene, itemId: src.id, enabled: v })).then(function () { fetchStudio(false); });
          }, src.name)
        );
      };
      var srcNodes = visibleSources.map(renderSourceRow);
      if (!visibleSources.length) {
        srcNodes.push(h('div', { class: 'small dim', text: T('В этой сцене нет включённых источников') }));
      }
      if (hiddenSources.length) {
        srcNodes.push(h('button', {
          class: 'src-hidden-btn',
          text: showHiddenSources ? T('Скрыть выключенные') : T('Показать скрытые ({0})', [hiddenSources.length]),
          onclick: function () { showHiddenSources = !showHiddenSources; render(); },
        }));
        if (showHiddenSources) {
          hiddenSources.forEach(function (src) { srcNodes.push(renderSourceRow(src)); });
        }
      }
      return [
        h('div', { class: 'card-head', style: 'margin-bottom:8px;flex:none' },
          h('h2', { text: T('Сцены и источники') }),
          h('span', { class: 'badge accent', text: d.currentScene || '—' })
        ),
        h('div', { class: 'sw-body' },
          h('div', { class: 'sw-scenes-split' },
            h('div', { class: 'sub-panel' },
              h('h3', { text: T('Сцены') }),
              h('div', { class: 'scene-list' }, (d.scenes || []).map(function (name) {
                return h('button', {
                  class: 'scene-btn' + (name === d.currentScene ? ' active' : ''),
                  onclick: function () {
                    activeCtx.act(activeCtx.post('/api/obs/studio/scene', { scene: name })).then(function () { fetchStudio(false); });
                  },
                }, h('span', { class: 'dot' + (name === d.currentScene ? ' ok' : '') }), name);
              }))
            ),
            h('div', { class: 'sub-panel' },
              h('h3', { text: T('Источники сцены') }),
              h('div', { class: 'src-list' }, srcNodes)
            )
          )
        ),
      ];
    }

    if (id === 'mixer') {
      meterEls = {};
      if (!d || !d.ok) {
        return [
          h('div', { class: 'card-head', style: 'margin-bottom:8px;flex:none' }, h('h2', { text: T('Аудиомикшер') })),
          h('div', { class: 'empty small', text: d && !d.supported ? d.reason : isSlobs() ? T('Подключите Streamlabs Desktop, чтобы управлять звуком.') : T('Подключите OBS WebSocket, чтобы видеть уровни звука.') }),
        ];
      }
      var list = d.mixer || [];
      return [
        h('div', { class: 'card-head', style: 'margin-bottom:8px;flex:none' },
          h('h2', { text: T('Аудиомикшер') }),
          h('span', { class: 'badge ' + (d.micMuted ? 'bad' : 'ok'), text: d.micMuted ? T('Микрофон выкл!') : T('Звук OK') })
        ),
        h('div', { class: 'sw-body' },
          d.micMuted ? h('div', { class: 'mic-alarm', text: T('⚠ Микрофон выключен — зрители вас не слышат!') }) : null,
          list.length
            ? h('div', { class: 'mixer-list' }, list.map(function (ch) {
                var dbEl = h('span', { class: 'mix-db', text: fmtDb(ch.volume, ch.muted) });
                var fill = h('div', { class: 'vu-fill' });
                fill.style.transform = 'scaleX(' + (ch.muted ? 0 : Math.min(1, ch.level || 0)).toFixed(3) + ')';
                meterEls[ch.name] = fill;
                var pct = Math.min(100, Math.max(0, Math.round(ch.volume * 100)));
                var volTimer = 0;
                return h('div', { class: 'mix-ch' + (ch.muted ? ' muted' : '') },
                  h('div', { class: 'mix-head' }, h('b', { title: ch.name, text: ch.name }), dbEl),
                  h('div', { class: 'vu-track' }, fill),
                  h('div', { class: 'mix-ctl' },
                    h('button', {
                      class: 'mute-btn' + (ch.muted ? ' on' : ''),
                      text: ch.muted ? 'MUTED' : 'MUTE',
                      onclick: function () {
                        activeCtx.act(activeCtx.post('/api/obs/studio/mixer', { input: ch.name, muted: !ch.muted })).then(function () { fetchStudio(false); });
                      },
                    }),
                    h('input', {
                      type: 'range', min: '0', max: '100', value: String(pct),
                      'aria-label': ch.name,
                      oninput: function (e) {
                        var mul = Number(e.target.value) / 100;
                        dbEl.textContent = fmtDb(mul, ch.muted);
                        clearTimeout(volTimer);
                        volTimer = setTimeout(function () {
                          activeCtx.post('/api/obs/studio/mixer', { input: ch.name, volume: mul }).catch(function () {});
                        }, 120);
                      },
                    })
                  )
                );
              }))
            : h('div', { class: 'empty small', text: T('В этой сцене нет активных аудиодорожек.') })
        ),
      ];
    }

    if (id === 'queue') {
      var qCountEl = h('span', { class: 'badge accent', text: '0' });
      var qBodyEl = h('div', { class: 'sw-body' });
      rootNodes.queueCount = qCountEl;
      rootNodes.queueBody = qBodyEl;
      updateQueueWidget(true);
      return [
        h('div', { class: 'card-head', style: 'margin-bottom:8px;flex:none' },
          h('h2', null, T('Очередь алертов'), ' ', qCountEl),
          h('button', { class: 'ghost small', text: T('Эфир →'), onclick: function () { activeCtx.goTo('pult'); } })
        ),
        qBodyEl,
      ];
    }

    if (id === 'feed') {
      var fBody = h('div', { class: 'sw-body' });
      rootNodes.feedWidgetBody = fBody;
      updateFeedWidget(true);
      return [
        h('div', { class: 'card-head', style: 'margin-bottom:8px;flex:none' },
          h('h2', { text: T('Лента и зрители') })
        ),
        fBody,
      ];
    }

    if (id === 'tools') {
      var tBody = h('div', { class: 'sw-body' });
      rootNodes.toolsBody = tBody;
      updateToolsWidget(true);
      return [
        h('div', { class: 'card-head', style: 'margin-bottom:8px;flex:none' },
          h('h2', { text: T('Пульт стрима') })
        ),
        tBody,
      ];
    }

    // id === 'chat'
    var body;
    var countSpan = h('span', { class: 'small muted', text: '' });
    rootNodes.chatCount = countSpan;
    if (rightTab === 'chat') {
      rootNodes.chatFeedBody = null;
      body = ensureChatIframe();
    } else {
      var feedEl = h('div', { class: 'sw-body' });
      rootNodes.chatFeedBody = feedEl;
      updateChatSubtabs(true);
      body = feedEl;
    }
    var titleText = rightTab === 'chat' ? T('Общий чат') : (rightTab === 'events' ? T('События эфира') : T('Кто в чате'));
    return [
      h('div', { class: 'card-head', style: 'margin-bottom:8px;flex:none' },
        h('h2', null, titleText, rightTab === 'chatters' ? countSpan : null),
        h('div', { class: 'tabs small', style: 'margin:0' },
          h('button', { class: 'small' + (rightTab === 'chat' ? ' active' : ''), text: T('Чат'), onclick: function () { rightTab = 'chat'; render(); } }),
          h('button', { class: 'small' + (rightTab === 'events' ? ' active' : ''), text: T('События'), onclick: function () { rightTab = 'events'; render(); } }),
          h('button', { class: 'small' + (rightTab === 'chatters' ? ' active' : ''), text: T('В чате'), onclick: function () { rightTab = 'chatters'; render(); } })
        )
      ),
      body,
    ];
  }

  function render() {
    if (!rootEl || !activeCtx || !mounted) return;
    clearEl(rootEl);
    rootNodes.queueBody = null;
    rootNodes.queueCount = null;
    rootNodes.chatFeedBody = null;
    rootNodes.chatCount = null;
    rootNodes.feedWidgetBody = null;
    rootNodes.toolsBody = null;
    rootNodes.previewVideo = null;
    rootNodes.previewImg = null;
    rootNodes.previewEmpty = null;
    rootNodes.vcamBadge = null;
    var d = studioData;
    var locked = isLocked();
    var layout = loadLayout(activeCtx.getSettings());
    var visibleCount = layout.filter(function (x) { return !x.hidden; }).length;
    var live = Boolean((d && d.streaming) || (statsData && statsData.obs && statsData.obs.streaming) || (statsData && statsData.live));

    var metrics = h('div', { class: 'studio-metrics' });
    rootNodes.metrics = metrics;
    updateTelemetryStrip();

    var actions = h('div', { class: 'studio-actions' },
      h('button', {
        class: 'small' + (locked ? '' : ' unlock-on'),
        title: locked ? T('Нажмите, чтобы менять порядок и размер блоков') : T('Заблокировать раскладку от случайных сдвигов'),
        text: locked ? T('🔒 Заблокировано') : T('🔓 Настройка'),
        onclick: function () {
          activeCtx.saveSetting('studioLocked', !locked).then(render);
        },
      }),
      live ? h('button', {
        class: 'small',
        title: T('Поставить метку в записи Twitch'),
        text: T('📍 Метка'),
        onclick: function () {
          activeCtx.api('POST', '/api/stats/marker', {}).then(function (res) {
            toast(T('Метка поставлена · {0}', [fmtClock((res && res.position ? res.position : 0) * 1000)]), 'ok');
          }, function (err) {
            toast((err && err.message) || T('Ошибка'), 'bad');
          });
        },
      }) : null,
      d && d.ok ? h('button', {
        class: 'small' + (!live ? ' primary' : (stopConfirm ? ' stop-confirm' : ' danger')),
        text: !live ? T('▶ Начать эфир') : (stopConfirm ? T('Точно остановить?') : T('■ Остановить эфир')),
        onclick: function () {
          if (!live) {
            activeCtx.act(activeCtx.post('/api/obs/studio/stream', { action: 'start' }), T('Трансляция запущена')).then(function () { fetchStudio(false); });
            return;
          }
          if (!stopConfirm) {
            stopConfirm = true;
            clearTimeout(stopTimer);
            stopTimer = setTimeout(function () { stopConfirm = false; if (mounted) render(); }, 3500);
            render();
            return;
          }
          clearTimeout(stopTimer);
          stopConfirm = false;
          activeCtx.act(activeCtx.post('/api/obs/studio/stream', { action: 'stop' }), T('Трансляция остановлена')).then(function () { fetchStudio(false); });
        },
      }) : null,
      d && d.ok ? h('button', {
        class: 'small' + (d.recording ? ' rec-on' : ''),
        onclick: function () {
          activeCtx.act(activeCtx.post('/api/obs/studio/record', { action: d.recording ? 'stop' : 'start' })).then(function () { fetchStudio(false); });
        },
      }, d.recording ? h('span', { class: 'rec-dot' }) : null, d.recording ? T('Запись: идёт') : T('● Запись')) : null,
      d && d.ok && d.replayAvailable ? h('button', {
        class: 'small' + (d.replayActive ? '' : ' ghost'),
        text: d.replayActive ? T('↻ Буфер: вкл') : T('↻ Буфер: выкл'),
        onclick: function () {
          activeCtx.act(activeCtx.post('/api/obs/studio/replay', { action: d.replayActive ? 'stop' : 'start' })).then(function () { fetchStudio(false); });
        },
      }) : null,
      activeCtx.moduleOn('moments') ? h('button', { class: 'small primary', text: T('★ Момент!'), onclick: activeCtx.markMoment }) : null
    );

    rootEl.appendChild(h('div', { class: 'card hero studio-bar' }, metrics, actions));

    if (!locked) {
      rootEl.appendChild(h('div', { class: 'studio-edit-bar' },
        h('div', { class: 'sw-edit-top' },
          h('span', { text: T('Перетаскивайте блоки, меняйте ширину и высоту кнопками или уголком.') }),
          h('div', { class: 'row' },
            h('button', { class: 'small', text: T('↺ Сбросить'), onclick: function () { saveLayout(defaultLayout()); render(); } }),
            h('button', { class: 'small primary', text: T('🔒 Готово'), onclick: function () { activeCtx.saveSetting('studioLocked', true).then(render); } })
          )
        ),
        h('div', { class: 'sw-preset-row' },
          h('span', { class: 'sw-edit-lbl', text: T('Макет') }),
          [['wide', T('🖥 Горизонтальный')], ['vertBottom', T('📱 Чат снизу')], ['vertSide', T('📱 Чат сбоку')]].map(function (p) {
            return h('button', {
              class: 'small',
              text: p[1],
              onclick: function () { saveLayout(presetLayout(p[0])); render(); },
            });
          })
        ),
        h('div', { class: 'sw-vis-row' },
          h('span', { class: 'sw-edit-lbl', text: T('Блоки') }),
          WIDGET_IDS.map(function (wid) {
            var entry = layout.filter(function (x) { return x.id === wid; })[0];
            var on = entry ? !entry.hidden : true;
            return h('button', {
              type: 'button',
              class: 'pill-toggle' + (on ? ' on' : ''),
              'aria-pressed': on ? 'true' : 'false',
              disabled: on && visibleCount <= 1,
              onclick: function () {
                if (!entry) return;
                if (on && visibleCount <= 1) return;
                entry.hidden = on;
                saveLayout(layout);
                render();
              },
            }, h('span', { class: 'pt-dot', 'aria-hidden': 'true' }), widgetLabel(wid));
          })
        )
      ));
    }

    var board = h('div', { class: 'studio-board' + (locked ? '' : ' unlocked') });
    layout.forEach(function (wCfg, idx) {
      if (wCfg.hidden) return;
      var smCols = wCfg.w >= 5 ? 6 : 3;
      var sizeBadge = h('span', { class: 'sw-size-badge', text: wCfg.w + '×' + wCfg.r });
      var hud = h('div', { class: 'sw-size-hud', hidden: true });
      var card = h('div', {
        class: 'card studio-widget',
        draggable: !locked ? 'true' : null,
        'data-wid': wCfg.id,
        style: 'grid-column:span ' + wCfg.w + ';grid-row:span ' + wCfg.r + ';--sw-sm:' + smCols,
      });

      if (!locked) {
        var moveWidget = function (delta) {
          var targetIdx = idx + delta;
          while (targetIdx >= 0 && targetIdx < layout.length && layout[targetIdx].hidden) targetIdx += delta;
          if (targetIdx < 0 || targetIdx >= layout.length) return;
          var moved = layout.splice(idx, 1)[0];
          layout.splice(targetIdx, 0, moved);
          saveLayout(layout);
          render();
        };
        var stepHeight = function (delta) {
          wCfg.r = clampInt(wCfg.r + delta, 2, 12, wCfg.r);
          saveLayout(layout);
          render();
        };
        card.appendChild(h('div', { class: 'sw-edit-bar' },
          h('span', { class: 'sw-grip', text: '⠿' }),
          sizeBadge,
          [[4, '⅓'], [6, '½'], [8, '⅔'], [12, T('Весь')]].map(function (p) {
            return h('button', {
              class: 'sw-mini-btn' + (wCfg.w === p[0] ? ' active' : ''),
              text: p[1],
              onclick: function (e) { e.stopPropagation(); wCfg.w = p[0]; saveLayout(layout); render(); },
            });
          }),
          h('button', { class: 'sw-mini-btn', title: T('Ниже'), text: '−', disabled: wCfg.r <= 2, onclick: function (e) { e.stopPropagation(); stepHeight(-1); } }),
          h('button', { class: 'sw-mini-btn', title: T('Выше'), text: '+', disabled: wCfg.r >= 12, onclick: function (e) { e.stopPropagation(); stepHeight(1); } }),
          h('button', { class: 'sw-mini-btn', text: '←', disabled: idx === 0, onclick: function (e) { e.stopPropagation(); moveWidget(-1); } }),
          h('button', { class: 'sw-mini-btn', text: '→', disabled: idx === layout.length - 1, onclick: function (e) { e.stopPropagation(); moveWidget(1); } }),
          h('button', {
            class: 'sw-mini-btn hide-btn',
            title: T('Скрыть блок'),
            text: '×',
            disabled: visibleCount <= 1,
            onclick: function (e) { e.stopPropagation(); wCfg.hidden = true; saveLayout(layout); render(); },
          })
        ));
      }

      var content = buildWidgetContent(wCfg.id);
      content.forEach(function (n) { if (n) card.appendChild(n); });

      if (!locked) {
        var handle = h('div', { class: 'sw-resize', role: 'separator', 'aria-label': T('Изменить размер блока') },
          svgEl('svg', { viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round' },
            svgEl('path', { d: 'M11 3L3 11M11 7L7 11' }))
        );
        handle.addEventListener('pointerdown', function (e) {
          e.preventDefault();
          e.stopPropagation();
          handle.setPointerCapture(e.pointerId);
          board.classList.add('is-interacting');
          var rect = board.getBoundingClientRect();
          var gap = 14;
          var isNarrow = window.innerWidth <= 939;
          var cols = isNarrow ? 6 : 12;
          var colPx = (rect.width - gap * (cols - 1)) / cols;
          var rowPx = 108 + gap;
          var sx = e.clientX, sy = e.clientY, sw = wCfg.w, sr = wCfg.r;
          card.classList.add('is-resizing');
          hud.textContent = sw + '×' + sr;
          hud.hidden = false;
          var onMove = function (ev) {
            var dw = Math.round((ev.clientX - sx) / (colPx + gap));
            if (isNarrow) dw = dw * 2;
            var dr = Math.round((ev.clientY - sy) / rowPx);
            wCfg.w = clampInt(sw + dw, 3, 12, sw);
            wCfg.r = clampInt(sr + dr, 2, 12, sr);
            card.style.gridColumn = 'span ' + wCfg.w;
            card.style.gridRow = 'span ' + wCfg.r;
            card.style.setProperty('--sw-sm', String(wCfg.w >= 5 ? 6 : 3));
            hud.textContent = wCfg.w + '×' + wCfg.r;
            sizeBadge.textContent = wCfg.w + '×' + wCfg.r;
          };
          var onEnd = function () {
            handle.removeEventListener('pointermove', onMove);
            handle.removeEventListener('pointerup', onEnd);
            handle.removeEventListener('pointercancel', onEnd);
            card.classList.remove('is-resizing');
            board.classList.remove('is-interacting');
            hud.hidden = true;
            saveLayout(layout);
          };
          handle.addEventListener('pointermove', onMove);
          handle.addEventListener('pointerup', onEnd);
          handle.addEventListener('pointercancel', onEnd);
        });

        card.addEventListener('dragstart', function (e) {
          var t = e.target && e.target.nodeType === 1 ? e.target : null;
          if (t && t.closest('input, button, select, textarea, .sw-resize, iframe')) { e.preventDefault(); return; }
          dragWidgetId = wCfg.id;
          board.classList.add('is-interacting');
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            try { e.dataTransfer.setData('text/plain', wCfg.id); } catch (err) { /* */ }
          }
          card.classList.add('is-dragging');
        });
        card.addEventListener('dragover', function (e) {
          if (!dragWidgetId || dragWidgetId === wCfg.id) return;
          e.preventDefault();
          card.classList.add('is-drop-target');
        });
        card.addEventListener('dragleave', function (e) {
          if (!card.contains(e.relatedTarget)) card.classList.remove('is-drop-target');
        });
        card.addEventListener('drop', function (e) {
          e.preventDefault();
          card.classList.remove('is-drop-target');
          board.classList.remove('is-interacting');
          if (!dragWidgetId || dragWidgetId === wCfg.id) return;
          var fi = -1, ti = -1;
          for (var k = 0; k < layout.length; k++) {
            if (layout[k].id === dragWidgetId) fi = k;
            if (layout[k].id === wCfg.id) ti = k;
          }
          if (fi < 0 || ti < 0 || fi === ti) return;
          var moved = layout.splice(fi, 1)[0];
          layout.splice(ti, 0, moved);
          dragWidgetId = null;
          saveLayout(layout);
          render();
        });
        card.addEventListener('dragend', function () {
          dragWidgetId = null;
          board.classList.remove('is-interacting');
          board.querySelectorAll('.is-dragging, .is-drop-target').forEach(function (el) { el.classList.remove('is-dragging', 'is-drop-target'); });
        });

        card.appendChild(handle);
        card.appendChild(hud);
      }

      board.appendChild(card);
    });
    rootEl.appendChild(board);
  }

  function mount(container, ctx) {
    unmount();
    mounted = true;
    rootEl = container;
    activeCtx = ctx;
    queueSig = '';
    feedSig = '';
    feedWidgetSig = '';
    toolsSig = '';
    document.addEventListener('visibilitychange', onVisibilityChange);
    connectStatsWs();
    render();
    fetchStudio(false);
    pollTimer = setInterval(function () { fetchStudio(true); }, 3000);
    meterTimer = setInterval(pollMeters, 250);
    setTimeout(function () {
      if (!mounted) return;
      if (currentFps() === 60) startVirtualCamPreview();
      else startPreviewLoop();
    }, 350);
  }

  function unmount() {
    mounted = false;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    stopPreviewLoop();
    stopVirtualCamPreview();
    showHiddenSources = false;
    clearInterval(pollTimer); pollTimer = 0;
    clearInterval(meterTimer); meterTimer = 0;
    clearTimeout(stopTimer); stopTimer = 0;
    stopConfirm = false;
    disconnectStatsWs();
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = '';
    }
    previewVideo = null;
    chatIframe = null;
    meterEls = {};
    rootNodes = {};
    rootEl = null;
  }

  window.TABStudio = {
    mount: mount,
    unmount: unmount,
    refreshQueue: function () { if (mounted) updateQueueWidget(true); },
    isMounted: function () { return mounted; },
  };
})();
