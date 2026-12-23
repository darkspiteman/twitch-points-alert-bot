// Twitch Alert Bot — док общего чата (2.1.0 → 2.45.0):
// чат площадок в одной ленте, смайлы 7TV/BTTV/FFZ, закреп сверху, пауза при наведении,
// подсветка упоминаний/слов, карточка зрителя («Досье») с заметками и быстрая модерация Twitch.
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
  var emoteBadge = document.getElementById('emote-badge');
  var hoverPauseBtn = document.getElementById('hover-pause-btn');
  var fontCtl = document.getElementById('font-ctl');
  var fontDecBtn = document.getElementById('font-dec');
  var fontValBtn = document.getElementById('font-val');
  var fontIncBtn = document.getElementById('font-inc');
  var emoteBtn = document.getElementById('emote-btn');
  var emotePicker = document.getElementById('emote-picker');
  var epSearch = document.getElementById('ep-search');
  var epRefreshBtn = document.getElementById('ep-refresh');
  var epCloseBtn = document.getElementById('ep-close');
  var epTabs = document.getElementById('ep-tabs');
  var epBody = document.getElementById('ep-body');
  var pinnedBox = document.getElementById('pinned');
  var pinnedTag = document.getElementById('pinned-tag');
  var pinnedBody = document.getElementById('pinned-body');
  var unpinBtn = document.getElementById('unpin');
  var drawerBg = document.getElementById('drawer-bg');
  var dAv = document.getElementById('d-av');
  var dName = document.getElementById('d-name');
  var dProfile = document.getElementById('d-profile');
  var dMeta = document.getElementById('d-meta');
  var dClose = document.getElementById('d-close');
  var dStats = document.getElementById('d-stats');
  var dModSec = document.getElementById('d-mod-sec');
  var dModLbl = document.getElementById('d-mod-lbl');
  var dModBar = document.getElementById('d-mod-bar');
  var dNoteLbl = document.getElementById('d-note-lbl');
  var dNote = document.getElementById('d-note');
  var dNoteStatus = document.getElementById('d-note-status');
  var dHistLbl = document.getElementById('d-hist-lbl');
  var dHist = document.getElementById('d-hist');

  var MAX = 200;
  var status = null;
  var avail = { twitch: false, youtube: false };
  var chosen = { twitch: true, youtube: true };
  var noteKeys = new Set();
  var hoverPauseLocal = null; // null → берём из настроек бота (status.dock.hoverPause)
  var hovering = false;
  var pausedNew = 0;
  var follow = true;
  var audioCtx = null;
  var currentViewer = null;
  var noteSaveTimer = 0;

  try { var saved = JSON.parse(localStorage.getItem('tab-chat-to') || 'null'); if (saved) chosen = { twitch: saved.twitch !== false, youtube: saved.youtube !== false }; } catch (e) { /* */ }
  try { var hp = localStorage.getItem('tab-chat-hover-pause'); if (hp === '0') hoverPauseLocal = false; else if (hp === '1') hoverPauseLocal = true; } catch (e) { /* */ }

  var sp = new URLSearchParams(location.search);
  if (sp.get('embed') === '1') document.body.classList.add('embed');
  if (sp.get('studio') === '1') document.body.classList.add('studio');

  // ---- Масштаб / размер шрифта чата (сохраняется в localStorage и синхронизируется с «Студией OBS») ----
  var FONT_KEY = 'tab-chat-font-size';
  var FONT_MIN = 11;
  var FONT_MAX = 24;
  var FONT_DEF = 14;
  var fontSize = FONT_DEF;
  function clampFont(v) {
    var n = Math.round(Number(v));
    if (!isFinite(n)) return FONT_DEF;
    return Math.max(FONT_MIN, Math.min(FONT_MAX, n));
  }
  try {
    var savedFs = localStorage.getItem(FONT_KEY);
    if (savedFs !== null) fontSize = clampFont(savedFs);
  } catch (e) { /* */ }
  function applyFontSize(px, save) {
    fontSize = clampFont(px);
    document.documentElement.style.setProperty('--chat-fs', fontSize + 'px');
    fontValBtn.textContent = String(fontSize);
    fontDecBtn.disabled = fontSize <= FONT_MIN;
    fontIncBtn.disabled = fontSize >= FONT_MAX;
    if (save) {
      try { localStorage.setItem(FONT_KEY, String(fontSize)); } catch (e) { /* */ }
    }
    if (follow && !(hovering && isHoverPauseOn())) toBottom();
  }
  applyFontSize(fontSize, false);
  fontDecBtn.addEventListener('click', function () { applyFontSize(fontSize - 1, true); });
  fontIncBtn.addEventListener('click', function () { applyFontSize(fontSize + 1, true); });
  fontValBtn.addEventListener('click', function () { applyFontSize(FONT_DEF, true); });
  window.addEventListener('storage', function (e) {
    if (e.key === FONT_KEY && e.newValue !== null) applyFontSize(e.newValue, false);
  });

  // ---- Эмоут-пикер: Twitch, 7TV, BTTV, FFZ и обычные эмодзи ----
  var RECENT_KEY = 'tab-chat-recent-emotes';
  var EMOJI_GROUPS = [
    {
      key: 'epEmojiFaces',
      items: [
        ['😀', 'grin smile радость улыбка'], ['😄', 'happy laugh смех счастье'], ['😁', 'grin зубы улыбка'],
        ['😂', 'joy lol lmao слёзы смех ржу'], ['🤣', 'rofl смех истерика'], ['😊', 'blush warm мило улыбка'],
        ['😉', 'wink подмигивание'], ['😎', 'cool sunglasses крутой очки'], ['🥳', 'party celebrate праздник ура'],
        ['🤩', 'star eyes восторг вау'], ['😍', 'love heart eyes любовь'], ['🥰', 'love adore нежность'],
        ['😘', 'kiss поцелуй'], ['😏', 'smirk ухмылка хитрый'], ['🤔', 'think hmm думаю хмм'],
        ['🤨', 'raised eyebrow скепсис'], ['🙄', 'eyeroll закатил глаза'], ['😴', 'sleep zzz спать скучно'],
        ['😮', 'wow open mouth ого удивление'], ['😲', 'shock шок'], ['😳', 'flushed смущение'],
        ['😱', 'scream horror крик страх'], ['🤯', 'mind blown взрыв мозга'], ['🥺', 'pleading милый пожалуйста'],
        ['😢', 'sad cry грусть слеза'], ['😭', 'sob crying рыдаю'], ['😤', 'steam angry злость'],
        ['😡', 'angry mad злой гнев'], ['🤡', 'clown клоун'], ['💀', 'skull dead череп умер'],
        ['👻', 'ghost призрак бу'], ['😈', 'devil imp черт дьявол'], ['🤩', 'wow'],
      ],
    },
    {
      key: 'epEmojiGestures',
      items: [
        ['👍', 'thumbs up like класс лайк ок'], ['👎', 'thumbs down dislike дизлайк'], ['👏', 'clap applause аплодисменты браво'],
        ['🙌', 'hype hands ура хайп'], ['🙏', 'please thanks pray спасибо пожалуйста'], ['🤝', 'handshake gg договор спасибо'],
        ['💪', 'strong muscle сила мощь'], ['✌️', 'peace victory мир победа'], ['🤞', 'luck fingers удача'],
        ['🤟', 'rock love рок'], ['👋', 'wave hi hello bye привет пока'], ['👀', 'eyes look глаза смотрю'],
        ['🫶', 'heart hands сердце руки'], ['❤️', 'heart red love сердце любовь'], ['💜', 'purple heart twitch фиолетовое сердце'],
        ['💙', 'blue heart синее сердце'], ['💚', 'green heart зелёное сердце'], ['🖤', 'black heart чёрное сердце'],
        ['🔥', 'fire lit hot огонь топ'], ['✨', 'sparkles magic блеск искра'], ['💯', '100 hundred сотка'],
        ['⚡', 'zap lightning молния'], ['💥', 'boom взрыв'], ['🎉', 'confetti tada праздник'],
        ['🌹', 'rose роза'], ['👑', 'crown king корона король'], ['🌟', 'star звезда'],
        ['⭐', 'star звезда'], ['💢', 'anger злость'], ['❗', 'alert exclamation внимание'],
      ],
    },
    {
      key: 'epEmojiStream',
      items: [
        ['🎮', 'game controller gaming игра геймпад'], ['🕹️', 'joystick retro джойстик ретро'], ['🏆', 'trophy win cup трофей кубок победа'],
        ['🥇', 'gold first medal золото'], ['🥈', 'silver medal серебро'], ['🥉', 'bronze medal бронза'],
        ['🎯', 'target aim цель точность'], ['⚔️', 'sword duel бой дуэль меч'], ['🛡️', 'shield defence щит'],
        ['🎲', 'dice random кубик рандом'], ['🃏', 'joker card карта'], ['🐉', 'dragon boss дракон босс'],
        ['🐺', 'wolf волк'], ['🦊', 'fox лиса'], ['☕', 'coffee tea кофе чай'],
        ['🍕', 'pizza пицца'], ['🍿', 'popcorn попкорн'], ['🎧', 'headphones music наушники музыка'],
        ['🎤', 'mic microphone микрофон'], ['🎬', 'clip movie action момент клип кино'], ['📌', 'pin закреп'],
        ['🚀', 'rocket hype ракета'], ['💎', 'gem diamond алмаз'], ['🔔', 'bell alert звонок'],
        ['🔊', 'sound loud звук'], ['🔇', 'mute тихо'], ['💤', 'zzz afk афк'],
      ],
    },
  ];
  // Убираем случайные дубли в группах эмодзи.
  EMOJI_GROUPS.forEach(function (g) {
    var seen = {};
    g.items = g.items.filter(function (it) {
      if (seen[it[0]]) return false;
      seen[it[0]] = true;
      return true;
    });
  });

  var emoteData = null;
  var emoteDataAt = 0;
  var emoteLoading = false;
  var lastEmoteCatalogTs = 0;
  var epOpen = false;
  var epTab = 'twitch';
  var epTabPicked = false;
  var loadedUrls = {};
  var failedUrls = {};
  var epPreloaded = false;

  function pickerUrl(url) {
    if (!url) return '';
    if (url.indexOf('static-cdn.jtvnw.net/') >= 0) return url.replace(/\/2\.0$/, '/1.0');
    if (url.indexOf('cdn.7tv.app/') >= 0) return url.replace(/\/2x\.webp$/, '/1x.webp');
    if (url.indexOf('cdn.betterttv.net/') >= 0) return url.replace(/\/2x$/, '/1x');
    if (url.indexOf('cdn.frankerfacez.com/') >= 0) return url.replace(/\/2$/, '/1');
    return url;
  }

  function loadRecentEmotes() {
    try {
      var raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter(function (x) { return x && typeof x.code === 'string' && x.code; }).slice(0, 24) : [];
    } catch (e) { return []; }
  }
  function saveRecentEmote(entry) {
    var list = loadRecentEmotes().filter(function (x) { return x.code !== entry.code; });
    list.unshift({ code: entry.code, url: entry.url || '' });
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 24))); } catch (e) { /* */ }
  }

  function loadEmoteList(forceRefresh) {
    if (emoteLoading) return;
    emoteLoading = true;
    if (epOpen) renderEmotePicker();
    var p = forceRefresh
      ? fetch('/api/chat/emotes/refresh', { method: 'POST', headers: { 'x-tab-request': '1' } }).catch(function () { /* */ })
      : Promise.resolve();
    p.then(function () { return fetch('/api/chat/emotes', { cache: 'no-store' }); })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (j) {
          emoteData = j;
          emoteDataAt = Date.now();
          if (!epTabPicked) {
            var twCount = ((j.twitch && j.twitch.channel) || []).length + ((j.twitch && j.twitch.global) || []).length;
            var s7Count = ((j['7tv'] && j['7tv'].channel) || []).length + ((j['7tv'] && j['7tv'].global) || []).length;
            var bCount = ((j.bttv && j.bttv.channel) || []).length + ((j.bttv && j.bttv.global) || []).length;
            var fCount = ((j.ffz && j.ffz.channel) || []).length + ((j.ffz && j.ffz.global) || []).length;
            epTab = twCount ? 'twitch' : s7Count ? '7tv' : bCount ? 'bttv' : fCount ? 'ffz' : 'emoji';
          }
        }
      })
      .catch(function () { /* */ })
      .then(function () {
        emoteLoading = false;
        if (epOpen) renderEmotePicker();
      });
  }

  function providerCount(key) {
    if (!emoteData || !emoteData[key]) return 0;
    return (emoteData[key].channel || []).length + (emoteData[key].global || []).length;
  }

  function insertEmote(entry) {
    var code = entry.code;
    if (!code) return;
    var val = input.value;
    var start = typeof input.selectionStart === 'number' ? input.selectionStart : val.length;
    var end = typeof input.selectionEnd === 'number' ? input.selectionEnd : val.length;
    var before = val.slice(0, start);
    var after = val.slice(end);
    var pre = before && !/\s$/.test(before) ? ' ' : '';
    var post = after && /^\s/.test(after) ? '' : ' ';
    var piece = pre + code + post;
    input.value = before + piece + after;
    var pos = before.length + piece.length;
    draftRevision++;
    hint();
    saveRecentEmote(entry);
    input.focus();
    try { input.setSelectionRange(pos, pos); } catch (e) { /* */ }
    if (epTab === 'recent' && !epSearch.value.trim()) renderEmotePicker();
  }

  function makeEmoteTile(entry) {
    var b = el('button', 'ep-item');
    b.type = 'button';
    b.title = entry.code + ' — ' + t('epHintClick');
    b.setAttribute('aria-label', entry.code);
    if (entry.url) {
      var codeSpan = el('span', 'ep-code', entry.code);
      b.appendChild(codeSpan);
      var src = pickerUrl(entry.url);
      if (failedUrls[src]) {
        b.classList.add('ep-text');
      } else {
        var img = document.createElement('img');
        img.width = 28;
        img.height = 28;
        img.alt = entry.code;
        img.decoding = 'async';
        var done = false;
        var timer = setTimeout(function () {
          if (done || b.classList.contains('loaded')) return;
          done = true;
          failedUrls[src] = true;
          if (img.parentNode) img.parentNode.removeChild(img);
          b.classList.add('ep-text');
        }, 3500);
        img.addEventListener('load', function () {
          if (done) return;
          done = true;
          clearTimeout(timer);
          loadedUrls[src] = true;
          b.classList.add('loaded');
        });
        img.addEventListener('error', function () {
          if (done) return;
          done = true;
          clearTimeout(timer);
          failedUrls[src] = true;
          if (img.parentNode) img.parentNode.removeChild(img);
          b.classList.add('ep-text');
        });
        b.appendChild(img);
        img.src = src;
        if (loadedUrls[src] && img.complete && img.naturalWidth > 0) {
          done = true;
          clearTimeout(timer);
          b.classList.add('loaded');
        }
      }
    } else {
      b.textContent = entry.code;
    }
    b.addEventListener('click', function () { insertEmote(entry); });
    return b;
  }

  function appendEmoteSection(title, items) {
    if (!items || !items.length) return;
    var sec = el('div');
    if (title) sec.appendChild(el('div', 'ep-sec-title', title));
    var grid = el('div', 'ep-grid');
    sec.appendChild(grid);
    var BATCH = 60;
    var shown = 0;
    var moreBtn = null;
    function renderMore() {
      var end = Math.min(items.length, shown + BATCH);
      for (var i = shown; i < end; i++) grid.appendChild(makeEmoteTile(items[i]));
      shown = end;
      var left = items.length - shown;
      if (left > 0) {
        if (!moreBtn) {
          moreBtn = el('button', 'ep-more-btn');
          moreBtn.type = 'button';
          moreBtn.addEventListener('click', renderMore);
          sec.appendChild(moreBtn);
        }
        moreBtn.textContent = t('epMore', [left]);
      } else if (moreBtn && moreBtn.parentNode) {
        moreBtn.parentNode.removeChild(moreBtn);
        moreBtn = null;
      }
    }
    renderMore();
    epBody.appendChild(sec);
  }

  function renderEmotePicker() {
    while (epTabs.firstChild) epTabs.removeChild(epTabs.firstChild);
    while (epBody.firstChild) epBody.removeChild(epBody.firstChild);

    var recent = loadRecentEmotes();
    var tabs = [
      { id: 'recent', label: '🕒', title: t('epRecent'), cnt: recent.length },
      { id: 'twitch', label: 'Twitch', title: 'Twitch', cnt: providerCount('twitch') },
      { id: '7tv', label: '7TV', title: '7TV', cnt: providerCount('7tv') },
      { id: 'bttv', label: 'BTTV', title: 'BTTV', cnt: providerCount('bttv') },
      { id: 'ffz', label: 'FFZ', title: 'FFZ', cnt: providerCount('ffz') },
      { id: 'emoji', label: '😀', title: t('epEmoji'), cnt: 0 },
    ];
    tabs.forEach(function (tb) {
      var btn = el('button', 'ep-tab');
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.title = tb.title;
      btn.setAttribute('aria-selected', epTab === tb.id && !epSearch.value.trim() ? 'true' : 'false');
      btn.appendChild(document.createTextNode(tb.label));
      if (tb.cnt > 0) btn.appendChild(el('span', 'ep-cnt', String(tb.cnt)));
      btn.addEventListener('click', function () {
        epTab = tb.id;
        epTabPicked = true;
        epSearch.value = '';
        renderEmotePicker();
      });
      epTabs.appendChild(btn);
    });

    var q = epSearch.value.trim().toLowerCase();
    if (q) {
      var seen = {};
      var hits = [];
      ['twitch', '7tv', 'bttv', 'ffz'].forEach(function (p) {
        if (!emoteData || !emoteData[p]) return;
        (emoteData[p].channel || []).concat(emoteData[p].global || []).forEach(function (it) {
          if (hits.length >= 150 || seen[it.code]) return;
          if (it.code.toLowerCase().indexOf(q) >= 0) {
            seen[it.code] = true;
            hits.push(it);
          }
        });
      });
      EMOJI_GROUPS.forEach(function (g) {
        g.items.forEach(function (it) {
          if (hits.length >= 150 || seen[it[0]]) return;
          if (it[0].indexOf(q) >= 0 || it[1].toLowerCase().indexOf(q) >= 0) {
            seen[it[0]] = true;
            hits.push({ code: it[0], url: '' });
          }
        });
      });
      if (!hits.length) {
        epBody.appendChild(el('div', 'ep-note', emoteLoading ? t('epLoading') : t('epNoMatch')));
      } else {
        appendEmoteSection('', hits);
      }
      epBody.appendChild(el('div', 'ep-hint', t('epHintClick')));
      return;
    }

    if (epTab === 'recent') {
      if (!recent.length) epBody.appendChild(el('div', 'ep-note', t('epEmpty')));
      else appendEmoteSection(t('epRecent'), recent);
      return;
    }

    if (epTab === 'emoji') {
      EMOJI_GROUPS.forEach(function (g) {
        appendEmoteSection(t(g.key), g.items.map(function (it) { return { code: it[0], url: '' }; }));
      });
      return;
    }

    if (emoteLoading && !emoteData) {
      epBody.appendChild(el('div', 'ep-note', t('epLoading')));
      return;
    }
    var prov = emoteData && emoteData[epTab];
    var ch = (prov && prov.channel) || [];
    var gl = (prov && prov.global) || [];
    if (!ch.length && !gl.length) {
      if (epTab === 'twitch' && status && status.twitch && !status.twitch.loggedIn) {
        epBody.appendChild(el('div', 'ep-note', t('epNeedTwitch')));
      } else {
        epBody.appendChild(el('div', 'ep-note', emoteLoading ? t('epLoading') : t('epEmpty')));
      }
      return;
    }
    if (ch.length) appendEmoteSection(t('epChannel'), ch);
    if (gl.length) appendEmoteSection(t('epGlobal'), gl);
    epBody.appendChild(el('div', 'ep-hint', t('epHintClick')));
  }

  function setEmotePickerOpen(open) {
    epOpen = Boolean(open);
    emotePicker.hidden = !epOpen;
    emoteBtn.setAttribute('aria-expanded', epOpen ? 'true' : 'false');
    if (epOpen) {
      if (!emoteData || Date.now() - emoteDataAt > 300000) loadEmoteList(false);
      renderEmotePicker();
      setTimeout(function () { try { epSearch.focus(); } catch (e) { /* */ } }, 10);
    }
  }

  emoteBtn.addEventListener('click', function (e) { e.stopPropagation(); setEmotePickerOpen(!epOpen); });
  emotePicker.addEventListener('click', function (e) { e.stopPropagation(); });
  epCloseBtn.addEventListener('click', function () { setEmotePickerOpen(false); input.focus(); });
  epRefreshBtn.addEventListener('click', function () {
    loadedUrls = {};
    failedUrls = {};
    loadEmoteList(true);
  });
  epSearch.addEventListener('input', renderEmotePicker);
  document.addEventListener('click', function (e) {
    if (!epOpen) return;
    if (emotePicker.contains(e.target) || emoteBtn.contains(e.target)) return;
    setEmotePickerOpen(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && epOpen) {
      setEmotePickerOpen(false);
      input.focus();
    }
  });

  // Ссылки на другие площадки — как на сервере (src/chat.ts): в Twitch такое сообщение не уйдёт.
  var OTHER = /(?:^|[^a-z0-9-])(?:(?:www\.|m\.)?youtube\.com|youtu\.be|kick\.com|vkvideo\.ru|live\.vkvideo\.ru|vkplay\.live|live\.vkplay\.ru|vk\.com\/video|trovo\.live|rumble\.com|tiktok\.com|goodgame\.ru|wasd\.tv)\b/i;

  function isHoverPauseOn() {
    if (hoverPauseLocal !== null) return hoverPauseLocal;
    return !(status && status.dock && status.dock.hoverPause === false);
  }

  function updateHoverPauseBtn() {
    var on = isHoverPauseOn();
    hoverPauseBtn.hidden = !!(status && status.multichat === false);
    hoverPauseBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    hoverPauseBtn.textContent = t('hoverPauseBtn');
    hoverPauseBtn.title = on ? t('hoverPauseOn') : t('hoverPauseOff');
  }

  hoverPauseBtn.addEventListener('click', function () {
    hoverPauseLocal = !isHoverPauseOn();
    try { localStorage.setItem('tab-chat-hover-pause', hoverPauseLocal ? '1' : '0'); } catch (e) { /* */ }
    updateHoverPauseBtn();
    if (!hoverPauseLocal && hovering && follow) toBottom();
  });

  function atBottom() { return list.scrollHeight - list.scrollTop - list.clientHeight < 40; }
  function updateMoreButton() {
    if (hovering && isHoverPauseOn() && pausedNew > 0) {
      more.textContent = t('pausedMore', [pausedNew]);
      more.classList.add('paused');
      more.hidden = false;
    } else if (!follow) {
      more.textContent = t('more');
      more.classList.remove('paused');
      more.hidden = false;
    } else {
      more.hidden = true;
      more.classList.remove('paused');
    }
  }
  function toBottom() {
    list.scrollTop = list.scrollHeight;
    pausedNew = 0;
    follow = true;
    updateMoreButton();
  }

  list.addEventListener('scroll', function () {
    follow = atBottom();
    if (follow && (!hovering || !isHoverPauseOn())) { pausedNew = 0; }
    updateMoreButton();
  });
  list.addEventListener('mouseenter', function () {
    hovering = true;
  });
  list.addEventListener('mouseleave', function () {
    hovering = false;
    if (isHoverPauseOn() && follow && pausedNew > 0) toBottom();
    else updateMoreButton();
  });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (follow && !(hovering && isHoverPauseOn())) toBottom(); });
  more.addEventListener('click', toBottom);

  // ---- Закреплённое сообщение сверху дока ----
  function renderPin(pin) {
    if (!pin || !pin.text) {
      pinnedBox.hidden = true;
      return;
    }
    pinnedTag.textContent = t('pinTag');
    while (pinnedBody.firstChild) pinnedBody.removeChild(pinnedBody.firstChild);
    if (pin.user) {
      pinnedBody.appendChild(el('b', '', pin.user + ': '));
    }
    pinnedBody.appendChild(document.createTextNode(pin.text));
    pinnedBox.hidden = false;
  }
  function setPin(pin) {
    try {
      if (pin) sessionStorage.setItem('tab-chat-pin', JSON.stringify(pin));
      else sessionStorage.removeItem('tab-chat-pin');
    } catch (e) { /* */ }
    renderPin(pin);
  }
  try {
    var savedPin = JSON.parse(sessionStorage.getItem('tab-chat-pin') || 'null');
    if (savedPin) renderPin(savedPin);
  } catch (e) { /* */ }
  unpinBtn.addEventListener('click', function () { setPin(null); });

  // ---- Подсветка упоминаний и ключевых слов ----
  function shouldHighlight(m) {
    if (!status || !status.dock || !status.dock.highlight || m.history || m.kind === 'event') return false;
    var text = String(m.text || '').toLowerCase();
    if (!text) return false;
    var caster = String(status.dock.broadcaster || '').trim().toLowerCase();
    if (caster && m.login && m.login.toLowerCase() === caster) return false;
    if (caster && text.indexOf('@' + caster) >= 0) return true;
    var raw = String(status.dock.highlightWords || '');
    if (!raw.trim()) return false;
    var words = raw.split(/[,\r\n]+/).map(function (w) { return w.trim().toLowerCase(); }).filter(function (w) { return w.length >= 2; });
    for (var i = 0; i < words.length; i++) {
      if (text.indexOf(words[i]) >= 0) return true;
    }
    return false;
  }

  function playHighlightBeep() {
    if (!status || !status.dock || !status.dock.highlightSound) return;
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var now = audioCtx.currentTime;
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.setValueAtTime(880, now + 0.08);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.25);
    } catch (e) { /* */ }
  }

  function syncNoteIndicators() {
    Array.prototype.forEach.call(list.querySelectorAll('.msg'), function (row) {
      var key = (row.dataset.platform || '') + ':' + (row.dataset.userKey || '');
      var ic = row.querySelector('.note-ic');
      if (ic) ic.hidden = !noteKeys.has(key);
    });
  }

  function showEmpty() {
    if (!list.querySelector('.msg') && !list.querySelector('.empty')) list.appendChild(el('div', 'empty', t('empty')));
  }

  function formatDurationShort(sec) {
    if (sec >= 3600) return Math.round(sec / 3600) + (C.lang() === 'en' ? 'h' : ' ч');
    if (sec >= 60) return Math.round(sec / 60) + (C.lang() === 'en' ? 'm' : ' мин');
    return sec + (C.lang() === 'en' ? 's' : ' с');
  }

  function runModAction(payload, okMessage) {
    return fetch('/api/chat/mod/action', {
      method: 'POST',
      headers: { 'x-tab-request': '1', 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j; }); })
      .then(function (j) {
        setResult(typeof okMessage === 'function' ? okMessage(j) : okMessage, 'ok');
        return j;
      })
      .catch(function (e) {
        setResult(e.message || 'Error', 'bad');
        throw e;
      });
  }

  function add(m, stick, isLiveNew) {
    var e = list.querySelector('.empty');
    if (e) list.removeChild(e);
    var uKey = C.userKeyOf(m);
    var hasNote = noteKeys.has(m.platform + ':' + uKey);
    var row = C.messageEl(m, { badges: true, interactive: true, hasNote: hasNote });
    if (shouldHighlight(m)) {
      row.classList.add('hi');
      if (isLiveNew) playHighlightBeep();
    }
    Array.prototype.forEach.call(row.querySelectorAll('img'), function (img) {
      img.addEventListener('load', function () { if (follow && !(hovering && isHoverPauseOn())) toBottom(); });
    });
    if (m.translation) row.appendChild(el('div', 'translation', m.translation));

    // Клик по нику или иконке заметки → Досье зрителя
    var openViewer = function () {
      openDossier({ platform: m.platform, userId: m.userId || '', login: m.login || '', user: m.user || '', color: C.nickColor(m), messageId: m.id, messageText: m.text });
    };
    var nb = row.querySelector('.nick-btn');
    if (nb) nb.addEventListener('click', openViewer);
    var ni = row.querySelector('.note-ic');
    if (ni) ni.addEventListener('click', openViewer);

    // Быстрые кнопки на строке при наведении (📌 Закрепить + для Twitch 🗑 Удалить / ⏱ 10 мин)
    if (m.kind !== 'event') {
      var quick = el('div', 'quick');
      var pinBtn = el('button', 'qbtn', '📌');
      pinBtn.type = 'button';
      pinBtn.title = t('pinBtn');
      pinBtn.setAttribute('aria-label', t('pinBtn'));
      pinBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        setPin({ user: m.user, text: m.text });
        setResult(t('pinnedOk'), 'ok');
      });
      quick.appendChild(pinBtn);

      if (m.platform === 'twitch') {
        var delBtn = el('button', 'qbtn danger', '🗑');
        delBtn.type = 'button';
        delBtn.title = t('delBtn');
        delBtn.setAttribute('aria-label', t('delBtn'));
        delBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          void runModAction({ action: 'delete', messageId: m.id, user: m.user, login: m.login }, t('modOkDel')).catch(function () {});
        });
        quick.appendChild(delBtn);

        if (!(m.badges && m.badges.indexOf('broadcaster') >= 0)) {
          var toBtn = el('button', 'qbtn danger', '⏱');
          toBtn.type = 'button';
          toBtn.title = t('toBtn');
          toBtn.setAttribute('aria-label', t('toBtn'));
          toBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            void runModAction({ action: 'timeout', userId: m.userId, login: m.login, user: m.user, durationSec: 600 }, t('modOkTo', [m.user, formatDurationShort(600)])).catch(function () {});
          });
          quick.appendChild(toBtn);
        }
      }
      row.appendChild(quick);
    }

    list.appendChild(row);
    var rows = list.querySelectorAll('.msg');
    for (var i = 0; i < rows.length - MAX; i++) list.removeChild(rows[i]);

    if (hovering && isHoverPauseOn() && isLiveNew) {
      pausedNew++;
      updateMoreButton();
    } else if (stick) {
      toBottom();
    } else {
      follow = false;
      updateMoreButton();
    }
  }

  // ---- Карточка зрителя («Досье») ----
  function closeDossier() {
    drawerBg.hidden = true;
    currentViewer = null;
    clearTimeout(noteSaveTimer);
  }
  dClose.addEventListener('click', closeDossier);
  drawerBg.addEventListener('click', function (ev) { if (ev.target === drawerBg) closeDossier(); });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && !drawerBg.hidden) closeDossier(); });

  function formatDate(v) {
    if (!v) return '';
    try {
      var dt = new Date(v);
      return dt.toLocaleDateString(C.lang() === 'en' ? 'en-US' : 'ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) { return ''; }
  }
  function formatTime(ts) {
    try {
      var d = new Date(ts);
      var today = new Date();
      var sameDay = d.getDate() === today.getDate() && d.getMonth() === today.getMonth() && d.getFullYear() === today.getFullYear();
      if (sameDay) return d.toLocaleTimeString(C.lang() === 'en' ? 'en-US' : 'ru-RU', { hour: '2-digit', minute: '2-digit' });
      return d.toLocaleDateString(C.lang() === 'en' ? 'en-US' : 'ru-RU', { day: 'numeric', month: 'short' });
    } catch (e) { return ''; }
  }
  function formatTier(tier) {
    if (tier === '3000') return '3';
    if (tier === '2000') return '2';
    return '1';
  }
  function formatDonations(d) {
    if (!d) return '0';
    var parts = [];
    if (d.byCurrency) {
      Object.keys(d.byCurrency).forEach(function (cur) {
        var val = Math.round(d.byCurrency[cur]);
        if (val > 0) parts.push(val + ' ' + (cur === 'RUB' ? '₽' : cur));
      });
    }
    if (d.bits > 0) parts.push(d.bits + ' bits');
    return parts.length ? parts.join(' · ') : '0';
  }

  function statTile(val, label) {
    var box = el('div', 'd-stat');
    box.appendChild(el('b', '', val));
    box.appendChild(el('span', '', label));
    return box;
  }

  function renderDossier(v, ctx) {
    currentViewer = { platform: v.platform, userKey: v.userKey, userId: v.userId, login: v.login, user: v.user, messageId: ctx.messageId, messageText: ctx.messageText };
    dAv.textContent = (v.user || '?').slice(0, 1).toUpperCase();
    dName.textContent = v.user || v.login || v.userId;
    dName.style.color = ctx.color || '';
    if (v.profileUrl) {
      dProfile.href = v.profileUrl;
      dProfile.textContent = t('dProfile');
      dProfile.hidden = false;
    } else dProfile.hidden = true;

    if (v.platform === 'twitch') {
      var metaParts = ['Twitch'];
      metaParts.push(v.followedAt ? t('dFollower', [formatDate(v.followedAt)]) : t('dNotFollower'));
      if (v.sub && v.sub.active) {
        metaParts.push(v.sub.isGift ? t('dSubGift', [formatTier(v.sub.tier)]) : t('dSub', [formatTier(v.sub.tier)]));
      }
      dMeta.textContent = metaParts.join(' · ');
    } else if (v.platform === 'youtube') {
      dMeta.textContent = t('dYtMeta');
    } else {
      dMeta.textContent = v.platform.toUpperCase();
    }

    while (dStats.firstChild) dStats.removeChild(dStats.firstChild);
    dStats.appendChild(statTile(v.platform === 'twitch' ? String((v.redemptions && v.redemptions.count) || 0) : '—', t('dRedeems')));
    dStats.appendChild(statTile(String(v.modCount || 0), t('dMods')));

    dModLbl.textContent = t('dModTitle');
    while (dModBar.firstChild) dModBar.removeChild(dModBar.firstChild);
    if (v.platform === 'twitch') {
      dModSec.hidden = false;
      var mkBtn = function (label, cls, fn, disabled) {
        var b = el('button', 'mbtn' + (cls ? ' ' + cls : ''), label);
        b.type = 'button';
        b.disabled = !!disabled;
        b.addEventListener('click', fn);
        dModBar.appendChild(b);
        return b;
      };
      var canTo = !!(v.canModerate && v.canModerate.timeout);
      var canDel = !!(v.canModerate && v.canModerate.delete);
      [60, 600, 3600].forEach(function (sec, idx) {
        var lbl = idx === 0 ? t('dTo1m') : idx === 1 ? t('dTo10m') : t('dTo1h');
        mkBtn(lbl, 'warn', function () {
          void runModAction({ action: 'timeout', userId: v.userId, login: v.login, user: v.user, durationSec: sec }, t('modOkTo', [v.user, formatDurationShort(sec)])).catch(function () {});
        }, !canTo);
      });
      var armed = false;
      var banBtn = mkBtn(t('dBan'), 'bad', function () {
        if (!armed) {
          armed = true;
          banBtn.classList.add('armed');
          banBtn.textContent = t('dBanArm');
          return;
        }
        armed = false;
        banBtn.classList.remove('armed');
        banBtn.textContent = t('dBan');
        void runModAction({ action: 'ban', userId: v.userId, login: v.login, user: v.user }, t('modOkBan', [v.user]))
          .then(function () { closeDossier(); }).catch(function () {});
      }, !canTo);
      mkBtn(t('dUnban'), '', function () {
        void runModAction({ action: 'unban', userId: v.userId, login: v.login, user: v.user }, t('modOkUnban', [v.user])).catch(function () {});
      }, !canTo);
      mkBtn(t('dPermit'), 'good', function () {
        void runModAction({ action: 'permit', login: v.login, user: v.user }, function (j) { return t('modOkPermit', [v.user, j.sec || 60]); }).catch(function () {});
      }, false);
      if (ctx.messageId) {
        mkBtn(t('dDelMsg'), 'bad', function () {
          void runModAction({ action: 'delete', messageId: ctx.messageId, user: v.user, login: v.login }, t('modOkDel')).catch(function () {});
        }, !canDel);
      }
      if (ctx.messageText) {
        mkBtn(t('dPinMsg'), '', function () {
          setPin({ user: v.user, text: ctx.messageText });
          setResult(t('pinnedOk'), 'ok');
        }, false);
      }
    } else {
      dModSec.hidden = !ctx.messageText;
      if (ctx.messageText) {
        var pb = el('button', 'mbtn', t('dPinMsg'));
        pb.type = 'button';
        pb.addEventListener('click', function () { setPin({ user: v.user, text: ctx.messageText }); setResult(t('pinnedOk'), 'ok'); });
        dModBar.appendChild(pb);
      }
    }

    dNoteLbl.textContent = t('dNoteTitle');
    dNote.placeholder = t('dNotePh');
    dNote.value = v.note || '';
    dNoteStatus.textContent = '';

    dHistLbl.textContent = v.historySource === 'local' ? t('dHistLocal') : t('dHistMem');
    while (dHist.firstChild) dHist.removeChild(dHist.firstChild);
    var msgs = v.messages || [];
    if (!msgs.length) {
      dHist.appendChild(el('div', 'empty', t('dHistEmpty')));
    } else {
      msgs.forEach(function (hm) {
        var r = el('div', 'd-hist-row' + (hm.deleted ? ' del' : ''));
        r.appendChild(el('span', 'd-hist-t', formatTime(hm.ts)));
        var tx = el('span', 'd-hist-txt');
        if (hm.deleted) tx.appendChild(el('span', 'd-hist-del', t('dDeleted')));
        tx.appendChild(document.createTextNode(hm.text));
        r.appendChild(tx);
        dHist.appendChild(r);
      });
    }
  }

  function openDossier(ctx) {
    drawerBg.hidden = false;
    dAv.textContent = (ctx.user || '?').slice(0, 1).toUpperCase();
    dName.textContent = ctx.user || ctx.login || ctx.userId;
    dName.style.color = ctx.color || '';
    dProfile.hidden = true;
    dMeta.textContent = t('dLoading');
    dModSec.hidden = true;
    while (dStats.firstChild) dStats.removeChild(dStats.firstChild);
    while (dHist.firstChild) dHist.removeChild(dHist.firstChild);
    dNote.value = '';
    dNoteStatus.textContent = '';

    var qs = new URLSearchParams({
      platform: ctx.platform || 'twitch',
      userId: ctx.userId || '',
      login: ctx.login || '',
      user: ctx.user || '',
    });
    fetch('/api/chat/viewer?' + qs.toString(), { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j; }); })
      .then(function (j) {
        if (!drawerBg.hidden && j.viewer) renderDossier(j.viewer, ctx);
      })
      .catch(function (e) {
        dMeta.textContent = e.message || 'Error';
      });
  }

  dNote.addEventListener('input', function () {
    if (!currentViewer) return;
    var snap = { platform: currentViewer.platform, userKey: currentViewer.userKey, userName: currentViewer.user, note: dNote.value };
    dNoteStatus.textContent = t('dNoteSaving');
    clearTimeout(noteSaveTimer);
    noteSaveTimer = setTimeout(function () {
      fetch('/api/chat/viewer/note', {
        method: 'PUT',
        headers: { 'x-tab-request': '1', 'content-type': 'application/json' },
        body: JSON.stringify(snap),
      })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j; }); })
        .then(function (j) {
          if (j.noteKeys) { noteKeys = new Set(j.noteKeys); syncNoteIndicators(); }
          dNoteStatus.textContent = snap.note.trim() ? t('dNoteSaved') : t('dNoteCleared');
        })
        .catch(function (e) { dNoteStatus.textContent = e.message || 'Error'; });
    }, 350);
  });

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

    // 2.10.0: модуль «Общий чат» выключен в панели бота — только короткая заметка, лента и отправка не работают.
    var modOff = status.multichat === false;
    ['pf-twitch', 'pf-youtube', 'screen'].forEach(function (id) { document.getElementById(id).hidden = modOff || id === 'screen' && status.overlay === 'off'; });
    updateHoverPauseBtn();
    if (modOff) draftRevision++;
    translateButton.hidden = modOff;
    if (!modOff && input.disabled) translateButton.disabled = false;
    input.disabled = modOff;
    if (modOff) {
      emoteBadge.hidden = true;
      note(t('modOff'), true);
      avail.twitch = false; avail.youtube = false;
      while (targetsBox.firstChild) targetsBox.removeChild(targetsBox.firstChild);
      sendBtn.disabled = true;
      return;
    }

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

    // 2.45.0: бейдж загруженных смайлов 7TV / BTTV / FFZ
    var em = status.emotes;
    if (em && em.lastUpdated && em.lastUpdated > lastEmoteCatalogTs) {
      lastEmoteCatalogTs = em.lastUpdated;
      emoteDataAt = 0;
    }
    if (em && em.counts) {
      var activeProviders = [];
      if (em.sevenTv && em.counts.sevenTv > 0) activeProviders.push('7TV');
      if (em.bttv && em.counts.bttv > 0) activeProviders.push('BTTV');
      if (em.ffz && em.counts.ffz > 0) activeProviders.push('FFZ');
      if (activeProviders.length) {
        emoteBadge.textContent = activeProviders.join(' · ');
        emoteBadge.title = t('emotesTitle', [em.counts.sevenTv || 0, em.counts.bttv || 0, em.counts.ffz || 0]);
        emoteBadge.hidden = false;
      } else {
        emoteBadge.hidden = true;
      }
    } else emoteBadge.hidden = true;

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
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (epOpen) setEmotePickerOpen(false);
      send();
    }
  });

  function applyTexts() {
    translateButton.textContent = t('translate');
    input.placeholder = t('placeholder');
    input.setAttribute('aria-label', t('placeholder'));
    sendBtn.title = t('send');
    sendBtn.setAttribute('aria-label', t('send'));
    if (!sendBtn.firstChild) sendBtn.appendChild(C.icon('send'));
    fontCtl.setAttribute('aria-label', t('fontGroup'));
    fontDecBtn.title = t('fontDec');
    fontDecBtn.setAttribute('aria-label', t('fontDec'));
    fontIncBtn.title = t('fontInc');
    fontIncBtn.setAttribute('aria-label', t('fontInc'));
    fontValBtn.title = t('fontReset');
    fontValBtn.setAttribute('aria-label', t('fontReset'));
    emoteBtn.title = t('emoteBtn');
    emoteBtn.setAttribute('aria-label', t('emoteBtn'));
    epSearch.placeholder = t('epSearch');
    epSearch.setAttribute('aria-label', t('epSearch'));
    epRefreshBtn.title = t('epRefresh');
    epRefreshBtn.setAttribute('aria-label', t('epRefresh'));
    epCloseBtn.title = t('epClose');
    epCloseBtn.setAttribute('aria-label', t('epClose'));
    emotePicker.setAttribute('aria-label', t('emoteBtn'));
    more.textContent = t('more');
    pinnedTag.textContent = t('pinTag');
    unpinBtn.title = t('unpin');
    unpinBtn.setAttribute('aria-label', t('unpin'));
    dClose.title = t('dClose');
    dClose.setAttribute('aria-label', t('dClose'));
    updateHoverPauseBtn();
    document.documentElement.lang = C.lang();
  }
  applyTexts();

  var conn = document.getElementById('conn');
  conn.textContent = t('connecting');
  conn.hidden = false;

  C.connect('dock', {
    init: function (m) {
      status = m.status;
      noteKeys = new Set(m.noteKeys || []);
      applyTexts();
      while (list.firstChild) list.removeChild(list.firstChild);
      (m.messages || []).forEach(function (x) { add(x, true, false); });
      showEmpty();
      toBottom();
      renderStatus();
      if (!epPreloaded) {
        epPreloaded = true;
        setTimeout(function () { if (!emoteData) loadEmoteList(false); }, 1500);
      }
    },
    msg: function (m) { add(m, atBottom(), true); },
    translation: function (m) {
      var rows = list.querySelectorAll('.msg');
      for (var row of rows) if (row.dataset.id === m.platform + ':' + m.id) {
        var existing = row.querySelector('.translation');
        if (existing) existing.textContent = m.text;
        else row.appendChild(el('div', 'translation', m.text));
        if (follow && !(hovering && isHoverPauseOn())) toBottom();
        break;
      }
    },
    notes: function (keys) {
      noteKeys = new Set(keys || []);
      syncNoteIndicators();
    },
    del: function (platform, ids) { C.removeRows(list, platform, ids); showEmpty(); },
    clear: function (platform) { C.removeRows(list, platform, null); showEmpty(); },
    status: function (st) { status = st; renderStatus(); },
    conn: function (ok) { conn.hidden = ok; conn.textContent = t('lost'); },
  });
})();
