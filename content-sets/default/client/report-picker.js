(function () {
  var HIDDEN_FORMS = ['about', 'user-profile', 'reports'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }

  var SUMMARY_CARD = '.trp-forms>summary{display:flex;align-items:center;gap:10px;min-height:56px;box-sizing:border-box;padding:8px 14px;margin:0;' +
    'border:2px solid #CC5500;background:#FEF0E6;border-radius:12px;color:#000;text-transform:none;letter-spacing:0;font-size:16px;font-weight:500;cursor:pointer;list-style:none;}' +
    '.trp-forms>summary::-webkit-details-marker{display:none;}.trp-forms>summary::after{content:"\\25BE";margin-left:auto;color:#CC5500;}' +
    '.trp-pick-title{overflow-wrap:anywhere;}.trp-label{display:none;}';

  function injectStyles() {
    if (document.getElementById('trp-styles')) return;
    var s = document.createElement('style');
    s.id = 'trp-styles';
    s.textContent =
      '.trp{--trp-side:340px;font-family:Roboto,"Helvetica Neue",Arial,sans-serif;color:#000;display:flex;flex-direction:column;gap:20px;}' +
      '.trp-top{display:flex;flex-direction:column;gap:20px;}' +
      '.trp h3,.trp summary{margin:0 0 8px;font-size:14px;font-weight:700;color:#6D6E71;text-transform:uppercase;letter-spacing:.06em;}' +
      '.trp-row{display:flex;gap:12px;}.trp-grid{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px;}' +
      '.trp button{font-family:inherit;color:#000;background:#fff;border:2px solid #DCDDDE;border-radius:12px;cursor:pointer;min-height:46px;}' +
      '.trp button:focus-visible,.trp summary:focus-visible{outline:3px solid #1E4F96;outline-offset:2px;}' +
      '.trp button[aria-pressed="true"]{border-color:#CC5500;background:#FEF0E6;}' +
      '.trp button:disabled{border-color:#E4E5E6;background:#F1F1F2;color:#A7A9AC;cursor:not-allowed;}' +
      '.trp-year{flex:1;height:84px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;}' +
      '.trp-year b{font-size:26px;}.trp-year span{font-size:12px;color:#6D6E71;min-height:14px;}' +
      '.trp-month{font-size:16px;font-weight:700;}' +
      '.trp-list{display:flex;flex-direction:column;gap:8px;}' +
      '.trp-form{display:flex;align-items:center;gap:14px;min-height:56px;padding:8px 16px;text-align:left;font-size:16px;font-weight:500;width:100%;overflow-wrap:anywhere;}' +
      '.trp-dot{width:20px;height:20px;border-radius:50%;box-sizing:border-box;border:2px solid #6D6E71;flex-shrink:0;}' +
      '.trp-form[aria-pressed="true"] .trp-dot{border:6px solid #CC5500;}' +
      '.trp-dash{min-width:0;background:#fff;border:1px solid #DCDDDE;border-radius:12px;padding:16px 20px;}' +
      '@media (min-width:600px) and (max-width:899px){.trp-forms>summary{list-style:none;pointer-events:none;}.trp-forms>summary::-webkit-details-marker{display:none;}' +
      '.trp-pick-title{display:none;}.trp-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));}}' +
      '@media (min-width:900px){' +
      '.trp-top{display:grid;grid-template-columns:var(--trp-side) repeat(6,minmax(0,1fr));gap:8px;align-items:stretch;}' +
      '.trp-years,.trp-months,.trp-grid{display:contents;}' +
      '.trp-years>h3{grid-column:1;grid-row:1;}.trp-months>h3{grid-column:2/-1;grid-row:1;}' +
      '.trp-row{grid-column:1;grid-row:2;margin-right:16px;}.trp-year{height:auto;min-height:64px;}' +
      '.trp-month:nth-child(-n+6){grid-row:2;}' +
      '.trp-month:nth-child(n+7){grid-row:3;}' +
      '.trp-forms{grid-column:1;grid-row:3;margin-right:16px;position:relative;}' +
      '.trp-forms>summary{height:100%;}' +
      '.trp-forms[open]>.trp-list{position:absolute;top:calc(100% + 6px);left:0;right:0;z-index:20;max-height:60vh;overflow:auto;' +
      'background:#fff;border:1px solid #DCDDDE;border-radius:12px;padding:8px;box-shadow:0 8px 24px rgba(0,0,0,.15);}' +
      SUMMARY_CARD + '}' +
      '@media (max-width:599px){.trp-grid{grid-template-columns:repeat(4,minmax(0,1fr));}.trp-year{height:64px;}.trp-year b{font-size:20px;}' +
      SUMMARY_CARD + '.trp-forms[open]>summary{margin-bottom:8px;}}';
    document.head.appendChild(s);
  }

  function portrait() {
    return !!(window.matchMedia && window.matchMedia('(min-width: 600px) and (max-width: 899px)').matches);
  }

  /**
   * Builds the year, month and form cards above the report and moves the report into its layout.
   * A tap writes the hidden tangy-select and fires its change event.
   * @param {{mount: Element, dashboard: Element, inputs: {year, month, form}, now: Date, forms: Array}} opts
   * @returns {{setForms: function(Array<{id: string, title: string}>)}}
   */
  function render(opts) {
    injectStyles();
    var now = opts.now || new Date();
    var nowY = now.getFullYear();
    var nowM = now.getMonth();
    var state = { year: nowY, month: nowM, form: null };
    var yearButtons = [], monthButtons = [], formButtons = [];

    function write(name, value) {
      var input = opts.inputs[name];
      input.value = String(value);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function refresh() {
      yearButtons.forEach(function (b) { b.setAttribute('aria-pressed', String(b._value === state.year)); });
      monthButtons.forEach(function (b) {
        b.disabled = state.year === nowY && b._value > nowM;
        b.setAttribute('aria-pressed', String(b._value === state.month));
      });
      formButtons.forEach(function (b) { b.setAttribute('aria-pressed', String(b._value === state.form)); });
      var chosen = formButtons.filter(function (b) { return b._value === state.form; })[0];
      pickTitle.textContent = chosen ? chosen._title : '';
    }

    var root = el('div', 'trp');
    var top = root.appendChild(el('div', 'trp-top'));
    var years = top.appendChild(el('section', 'trp-years'));
    years.appendChild(el('h3', null, 'Year'));
    var yearRow = years.appendChild(el('div', 'trp-row'));
    [nowY - 2, nowY - 1, nowY].forEach(function (y) {
      var b = yearRow.appendChild(el('button', 'trp-year'));
      b.type = 'button';
      b._value = y;
      b.appendChild(el('b', null, y));
      b.appendChild(el('span', null, y === nowY ? 'Current year' : ''));
      b.addEventListener('click', function () {
        state.year = y;
        write('year', y);
        if (y === nowY && state.month > nowM) { state.month = nowM; write('month', MONTHS[nowM]); }
        refresh();
      });
      yearButtons.push(b);
    });

    var months = top.appendChild(el('section', 'trp-months'));
    months.appendChild(el('h3', null, 'Month'));
    var grid = months.appendChild(el('div', 'trp-grid'));
    MONTHS.forEach(function (m, i) {
      var b = grid.appendChild(el('button', 'trp-month', m));
      b.type = 'button';
      b._value = i;
      b.addEventListener('click', function () { state.month = i; write('month', m); refresh(); });
      monthButtons.push(b);
    });

    var forms = top.appendChild(el('details', 'trp-forms'));
    if (portrait()) forms.setAttribute('open', '');
    var summary = forms.appendChild(el('summary'));
    summary.appendChild(el('span', 'trp-label', 'Form'));
    var pickTitle = summary.appendChild(el('span', 'trp-pick-title'));
    var list = forms.appendChild(el('div', 'trp-list'));
    var dash = root.appendChild(el('div', 'trp-dash'));
    dash.appendChild(opts.dashboard);

    function setForms(items) {
      list.textContent = '';
      formButtons = [];
      (items || []).filter(function (f) {
        return HIDDEN_FORMS.indexOf(f.id) === -1 && f.listed !== false && f.archived !== true;
      }).forEach(function (f) {
        var b = list.appendChild(el('button', 'trp-form'));
        b.type = 'button';
        b._value = f.id;
        b._title = f.title;
        b.appendChild(el('span', 'trp-dot'));
        b.appendChild(el('span', null, f.title));
        b.addEventListener('click', function () {
          state.form = f.id;
          write('form', f.id);
          if (!portrait()) forms.removeAttribute('open');
          refresh();
        });
        formButtons.push(b);
      });
      if (formButtons.length && !formButtons.some(function (b) { return b._value === state.form; })) {
        state.form = formButtons[0]._value;
        write('form', state.form);
      }
      refresh();
    }

    opts.mount.textContent = '';
    opts.mount.appendChild(root);
    write('year', state.year);
    write('month', MONTHS[state.month]);
    setForms(opts.forms);
    return { setForms: setForms };
  }

  window.TangerineReportPicker = { render: render };
})();
