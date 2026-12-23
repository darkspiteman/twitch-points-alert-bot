// Локальные SVG-графики панели (2.46.0): история стримов, топы, тепловая карта, кольцо подписчиков .
(function () {
  'use strict';
  var T = I18N.t;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'style') el.style.cssText = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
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

  function svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (var k in attrs) {
        if (attrs[k] !== undefined && attrs[k] !== null) el.setAttribute(k, String(attrs[k]));
      }
    }
    for (var i = 2; i < arguments.length; i++) {
      if (arguments[i]) el.appendChild(arguments[i]);
    }
    return el;
  }

  function fmtDur(ms) {
    if (!ms || ms < 0) return '—';
    var m = Math.round(ms / 60000);
    return Math.floor(m / 60) + ':' + (m % 60 < 10 ? '0' : '') + (m % 60);
  }

  function buildHistoryAreaChart(summaries, metric, tipEl) {
    var data = (summaries || []).slice(0, 14).reverse();
    if (!data.length) {
      return h('div', { class: 'empty small', text: T('Недостаточно данных для графика — появится после первого сохранённого эфира.') });
    }
    var cfgMap = {
      viewers: {
        l1: T('Зрители в среднем'), g1: function (s) { return s.avgViewers || 0; }, c1: 'var(--info)',
        l2: T('Пик'), g2: function (s) { return s.peakViewers || 0; }, c2: 'var(--accent-hi)',
      },
      chat: {
        l1: T('В чате'), g1: function (s) { return s.chatters || 0; }, c1: 'var(--accent-hi)',
        l2: T('Впервые'), g2: function (s) { return s.newChatters || 0; }, c2: 'var(--ok)',
      },
      growth: {
        l1: T('Фолловеры'), g1: function (s) { return s.followers || 0; }, c1: 'var(--info)',
        l2: T('Подписки'), g2: function (s) { return (s.subs || 0) + (s.resubs || 0); }, c2: 'var(--gold)',
      },
      rewards: {
        l1: T('Награды'), g1: function (s) { return s.redemptions || 0; }, c1: 'var(--accent-hi)',
        l2: null, g2: null, c2: null,
      },
    };
    var cfg = cfgMap[metric] || cfgMap.viewers;
    var W = 820, H = 224, padL = 38, padR = 18, padT = 16, padB = 28;
    var plotW = W - padL - padR, plotH = H - padT - padB;
    var maxV = 0;
    data.forEach(function (d) {
      var v1 = cfg.g1(d);
      if (v1 > maxV) maxV = v1;
      if (cfg.g2) {
        var v2 = cfg.g2(d);
        if (v2 > maxV) maxV = v2;
      }
    });
    maxV = Math.max(4, Math.ceil(maxV * 1.18));

    var px = function (i) { return data.length === 1 ? padL + plotW / 2 : padL + (i / (data.length - 1)) * plotW; };
    var py = function (v) { return padT + plotH - (v / maxV) * plotH; };

    var gId = 'tabChartGrad_' + metric;
    var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H },
      svgEl('defs', null,
        svgEl('linearGradient', { id: gId, x1: '0', y1: '0', x2: '0', y2: '1' },
          svgEl('stop', { offset: '0%', 'stop-color': cfg.c1, 'stop-opacity': '0.32' }),
          svgEl('stop', { offset: '100%', 'stop-color': cfg.c1, 'stop-opacity': '0' })
        )
      )
    );

    for (var s = 0; s <= 4; s++) {
      var val = Math.round((maxV / 4) * s);
      var y = py(val);
      svg.appendChild(svgEl('line', { x1: padL, x2: W - padR, y1: y, y2: y, stroke: 'var(--line-soft)', 'stroke-dasharray': s === 0 ? 'none' : '4 4' }));
      svg.appendChild(svgEl('text', { x: padL - 8, y: y + 4, fill: 'var(--dim)', 'font-size': '11', 'text-anchor': 'end', 'font-family': 'var(--f-mono)' }, document.createTextNode(String(val))));
    }

    data.forEach(function (d, i) {
      var lbl = new Date(d.startedAt).toLocaleDateString(I18N.locale(), { day: '2-digit', month: '2-digit' });
      svg.appendChild(svgEl('text', { x: px(i), y: H - 6, fill: 'var(--dim)', 'font-size': '10.5', 'text-anchor': 'middle', 'font-family': 'var(--f-mono)' }, document.createTextNode(lbl)));
    });

    if (data.length > 1) {
      var path1 = data.map(function (d, i) { return (i ? 'L' : 'M') + px(i).toFixed(1) + ',' + py(cfg.g1(d)).toFixed(1); }).join(' ');
      var area1 = path1 + ' L' + px(data.length - 1).toFixed(1) + ',' + (padT + plotH) + ' L' + px(0).toFixed(1) + ',' + (padT + plotH) + ' Z';
      svg.appendChild(svgEl('path', { d: area1, fill: 'url(#' + gId + ')' }));
      svg.appendChild(svgEl('path', { d: path1, fill: 'none', stroke: cfg.c1, 'stroke-width': '2.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'draw-line' }));
      if (cfg.g2) {
        var path2 = data.map(function (d, i) { return (i ? 'L' : 'M') + px(i).toFixed(1) + ',' + py(cfg.g2(d)).toFixed(1); }).join(' ');
        svg.appendChild(svgEl('path', { d: path2, fill: 'none', stroke: cfg.c2, 'stroke-width': '2', 'stroke-dasharray': '5 4', 'stroke-linecap': 'round', class: 'draw-line' }));
      }
    }

    var hitW = data.length === 1 ? plotW : Math.max(28, plotW / data.length);
    data.forEach(function (d, i) {
      var cx = px(i), cy = py(cfg.g1(d));
      var dot = svgEl('circle', { cx: cx, cy: cy, r: '4.5', fill: 'var(--surface)', stroke: cfg.c1, 'stroke-width': '2.3' });
      svg.appendChild(dot);
      if (cfg.g2) svg.appendChild(svgEl('circle', { cx: cx, cy: py(cfg.g2(d)), r: '3.2', fill: cfg.c2 }));
      if (!tipEl) return;
      var hit = svgEl('rect', { x: cx - hitW / 2, y: padT, width: hitW, height: plotH, fill: 'transparent' });
      hit.addEventListener('mouseenter', function () {
        dot.setAttribute('r', '6.5');
        dot.setAttribute('fill', cfg.c1);
        while (tipEl.firstChild) tipEl.removeChild(tipEl.firstChild);
        var dt = new Date(d.startedAt).toLocaleDateString(I18N.locale(), { day: '2-digit', month: '2-digit', year: '2-digit' });
        tipEl.appendChild(h('b', { text: dt + (d.game ? ' · ' + d.game : '') }));
        tipEl.appendChild(h('div', { class: 't-row' }, h('span', { text: T('Длительность') }), h('span', { text: fmtDur(d.endedAt - d.startedAt) })));
        tipEl.appendChild(h('div', { class: 't-row' }, h('span', { text: cfg.l1 }), h('span', { text: String(cfg.g1(d)) })));
        if (cfg.g2) tipEl.appendChild(h('div', { class: 't-row' }, h('span', { text: cfg.l2 }), h('span', { text: String(cfg.g2(d)) })));
        tipEl.style.left = (Math.max(12, Math.min(88, (cx / W) * 100))) + '%';
        tipEl.style.top = (Math.max(18, (cy / H) * 100)) + '%';
        tipEl.hidden = false;
      });
      hit.addEventListener('mouseleave', function () {
        dot.setAttribute('r', '4.5');
        dot.setAttribute('fill', 'var(--surface)');
        tipEl.hidden = true;
      });
      svg.appendChild(hit);
    });
    return svg;
  }

  function buildTopBars(rows, fmtLabel, gold) {
    if (!rows || !rows.length) return h('div', { class: 'empty small', text: T('Пока нет данных') });
    var max = 1;
    rows.forEach(function (r) { if (r[1] > max) max = r[1]; });
    return h('div', { class: 'bar-list' }, rows.slice(0, 6).map(function (r) {
      var pct = Math.max(4, Math.round((r[1] / max) * 100));
      return h('div', { class: 'bar-row' },
        h('div', { class: 'bar-meta' }, h('span', { text: fmtLabel ? fmtLabel(r[0]) : String(r[0]) }), h('b', { text: '×' + r[1] })),
        h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill' + (gold ? ' gold' : ''), style: 'width:' + pct + '%' }))
      );
    }));
  }

  function buildStreamHeatmap(summaries) {
    var byDay = {};
    (summaries || []).forEach(function (s) {
      if (!s.startedAt) return;
      var d = new Date(s.startedAt);
      var key = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
      var hrs = Math.max(0.2, ((s.endedAt || s.startedAt) - s.startedAt) / 3600000);
      byDay[key] = (byDay[key] || 0) + hrs;
    });
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var start = new Date(today.getTime() - 83 * 86400000);
    var hm = h('div', { class: 'heatmap' });
    for (var w = 0; w < 12; w++) {
      var col = h('div', { class: 'hm-col' });
      for (var d = 0; d < 7; d++) {
        var cur = new Date(start.getTime() + (w * 7 + d) * 86400000);
        var key = cur.getFullYear() + '-' + (cur.getMonth() + 1) + '-' + cur.getDate();
        var hrs = byDay[key] || 0;
        var lv = hrs <= 0 ? 0 : hrs < 1.5 ? 1 : hrs < 3 ? 2 : hrs < 4.5 ? 3 : 4;
        var label = cur.toLocaleDateString(I18N.locale(), { day: '2-digit', month: '2-digit' });
        col.appendChild(h('div', {
          class: 'hm-cell' + (lv ? ' l' + lv : ''),
          title: hrs > 0 ? T('{0}: эфир {1} ч', [label, hrs.toFixed(1)]) : label,
        }));
      }
      hm.appendChild(col);
    }
    return h('div', null,
      hm,
      h('div', { class: 'hm-legend' },
        h('span', { text: T('меньше') }),
        h('i', { style: 'background:var(--bg);border:1px solid var(--line-soft)' }),
        h('i', { style: 'background:rgba(217,70,239,.24)' }),
        h('i', { style: 'background:rgba(217,70,239,.48)' }),
        h('i', { style: 'background:rgba(46,230,214,.58)' }),
        h('i', { style: 'background:var(--info)' }),
        h('span', { text: T('больше') })
      )
    );
  }

  function buildSubsDonut(subs) {
    var t1 = 0, t2 = 0, t3 = 0, gift = 0;
    (subs || []).forEach(function (s) {
      if (s.isGift) gift++;
      else if (String(s.tier) === '3000') t3++;
      else if (String(s.tier) === '2000') t2++;
      else t1++;
    });
    var total = t1 + t2 + t3 + gift;
    if (!total) return null;
    var segs = [
      { label: T('Tier 1 (личная)'), val: t1, col: 'var(--accent)' },
      { label: T('Подарочные'), val: gift, col: 'var(--info)' },
      { label: 'Tier 2', val: t2, col: 'var(--accent-hi)' },
      { label: 'Tier 3', val: t3, col: 'var(--gold)' },
    ].filter(function (x) { return x.val > 0; });
    var r = 56, circ = 2 * Math.PI * r, off = 0;
    var svg = svgEl('svg', { viewBox: '0 0 148 148', class: 'donut-svg' });
    svg.appendChild(svgEl('circle', { cx: 74, cy: 74, r: r, fill: 'none', stroke: 'var(--bg)', 'stroke-width': 18 }));
    segs.forEach(function (s) {
      var len = (s.val / total) * circ;
      svg.appendChild(svgEl('circle', {
        cx: 74, cy: 74, r: r, fill: 'none', stroke: s.col, 'stroke-width': 18,
        'stroke-dasharray': Math.max(1, len - 2).toFixed(1) + ' ' + circ.toFixed(1),
        'stroke-dashoffset': (-off).toFixed(1),
        transform: 'rotate(-90 74 74)',
      }));
      off += len;
    });
    svg.appendChild(svgEl('text', { x: 74, y: 72, 'text-anchor': 'middle', fill: 'var(--text)', 'font-family': 'var(--f-display)', 'font-size': '23', 'font-weight': '600' }, document.createTextNode(String(total))));
    svg.appendChild(svgEl('text', { x: 74, y: 89, 'text-anchor': 'middle', fill: 'var(--dim)', 'font-family': 'var(--f-mono)', 'font-size': '9.5' }, document.createTextNode(T('подп.'))));
    return h('div', { class: 'donut-wrap' },
      svg,
      h('div', { class: 'donut-legend' }, segs.map(function (s) {
        return h('div', { class: 'dl-row' },
          h('span', { class: 'dl-dot', style: 'background:' + s.col }),
          h('span', { text: s.label }),
          h('span', { class: 'val', text: String(s.val) })
        );
      }))
    );
  }


  window.TABCharts = {
    buildHistoryAreaChart: buildHistoryAreaChart,
    buildTopBars: buildTopBars,
    buildStreamHeatmap: buildStreamHeatmap,
    buildSubsDonut: buildSubsDonut,
  };
})();
