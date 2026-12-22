/*
 * Tangerine on-device / editor "Data Dashboard" report core.
 *
 * ONE shared implementation loaded by both report hosts so their input-type
 * coverage is physically identical and can never drift:
 *   - client (on-device)  : each content-set client/reports/form.html
 *   - editor (server view) : each content-set editor/index.html
 *
 * The hosts differ ONLY in how they fetch the response rows; they pass that in
 * as `loadRows`. Everything else — type detection, per-field aggregation, and
 * rendering (ECharts, replacing the abandoned Plotly v1.58) — lives here.
 *
 * Public API: window.TangerineReport.run(opts)
 */
(function () {
  'use strict';

  // ---- RTI brand palette (matches the client/editor theme tokens) ----
  var BRAND = { blue: '#1E4F96', navy: '#002E5F', orange: '#F26F10', grey: '#6b7280' };
  var PALETTE = ['#1E4F96', '#F26F10', '#002E5F', '#4C8BF5', '#F2A65A', '#7BA7D9', '#B0592A', '#9AA5B1'];

  // ---- type classification ----------------------------------------------
  // Structural / no captured data -> never rendered.
  var SKIP_TAGS = new Set([
    'TANGY-BOX', 'TANGY-TEMPLATE', 'DIV', 'TANGY-GATE', 'TANGY-PROMPT-BOX',
    'TANGY-COMPLETE-BUTTON', 'TANGY-LIST', 'TANGY-INPUT-GROUP', 'TANGY-INPUT-GROUPS'
  ]);
  // Media / binary / complex captures -> count card only, NEVER charted and the
  // blob/data-URL is never kept in memory.
  var MEDIA_TAGS = new Set([
    'TANGY-PHOTO-CAPTURE', 'TANGY-VIDEO-CAPTURE', 'TANGY-AUDIO-RECORDING',
    'TANGY-AUDIO-RECORDING-NLP', 'TANGY-SIGNATURE', 'TANGY-AUDIO-PLAYBACK'
  ]);

  function detectType(z) {
    var tag = z.tagName;
    if (SKIP_TAGS.has(tag)) return 'skip';
    if (MEDIA_TAGS.has(tag)) return 'media';
    if (tag === 'TANGY-EFTOUCH') return 'complex';   // reaction-time game: count only
    if (typeof z.type !== 'undefined' && z.type) return z.type; // TANGY-INPUT text/number
    switch (tag) {
      case 'TANGY-TIMED': return 'grid';
      case 'TANGY-UNTIMED-GRID': return 'untimed';
      case 'TANGY-CHECKBOXES':
      case 'TANGY-CHECKBOXES-DYNAMIC': return 'multiple';
      case 'TANGY-RADIO-BUTTONS':
      case 'TANGY-RADIO-BUTTON':
      case 'TANGY-RADIO-BLOCK':
      case 'TANGY-RADIO-BLOCKS':
      case 'TANGY-SELECT':
      case 'TANGY-ACASI': return 'single';           // ACASI: audio is only the prompt; value is a choice
      case 'TANGY-CHECKBOX':
      case 'TANGY-TOGGLE':
      case 'TANGY-TOGGLE-BUTTON': return 'toggle';
      case 'TANGY-GPS': return 'gps';
      case 'TANGY-CONSENT': return 'consent';
      case 'TANGY-LOCATION': return 'location';
      case 'TANGY-QR': return 'QR';
      case 'TANGY-KEYBOARD-INPUT': return 'text';
      case 'TANGY-PARTIAL-DATE':
      case 'TANGY-ETHIO-DATE': return 'Date';
      default: return 'unknown';
    }
  }

  function isCountOnly(type) { return type === 'media' || type === 'complex'; }
  function hasValue(v) { return v !== null && v !== undefined && v !== '' &&
    !(Array.isArray(v) && v.length === 0); }

  // ---- form metadata (labels + option text) -----------------------------
  function get(url) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.withCredentials = true;
      x.open('GET', url);
      x.onreadystatechange = function () {
        if (x.readyState !== 4) return;
        if (x.status === 200 || x.status === 0) resolve(x.responseText);
        else reject(x.status);
      };
      x.send();
    });
  }

  function loadFormMeta(assetBase, formId) {
    return get(assetBase + formId + '/form.html').then(function (result) {
      var d = new DOMParser().parseFromString(result, 'text/html');
      return d.body.querySelector('tangy-form').querySelectorAll('tangy-form-item');
    }).catch(function () { return null; });
  }

  function findFormObject(doc, name) {
    var obj = {};
    if (doc) {
      doc.forEach(function (x) {
        if (obj.getAttribute) return;
        var t = Array.prototype.find.call(x.children[0].content.querySelectorAll('[name]'), function (e) { return e.getAttribute('name') === name; });
        if (t) obj = t;
      });
    }
    return obj;
  }

  function loadLocationList(assetBase) {
    return get(assetBase + 'location-list.json').then(function (txt) {
      var locationList = JSON.parse(txt);
      var siteList = {};
      (function walk(currLevel, locations) {
        for (var level of Object.keys(locations)) {
          if (currLevel < locationList.locationsLevels.length - 1) {
            walk(currLevel + 1, locations[level]['children']);
          } else if (!siteList.hasOwnProperty(level)) {
            siteList[level] = locations[level]['label'];
          }
        }
      })(0, locationList.locations);
      return { locationList: locationList, siteList: siteList };
    }).catch(function () { return { locationList: null, siteList: {} }; });
  }

  // ---- aggregation ------------------------------------------------------
  // Build allVariables{ name -> {name, tagName, type, values[], label, ...} }.
  // Media/complex fields only accumulate a presence flag (never the blob).
  function populateData(rows, doc) {
    var allVariables = {};
    rows.forEach(function (row) {
      var xValue = row.doc || row.value;
      if (!xValue || !xValue.items) return;

      if (typeof allVariables['startDatetime'] === 'undefined') {
        allVariables['startDatetime'] = { name: 'startDatetime', tagName: 'TANGY-INPUT', type: 'date', values: [xValue.startDatetime] };
      } else {
        allVariables['startDatetime'].values.push(xValue.startDatetime);
      }

      xValue.items.forEach(function (y) {
        (y.inputs || []).forEach(function (z) {
          if (!z.name || z.hidden === 'true' || z.hidden === true) return;
          var type = detectType(z);
          if (type === 'skip') return;

          // Resolve option value -> human label for choice inputs.
          var obj = findFormObject(doc, z.name);
          if ((type === 'single' || type === 'multiple') && typeof obj.children !== 'undefined') {
            if (typeof z.value === 'object' && z.value !== null) {
              z.value.forEach(function (x) {
                var match = Object.values(obj.children).filter(function (a) { return a.value == x.name; });
                if (match.length) x.name = match[0].text;
              });
            }
          }

          if (typeof allVariables[z.name] === 'undefined') {
            var label = (typeof obj.getAttribute === 'undefined') ? z.name : (obj.getAttribute('label') || z.name);
            allVariables[z.name] = { name: z.name, tagName: z.tagName, type: type, values: [], label: label };
          }
          var v = allVariables[z.name];

          if (isCountOnly(type)) {
            if (hasValue(z.value)) v.values.push(1);      // presence only — no blob
            return;
          }
          v.values.push(z.value);

          if (z.tagName === 'TANGY-TIMED') {
            v.duration = v.duration || []; v.timeRemaining = v.timeRemaining || []; v.incorrect = v.incorrect || []; v.wpm = v.wpm || [];
            v.duration.push(z.duration); v.timeRemaining.push(z.timeRemaining);
            var inc = parseInt((z.value || []).filter(function (x) { return x.value == 'on'; }).length);
            v.incorrect.push(inc);
            var last = (z.value || []).filter(function (x) { return x.highlighted === true; });
            v.wpm.push(last.length ? (parseInt(last[0].name) + 1 - inc) / ((z.duration - z.timeRemaining) / 60) : 0);
          }
          if (z.tagName === 'TANGY-UNTIMED-GRID') {
            v.incorrect = v.incorrect || []; v.correct = v.correct || [];
            var wrong = parseInt((z.value || []).filter(function (x) { return x.value == 'on'; }).length);
            v.incorrect.push(wrong);
            v.correct.push(parseInt((z.value || []).length) - wrong);
          }
        });
      });
    });
    return allVariables;
  }

  // Submissions bucketed by actual day (fixes the old "everything == today" bug).
  function processDates(v) {
    var counts = {};
    v.values.forEach(function (raw) {
      if (!raw) return;
      var d = new Date(raw);
      if (isNaN(d)) return;
      var key = d.toISOString().slice(0, 10);
      counts[key] = (counts[key] || 0) + 1;
    });
    var xAxis = Object.keys(counts).sort();
    return [xAxis, xAxis.map(function (k) { return counts[k]; })];
  }

  function processSingle(v, siteList, locationList) {
    var xAxis = [], yAxis = [], zAxis = [], wAxis = [];
    v.values.forEach(function (varName) {
      var valArray = [];
      var tag = v.tagName;
      if (tag === 'TANGY-RADIO-BUTTONS' || tag === 'TANGY-RADIO-BLOCKS' || tag === 'TANGY-RADIO-BLOCK' ||
          tag === 'TANGY-CHECKBOXES' || tag === 'TANGY-CHECKBOXES-DYNAMIC' || tag === 'TANGY-ACASI') {
        var on = (Array.isArray(varName) ? varName : []).filter(function (x) { return x.value == 'on'; });
        for (var val of on) valArray.push(val.name);
      } else if (tag === 'TANGY-INPUT' || tag === 'TANGY-KEYBOARD-INPUT') {
        if (varName !== '' && varName != null) valArray.push(varName);
      } else if (tag === 'TANGY-LOCATION') {
        if (varName && locationList) valArray.push(siteList[varName[locationList.locationsLevels.length - 1].value]);
      } else if (tag === 'TANGY-GPS' && varName && typeof varName.longitude !== 'undefined') {
        xAxis.push(varName.longitude); yAxis.push(varName.latitude);
      } else if (tag === 'TANGY-TIMED') {
        var sumT = (v.wpm || []).reduce(function (a, b) { return a + b; }, 0);
        wAxis.push((sumT / (v.wpm || []).length) || 0);
        yAxis = v.duration; xAxis = v.wpm; zAxis = v.timeRemaining;
      } else if (tag === 'TANGY-UNTIMED-GRID') {
        var sumC = (v.correct || []).reduce(function (a, b) { return a + b; }, 0);
        wAxis.push((sumC / (v.correct || []).length) || 0);
        xAxis = v.correct; yAxis = v.incorrect;
      } else {
        valArray.push(varName);
      }
      for (var item of valArray) {
        var i = xAxis.indexOf(item);
        if (i !== -1) yAxis[i] = yAxis[i] + 1;
        else { xAxis.push(item); yAxis.push(1); }
      }
    });
    return [xAxis, yAxis, zAxis, wAxis];
  }

  // ---- rendering (ECharts + HTML cards) ---------------------------------
  var _charts = [];
  var _maps = [];
  function newChartDiv(container, height) {
    var div = document.createElement('div');
    div.className = 'tr-chart';
    div.style.width = '100%';
    div.style.height = (height || 320) + 'px';
    div.style.margin = '0 0 8px 0';
    container.appendChild(div);
    var chart = echarts.init(div);
    _charts.push(chart);
    return chart;
  }
  function baseOption(title) {
    return {
      color: PALETTE,
      textStyle: { fontFamily: 'Roboto, Arial, sans-serif' },
      title: title ? { text: title, left: 'center', textStyle: { color: BRAND.navy, fontSize: 14 } } : undefined,
      tooltip: { trigger: 'item' },
      grid: { left: '3%', right: '4%', bottom: '3%', containLabel: true }
    };
  }

  // Field names, input types and answers come from uploaded responses, so every card is built from
  // DOM nodes with textContent, never innerHTML (audit run-3 #37).
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  function renderFieldHeader(container, label, type, total) {
    var card = el('div', 'tr-card');
    card.appendChild(el('div', 'tr-card__title', label || ''));
    var meta = el('div', 'tr-card__meta', 'TYPE: ');
    meta.appendChild(el('b', null, type));
    meta.appendChild(document.createTextNode(' \u00a0\u00b7\u00a0 Number of uploads containing this field: '));
    meta.appendChild(el('b', null, total));
    card.appendChild(meta);
    container.appendChild(card);
  }
  function renderCountCard(container, label, type, total) {
    renderFieldHeader(container, label, type, total); // count-only: header IS the whole card
  }

  function renderBar(container, labels, values, title) {
    var o = baseOption(title);
    o.tooltip = { trigger: 'axis' };
    o.xAxis = { type: 'category', data: labels, axisLabel: { interval: 0, rotate: labels.length > 6 ? 30 : 0 } };
    o.yAxis = { type: 'value' };
    o.series = [{ type: 'bar', data: values, itemStyle: { color: BRAND.blue }, barMaxWidth: 48 }];
    newChartDiv(container).setOption(o);
  }
  function escapeText(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function renderPie(container, labels, values, title) {
    var o = baseOption(title);
    // The tooltip is HTML: the choice label is escaped, count and percent are numbers.
    o.tooltip = { trigger: 'item', formatter: function (p) { return escapeText(p.name) + ': ' + Number(p.value) + ' (' + Number(p.percent) + '%)'; } };
    o.legend = { bottom: 0, type: 'scroll' };
    o.series = [{ type: 'pie', radius: ['35%', '65%'], data: labels.map(function (l, i) { return { name: String(l), value: values[i] }; }),
      label: { formatter: '{b}\n{d}%' } }];
    newChartDiv(container).setOption(o);
  }
  function renderLine(container, labels, values, title) {
    var o = baseOption(title);
    o.tooltip = { trigger: 'axis' };
    o.xAxis = { type: 'category', data: labels };
    o.yAxis = { type: 'value' };
    o.series = [{ type: 'line', data: values, smooth: true, areaStyle: { opacity: 0.1 }, itemStyle: { color: BRAND.orange } }];
    newChartDiv(container).setOption(o);
  }
  function renderScatterXY(container, xs, ys, title) {
    var o = baseOption(title);
    // The tooltip is HTML: show the coordinates as numbers only (audit run-3 #37).
    o.tooltip = { trigger: 'item', formatter: function (p) { return Number(p.value[0]) + ', ' + Number(p.value[1]); } };
    o.xAxis = { type: 'value', name: 'lon', scale: true };
    o.yAxis = { type: 'value', name: 'lat', scale: true };
    o.series = [{ type: 'scatter', symbolSize: 12, data: xs.map(function (x, i) { return [parseFloat(x), parseFloat(ys[i])]; }), itemStyle: { color: BRAND.blue } }];
    newChartDiv(container, 380).setOption(o);
  }
  // GPS -> real tiled map (Leaflet), centered + zoomed to the captured points.
  // Falls back to a plain lon/lat scatter when Leaflet isn't available (e.g. offline).
  function renderMap(container, lons, lats, title) {
    var pts = [];
    for (var i = 0; i < lats.length; i++) {
      if (typeof lats[i] === 'undefined' || typeof lons[i] === 'undefined' || lats[i] === null || lons[i] === null) continue;
      var la = parseFloat(lats[i]), lo = parseFloat(lons[i]);
      if (isNaN(la) || isNaN(lo)) continue;
      pts.push([la, lo]);
    }
    if (typeof L === 'undefined' || !pts.length) { renderScatterXY(container, lons, lats, title); return; }

    var div = document.createElement('div');
    div.className = 'tr-map';
    div.style.width = '100%';
    div.style.height = '400px';
    div.style.margin = '0 0 8px 0';
    container.appendChild(div);

    var map = L.map(div, { scrollWheelZoom: false });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© OpenStreetMap contributors',
      // The server sends Referrer-Policy: no-referrer, and OSM answers a tile request with no
      // Referer with an "Access blocked" image. Send the page origin only, never the full URL.
      referrerPolicy: 'strict-origin-when-cross-origin'
    }).addTo(map);
    // Vector markers (no image assets, so nothing breaks over CDN / offline tiles).
    pts.forEach(function (p) {
      L.circleMarker(p, { radius: 7, color: BRAND.navy, weight: 2, fillColor: BRAND.orange, fillOpacity: 0.85 }).addTo(map);
    });
    if (pts.length === 1) { map.setView(pts[0], 16); }
    else { map.fitBounds(pts, { padding: [30, 30], maxZoom: 16 }); }
    // Leaflet needs a size recalculation once the div is laid out.
    setTimeout(function () { try { map.invalidateSize(); } catch (e) {} }, 150);
    _maps.push(map);
  }

  // Date/time inputs -> frequency line, chronologically sorted on the x-axis.
  function isDateTimeType(t) {
    return t === 'Date' || t === 'date' || t === 'time' || t === 'datetime-local' || t === 'month' || t === 'week';
  }
  function dateLabel(raw) {
    if (raw && typeof raw === 'object') {
      if (raw.year || raw.month || raw.day) {
        return [raw.year, raw.month, raw.day].filter(function (x) { return x != null && x !== ''; }).join('-');
      }
      return JSON.stringify(raw);
    }
    return String(raw);
  }
  function renderDateLine(container, v, title) {
    var counts = {};
    v.values.forEach(function (raw) {
      if (raw === null || raw === undefined || raw === '') return;
      var key = dateLabel(raw);
      counts[key] = (counts[key] || 0) + 1;
    });
    var keys = Object.keys(counts).sort(function (a, b) {
      var da = Date.parse(a), db = Date.parse(b);
      if (!isNaN(da) && !isNaN(db)) return da - db;
      return a < b ? -1 : (a > b ? 1 : 0);
    });
    renderLine(container, keys, keys.map(function (k) { return counts[k]; }), title);
  }

  // Number inputs -> histogram of the value distribution (binned, contiguous bars).
  function renderHistogram(container, values, title) {
    var nums = [];
    values.forEach(function (x) { var n = parseFloat(x); if (!isNaN(n)) nums.push(n); });
    if (!nums.length) { renderTable(container, [], [], title); return; }
    var min = Math.min.apply(null, nums), max = Math.max.apply(null, nums);
    if (min === max) { renderBar(container, [String(min)], [nums.length], title); return; }
    var bins = Math.min(12, Math.max(5, Math.round(Math.sqrt(nums.length))));
    var width = (max - min) / bins;
    var counts = []; for (var i = 0; i < bins; i++) counts.push(0);
    nums.forEach(function (n) {
      var idx = Math.floor((n - min) / width);
      if (idx >= bins) idx = bins - 1; if (idx < 0) idx = 0;
      counts[idx]++;
    });
    function fmt(x) { return (Math.round(x * 100) / 100).toString(); }
    var labels = [];
    for (var j = 0; j < bins; j++) { var lo = min + j * width; labels.push(fmt(lo) + '–' + fmt(lo + width)); }
    var o = baseOption(title);
    o.tooltip = { trigger: 'axis' };
    o.xAxis = { type: 'category', data: labels, name: 'value range', axisLabel: { interval: 0, rotate: 30 } };
    o.yAxis = { type: 'value', name: 'count' };
    o.series = [{ type: 'bar', data: counts, itemStyle: { color: BRAND.blue }, barCategoryGap: '0%', barWidth: '99%' }];
    newChartDiv(container, 340).setOption(o);
  }

  function renderGauge(container, value, max, title) {
    var o = baseOption(title);
    o.series = [{ type: 'gauge', min: 0, max: max || 100, progress: { show: true },
      axisLine: { lineStyle: { color: [[1, BRAND.blue]] } },
      detail: { valueAnimation: true, formatter: '{value}', color: BRAND.navy },
      data: [{ value: Math.round((value || 0) * 10) / 10 }] }];
    newChartDiv(container, 280).setOption(o);
  }
  function renderNumber(container, value, title) {
    var card = el('div', 'tr-stat');
    card.appendChild(el('div', 'tr-stat__num', value));
    card.appendChild(el('div', 'tr-stat__label', title || ''));
    container.appendChild(card);
  }
  function renderTable(container, labels, values, title) {
    var wrap = el('div', 'tr-tablewrap');
    if (title) wrap.appendChild(el('div', 'tr-card__title', title));
    var table = el('table', 'tr-table');
    var head = table.appendChild(el('thead')).appendChild(el('tr'));
    head.appendChild(el('th', null, 'Value'));
    head.appendChild(el('th', null, 'Frequency'));
    var body = table.appendChild(el('tbody'));
    labels.forEach(function (l, i) {
      var tr = body.appendChild(el('tr'));
      tr.appendChild(el('td', null, l == null ? '' : l));
      tr.appendChild(el('td', null, values[i]));
    });
    wrap.appendChild(table);
    container.appendChild(wrap);
  }

  function injectStyles() {
    if (document.getElementById('tr-styles')) return;
    var s = document.createElement('style');
    s.id = 'tr-styles';
    s.textContent =
      '#show_feedback{font-family:Roboto,Arial,sans-serif;}' +
      '.tr-card{background:#fff;border:1px solid #e5e7eb;border-left:4px solid ' + BRAND.orange + ';border-radius:6px;padding:10px 14px;margin:16px 0 8px;}' +
      '.tr-card__title{color:' + BRAND.navy + ';font-weight:600;font-size:15px;}' +
      '.tr-card__meta{color:' + BRAND.grey + ';font-size:13px;margin-top:2px;}' +
      '.tr-stat{display:inline-block;background:' + BRAND.blue + ';color:#fff;border-radius:8px;padding:16px 24px;margin:8px 0;}' +
      '.tr-stat__num{font-size:34px;font-weight:700;line-height:1;}' +
      '.tr-stat__label{font-size:13px;opacity:.9;margin-top:4px;}' +
      '.tr-tablewrap{margin:0 0 8px;}' +
      '.tr-table{border-collapse:collapse;width:100%;max-width:520px;}' +
      '.tr-table th,.tr-table td{border:1px solid #d1d5db;padding:6px 10px;text-align:left;font-size:13px;}' +
      '.tr-table th{background:' + BRAND.navy + ';color:#fff;}';
    document.head.appendChild(s);
  }

  // ---- orchestrator -----------------------------------------------------
  // opts: { loadRows()->Promise<rows>, assetBase, formId, container, getValue, inputs }
  function run(opts) {
    var container = opts.container || document.querySelector('#show_feedback');
    injectStyles();
    _charts.forEach(function (c) { try { c.dispose(); } catch (e) {} });
    _charts = [];
    _maps.forEach(function (m) { try { m.remove(); } catch (e) {} });
    _maps = [];
    container.innerHTML = '';

    var status = document.createElement('div');
    status.textContent = 'Loading results, please wait…';
    container.appendChild(status);

    Promise.all([
      opts.loadRows(),
      loadFormMeta(opts.assetBase, opts.formId),
      loadLocationList(opts.assetBase)
    ]).then(function (res) {
      var rows = res[0] || [];
      var doc = res[1];
      var loc = res[2];
      container.innerHTML = '';

      if (!rows.length) {
        container.innerHTML = '<div class="tr-card"><div class="tr-card__title">No results</div>' +
          '<div class="tr-card__meta">There are no results uploaded for the selected month/year.</div></div>';
        return;
      }

      var all = populateData(rows, doc);
      if (opts.inputs && opts.inputs.total) opts.inputs.total.value = all['startDatetime'].values.length;

      renderNumber(container, all['startDatetime'].values.length, 'Total submissions this period');
      renderFieldHeader(container, 'Submissions by date', 'date', all['startDatetime'].values.length);
      var dd = processDates(all['startDatetime']);
      renderLine(container, dd[0], dd[1], '');

      // Optional single-variable filter (unchanged behaviour).
      if (opts.getValue && opts.getValue('single') === 'on' && opts.getValue('var')) {
        var only = {}; only[opts.getValue('var')] = all[opts.getValue('var')]; all = only;
      }

      function renderField(y) {
        if (!y || y.name === 'startDatetime' || y.name === 'userProfileId' || y.type === 'skip') return;
        try {
          var label = y.label == null ? y.name : y.label;
          var total = y.values.length;

          if (isCountOnly(y.type)) { renderCountCard(container, label, y.type, total); return; }

          var d = processSingle(y, loc.siteList, loc.locationList);
          if (y.type === 'gps') {
            renderFieldHeader(container, label, y.type, d[0].length);
            renderMap(container, d[0], d[1], '');
          } else if (y.type === 'grid') {
            renderFieldHeader(container, label, y.type, total);
            renderGauge(container, d[3][0], 80, 'Average WPM');
            renderBar(container, d[0], d[1], 'WPM');
          } else if (y.type === 'untimed') {
            renderFieldHeader(container, label, y.type, total);
            renderGauge(container, d[3][0], undefined, 'Average correct');
            renderBar(container, d[0], d[1], 'Correct');
          } else if (y.type === 'single' || y.type === 'consent') {
            renderFieldHeader(container, label, y.type, total);
            renderPie(container, d[0], d[1], '');
          } else if (isDateTimeType(y.type)) {
            renderFieldHeader(container, label, y.type, total);
            renderDateLine(container, y, '');
          } else if (y.type === 'number') {
            renderFieldHeader(container, label, y.type, total);
            renderHistogram(container, y.values, '');
          } else if (y.type === 'text' || y.type === 'QR') {
            renderFieldHeader(container, label, y.type, total);
            renderTable(container, d[0], d[1], '');
          } else if (y.type === 'location') {
            if (d[0].includes(undefined)) d[0][d[0].indexOf(undefined)] = 'Not selected';
            renderFieldHeader(container, label, y.type, total);
            renderBar(container, d[0], d[1], '');
          } else {
            // multiple / toggle / unknown -> frequency bar
            renderFieldHeader(container, label, y.type, total);
            renderBar(container, d[0], d[1], '');
          }
        } catch (e) { /* one bad field must never kill the whole report */ }
      }

      // GPS maps always render first (right after the Total-submissions section),
      // then everything else in form order.
      var fields = Object.values(all);
      fields.filter(function (y) { return y && y.type === 'gps'; }).forEach(renderField);
      fields.filter(function (y) { return !y || y.type !== 'gps'; }).forEach(renderField);

      window.addEventListener('resize', function () {
        _charts.forEach(function (c) { try { c.resize(); } catch (e) {} });
        _maps.forEach(function (m) { try { m.invalidateSize(); } catch (e) {} });
      });
    }).catch(function () {
      container.innerHTML = '<div class="tr-card"><div class="tr-card__title">Report error</div>' +
        '<div class="tr-card__meta">Could not load report data.</div></div>';
    });
  }

  window.TangerineReport = { run: run, detectType: detectType };
})();
