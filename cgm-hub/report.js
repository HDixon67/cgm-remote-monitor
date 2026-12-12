/* CGM Hub: 📄 Report for your doctor. One printable page for 14 / 30 / 90 days: time in range,
 * your typical day (AGP), lows, how each meal goes, corrections, your settings and the changes you
 * made (with your reasons), experiments, top patterns, and your own questions.
 * Print or Save as PDF (browser print, or the Android print dialog in the app), or copy as text. */
(function () {
  'use strict';
  const C = window.CGMHubCore;
  const I = window.CGMHubInsights;
  if (!C || !I) return;
  const { $, el, sv, MIN, HOUR, DAY } = C;
  const median = (a) => { a = a.filter((x) => x != null && isFinite(x)); if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const pct = (s, q) => s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
  const amt = (mg) => (C.mmol() ? (mg / C.MGDL_PER_MMOL).toFixed(1) : String(Math.round(mg)));
  const sg = (mg) => (mg == null ? '–' : (mg >= 0 ? '+' : '−') + amt(Math.abs(mg)));
  const dfmt = (t) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  const Cap = window.Capacitor;
  const Printer = Cap && Cap.isNativePlatform && Cap.isNativePlatform() && Cap.Plugins ? Cap.Plugins.Print : null;
  let days = 14, modal = null, text = [];

  // ---------- numbers ----------
  function glucose (series, a, b) {
    const L = C.toMg(C.S.low), H = C.toMg(C.S.high);
    const n = series.length;
    if (!n) return null;
    const band = [0, 0, 0, 0, 0];
    let sum = 0, sum2 = 0;
    for (const p of series) { sum += p.mg; sum2 += p.mg * p.mg; band[p.mg < 54 ? 0 : p.mg < L ? 1 : p.mg <= H ? 2 : p.mg <= 250 ? 3 : 4]++; }
    const mean = sum / n, sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
    return { n, mean, cv: (sd / mean) * 100, gmi: 3.31 + 0.02392 * mean, band: band.map((x) => (x / n) * 100), active: Math.min(100, (n * 5 * MIN) / (b - a) * 100) };
  }
  function agp (series) {
    const bins = Array.from({ length: 48 }, () => []);
    for (const p of series) { const d = new Date(p.t); bins[d.getHours() * 2 + (d.getMinutes() >= 30 ? 1 : 0)].push(p.mg); }
    return bins.map((b) => { const s = b.sort((x, y) => x - y); return s.length >= 3 ? { p5: pct(s, 0.05), p25: pct(s, 0.25), p50: pct(s, 0.5), p75: pct(s, 0.75), p95: pct(s, 0.95) } : null; });
  }
  function agpSvg (bins) {
    const W = 640, Hh = 200, padL = 34, padR = 8, padT = 8, padB = 20;
    const L = C.toMg(C.S.low), H = C.toMg(C.S.high), lo = 40, hi = Math.max(300, ...bins.filter(Boolean).map((b) => b.p95));
    const x = (i) => padL + (i / 47) * (W - padL - padR);
    const y = (mg) => padT + (1 - (Math.min(hi, Math.max(lo, mg)) - lo) / (hi - lo)) * (Hh - padT - padB);
    const svg = sv('svg', { viewBox: `0 0 ${W} ${Hh}`, class: 'rp-agp', role: 'img', 'aria-label': 'Typical day glucose (AGP)' });
    svg.appendChild(sv('rect', { x: padL, y: y(H), width: W - padL - padR, height: y(L) - y(H), class: 'rp-band' }));
    for (const v of [54, L, H, 250]) { svg.appendChild(sv('line', { x1: padL, x2: W - padR, y1: y(v), y2: y(v), class: 'rp-grid' })); svg.appendChild(sv('text', { x: padL - 4, y: y(v) + 3, class: 'rp-y' }, C.fmtBG(v))); }
    for (let h = 0; h <= 24; h += 3) { const xi = padL + (h / 24) * (W - padL - padR); svg.appendChild(sv('text', { x: xi, y: Hh - 5, class: 'rp-x' }, h === 0 || h === 24 ? '12a' : h === 12 ? '12p' : h < 12 ? h + 'a' : (h - 12) + 'p')); }
    const runs = []; let cur = [];
    bins.forEach((b, i) => { if (b) cur.push([i, b]); else if (cur.length) { runs.push(cur); cur = []; } });
    if (cur.length) runs.push(cur);
    const band = (seg, a, b, cls) => svg.appendChild(sv('polygon', { class: cls, points: seg.map(([i, v]) => x(i) + ',' + y(v[b])).concat(seg.slice().reverse().map(([i, v]) => x(i) + ',' + y(v[a]))).join(' ') }));
    for (const seg of runs) {
      band(seg, 'p5', 'p95', 'rp-outer');
      band(seg, 'p25', 'p75', 'rp-inner');
      svg.appendChild(sv('polyline', { class: 'rp-med', points: seg.map(([i, v]) => x(i) + ',' + y(v.p50)).join(' ') }));
    }
    return svg;
  }

  // ---------- page ----------
  function section (root, title) { const s = el('section', 'rp-sec'); s.appendChild(el('h3', null, title)); root.appendChild(s); text.push('', title.replace(/^\S+\s/, '').toUpperCase()); return s; }
  function rows (sec, list, head) {
    const tb = el('table', 'rp-tbl');
    if (head) { const tr = el('tr'); head.forEach((h) => tr.appendChild(el('th', null, h))); tb.appendChild(el('thead')).appendChild(tr); text.push(head.join(' | ')); }
    const body = el('tbody');
    for (const r of list) { const tr = el('tr'); r.forEach((v) => tr.appendChild(el('td', null, v))); body.appendChild(tr); text.push(r.join(head ? ' | ' : ': ')); }
    tb.appendChild(body); sec.appendChild(tb);
  }
  function para (sec, t, cls) { sec.appendChild(el('p', cls || null, t)); text.push(t); }

  // ---------- 🩺 Clinician check-in (the triage cards on top) ----------
  const r1 = (v) => Math.round(v * 10) / 10;
  function card (box, cls, title) { const c = el('section', 'ck-card' + (cls ? ' ' + cls : '')); if (title) c.appendChild(el('h3', null, title)); box.appendChild(c); return c; }
  function goOut () { if (modal) { modal.hidden = true; document.body.classList.remove('rp-open'); } }
  async function checkIn (box, full, a, b, last, A0, A1, B0, B1) {
    box.textContent = '';
    const V = window.CGMHubVisits, X = window.CGMHubExplore;
    text.push('CLINICIAN CHECK-IN');
    // last visit recap
    if (last && V) {
      const c = card(box, 'ck-recap');
      const h = el('h3'); h.appendChild(el('span', 'ck-ic', '🩺')); h.appendChild(document.createTextNode(' Last Visit Recap • ' + V.titleOf(last))); c.appendChild(h);
      const ch = V.changeText(last);
      if (ch) { const p = el('p', 'ck-change'); p.appendChild(el('b', null, 'Change: ')); p.appendChild(document.createTextNode(ch)); c.appendChild(p); }
      else if (last.summary) c.appendChild(el('p', 'ck-change', last.summary));
      const strip = el('div', 'ck-strip', 'Working it out…'); c.appendChild(strip);
      const more = el('button', 'ck-link', 'View Visit Details ›'); more.type = 'button';
      more.addEventListener('click', () => { goOut(); V.openCare(); });
      c.appendChild(more);
      let o = null; try { o = V.outcomeText(await V.outcome(last)); } catch (e) { /* offline */ }
      strip.textContent = o ? (o.early ? o.tir : o.line) : 'Couldn’t work out the before/after (offline?).';
      if (o) { strip.classList.toggle('good', o.good === true); strip.classList.toggle('bad', o.good === false); }
      text.push('Last visit: ' + V.titleOf(last) + (ch ? ' · Change: ' + ch : ''), strip.textContent);
    }
    // glycemic summary, before vs after
    const sA = full.series.filter((p) => p.t >= A0 && p.t < A1), sB = full.series.filter((p) => p.t >= B0 && p.t < B1);
    const gA = glucose(sA, A0, A1), gB = glucose(sB, B0, B1);
    const c2 = card(box, null, 'Glycemic Summary (Before vs. After)');
    const vis = last && A0 === last.t;
    c2.appendChild(el('p', 'ck-sub', vis ? 'Since the ' + V.titleOf(last) + ' vs the same number of days before' : 'Last ' + days + ' days vs the ' + days + ' days before'));
    if (!gA) c2.appendChild(el('p', 'ck-sub', 'No CGM readings yet in this period.'));
    else {
      const L = C.toMg(C.S.low), H = C.toMg(C.S.high);
      const row = el('div', 'ck-glu');
      const left = el('div', 'ck-tir');
      left.appendChild(el('div', 'ck-k', 'TIME IN RANGE'));
      left.appendChild(el('div', 'ck-big', gA.band[2].toFixed(1) + '%'));
      if (gB) { const dl = gA.band[2] - gB.band[2]; left.appendChild(el('div', 'ck-delta ' + (dl > 0.5 ? 'up' : dl < -0.5 ? 'down' : ''), (dl >= 0 ? '↑ ' : '↓ ') + Math.abs(dl).toFixed(1) + '% vs prior')); }
      row.appendChild(left);
      const bars = el('div', 'ck-bars');
      const lab = ['>' + C.fmtBG(250), C.fmtBG(H) + '–' + C.fmtBG(250), C.fmtBG(L) + '–' + C.fmtBG(H), C.fmtBG(54) + '–' + C.fmtBG(L), '<' + C.fmtBG(54)];
      [4, 3, 2, 1, 0].forEach((k, i) => {
        const r = el('div', 'ck-bar'); r.appendChild(el('span', 'ck-bl', lab[i]));
        const tr = el('span', 'ck-bt'); const f = el('span', 'ck-bf b' + k); f.style.width = Math.max(gA.band[k] > 0 ? 2 : 0, gA.band[k]) + '%'; tr.appendChild(f); r.appendChild(tr);
        r.appendChild(el('span', 'ck-bp b' + k, (gA.band[k] > 0 && gA.band[k] < 1 ? '<1' : Math.round(gA.band[k])) + '%'));
        bars.appendChild(r);
      });
      row.appendChild(bars); c2.appendChild(row);
      // TDD from the doses logged in the period
      const ins = full.trs.filter((t) => t.t >= A0 && t.t < A1 && t.insulin > 0);
      const dd = Math.max(1, (Math.min(A1, Date.now()) - A0) / DAY);
      const tot = ins.reduce((s2, t) => s2 + t.insulin, 0), bas = ins.filter((t) => C.isBasal(t)).reduce((s2, t) => s2 + t.insulin, 0);
      const pills = el('div', 'ck-pills');
      const pill = (t) => { pills.appendChild(el('span', 'ck-pill', t)); };
      pill('GMI: ' + gA.gmi.toFixed(1) + '%');
      pill('CV: ' + gA.cv.toFixed(1) + '% (' + (gA.cv < 36 ? 'Stable' : 'High') + ')');
      pill('TDD: ' + (tot ? r1(tot / dd) + 'u' + (bas ? ' (' + Math.round((bas / tot) * 100) + '% basal)' : '') : '–'));
      c2.appendChild(pills);
      text.push('Time in range ' + gA.band[2].toFixed(1) + '%' + (gB ? ' (' + (gA.band[2] - gB.band[2] >= 0 ? '+' : '−') + Math.abs(gA.band[2] - gB.band[2]).toFixed(1) + '% vs prior)' : '') + ' · GMI ' + gA.gmi.toFixed(1) + '% · CV ' + gA.cv.toFixed(1) + '%' + (tot ? ' · TDD ' + r1(tot / dd) + 'u' : ''));
    }
    // meal & ratio check
    if (X) {
      const ev = X.events(full.series, full.trs).filter((e) => e.t >= A0 && e.t < A1);
      const F = (o) => Object.assign({ kind: [], slot: [], tod: [], start: [], after: [] }, o);
      const c3 = card(box, null, 'Meal & Ratio Check');
      const tbl = el('div', 'ck-rows');
      const status = (n, low, rise) => (n < 3 ? ['grey', 'Not enough yet'] : low >= 0.15 || (rise != null && rise >= 80) ? ['red', 'Needs review'] : low >= 0.05 || (rise != null && rise >= 50) ? ['amber', 'Borderline'] : ['green', 'In range']);
      const addRow = (name, set, mid, st, what) => {
        const r = el('button', 'ck-row'); r.type = 'button';
        r.appendChild(el('span', 'ck-rn', name + (set ? ' (' + set + ')' : '')));
        r.appendChild(el('span', 'ck-rm', mid));
        const s3 = el('span', 'ck-rs ' + st[0]); s3.appendChild(el('i')); s3.appendChild(document.createTextNode(st[1])); r.appendChild(s3);
        r.addEventListener('click', () => { goOut(); X.focusVisit(A0, what); });
        r.setAttribute('aria-label', name + ': ' + mid + ', ' + st[1] + '. Open in Explore');
        tbl.appendChild(r); text.push(name + (set ? ' (' + set + ')' : '') + ' | ' + mid + ' | ' + st[1]);
      };
      for (const [slot, label] of [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner']]) {
        const l = X.filter(ev, F({ kind: ['meal', 'mealcorr'], slot: [slot] }));
        if (!l.length) { addRow(label, '', 'none logged', ['grey', '–'], slot); continue; }
        const m = X.summarize(l);
        const icr = median(l.map((e) => e.icrSet));
        addRow(label, icr ? '1:' + r1(icr) : '', (m.rise != null ? '+' + amt(Math.max(0, m.rise)) + ' peak' : '–') + ' · ' + Math.round(m.low * 100) + '% low', status(l.length, m.low, m.rise), slot);
      }
      const cl = X.filter(ev, F({ kind: ['corr'] }));
      if (cl.length) {
        const m = X.summarize(cl);
        let st = status(cl.length, m.low, null);
        if (st[0] === 'green') st = ['green', 'Target met'];
        if (st[0] === 'green' && m.perUnit != null && m.isf && Math.abs(m.perUnit - m.isf) / m.isf > 0.4) st = ['amber', 'Borderline'];
        addRow('Corrections', m.isf ? amt(m.isf) : '', (m.perUnit != null ? '−' + amt(m.perUnit) + '/u' : '–') + ' · ' + Math.round(m.low * 100) + '% low', st, 'corr');
      } else addRow('Corrections', '', 'none logged', ['grey', '–'], 'corr');
      c3.appendChild(tbl);
      c3.appendChild(el('p', 'ck-sub', 'Tap a row to see the 2-hour curves in Explore. Peak = typical rise after eating, in ' + C.unitLabel() + '.'));
    }
    const cta = el('button', 'ck-cta', '＋ Log Today’s Visit & Changes'); cta.type = 'button';
    cta.addEventListener('click', () => { goOut(); C.go('log'); if (window.CGMHubLogHub) window.CGMHubLogHub.openSheet('visit'); });
    box.appendChild(cta);
    box.appendChild(el('h3', 'ck-full', '📄 Full report'));
  }

  async function build (root) {
    text = [];
    root.textContent = '';
    const ckBox = modal.querySelector('.ck-wrap'); ckBox.textContent = '';
    root.appendChild(el('p', 'muted', 'Putting your report together…'));
    const b = Date.now(), a = b - days * DAY;
    let d, full, changes = [], last = null;
    try { const V = window.CGMHubVisits; if (V) last = (await V.list()).find((v) => v.t <= b) || null; } catch (e) { /* no visits */ }
    // before vs after: since the last visit when it's in this period, otherwise this period vs the one before
    let A0 = a, A1 = b, B0 = a - (b - a), B1 = a;
    if (last && last.t >= a && b - last.t >= 3 * HOUR) { A0 = last.t; B0 = last.t - (b - last.t); B1 = last.t; }
    try { full = await I.loadData(Math.min(a, B0), b); d = { series: full.series.filter((p) => p.t >= a), trs: full.trs.filter((t) => t.t >= a) }; } catch (e) { root.textContent = ''; root.appendChild(el('p', null, 'Couldn’t load your data (offline?).')); return; }
    try { await checkIn(ckBox, full, a, b, last, A0, A1, B0, B1); } catch (e) { ckBox.textContent = ''; }
    try { if (window.CGMHubChanges) changes = (await window.CGMHubChanges.list()).filter((c) => c.t >= a); } catch (e) { /* none */ }
    root.textContent = '';
    const u = C.unitLabel();
    const g = glucose(d.series, a, b);
    // header
    const hd = el('header', 'rp-head');
    hd.appendChild(el('h2', null, 'Diabetes report'));
    hd.appendChild(el('div', 'rp-sub', dfmt(a) + ' – ' + dfmt(b) + ' · ' + days + ' days' + (g ? ' · CGM worn ' + Math.round(g.active) + '% of the time' : '')));
    root.appendChild(hd);
    text.push('DIABETES REPORT (Glyco Quest)', dfmt(a) + ' – ' + dfmt(b) + ' · ' + days + ' days' + (g ? ' · CGM worn ' + Math.round(g.active) + '%' : ''));
    if (!g) { para(root, 'No CGM readings in this period.'); return; }

    // glucose
    let s = section(root, '📊 Glucose');
    const L = C.toMg(C.S.low), H = C.toMg(C.S.high);
    const names = ['Very low (<' + C.fmtBG(54) + ')', 'Low (' + C.fmtBG(54) + '–' + C.fmtBG(L) + ')', 'In range (' + C.fmtBG(L) + '–' + C.fmtBG(H) + ')', 'High (' + C.fmtBG(H) + '–' + C.fmtBG(250) + ')', 'Very high (>' + C.fmtBG(250) + ')'];
    const bar = el('div', 'rp-tir');
    g.band.slice().reverse().forEach((p, i) => { const k = 4 - i; const seg = el('div', 'rp-tir-' + k); seg.style.flexGrow = String(Math.max(p, 0.0001)); if (p >= 4) seg.textContent = Math.round(p) + '%'; bar.appendChild(seg); });
    const grid = el('div', 'rp-two');
    grid.appendChild(bar);
    const legend = el('div');
    s.appendChild(grid);
    rows(legend, names.map((n, i) => [n, (g.band[i] < 1 && g.band[i] > 0 ? '<1' : Math.round(g.band[i])) + '%']).reverse());
    rows(legend, [['Average', C.fmtBG(g.mean) + ' ' + u], ['GMI (est. A1c)', g.gmi.toFixed(1) + '%'], ['Variability (CV)', Math.round(g.cv) + '%' + (g.cv > 36 ? ' (high)' : '')]]);
    grid.appendChild(legend);
    para(s, 'Targets for most adults: in range over 70%, low under 4%, very low under 1%, CV 36% or less.', 'rp-note');

    s = section(root, '🕐 Typical day (AGP)');
    s.appendChild(agpSvg(agp(d.series)));
    para(s, 'Line = median. Dark band = middle 50% of days. Light band = 5th–95th percentile. Green = target range.', 'rp-note');

    // lows
    if (window.CGMHubLows) {
      const r = window.CGMHubLows.compute(d.series, d.trs);
      s = section(root, '🥴 Lows');
      if (!r.lows.length) para(s, 'No lows in this period.');
      else {
        rows(s, [
          ['Lows', r.lows.length + ' (' + (Math.round(r.perWeek * 10) / 10) + ' per week), ' + r.severe + ' under ' + C.fmtBG(54)],
          ['Time low', r.minutes + ' min total'],
          ['When', r.tod.filter((x) => x[2]).map((x) => x[1].replace(/^\S+\s/, '') + ' ' + x[2]).join(', ')],
          ['What came before', r.causes.map((x) => x[1].replace(/^\S+\s/, '') + ': ' + x[2]).join('; ')],
          ['Symptoms logged', r.symptoms.length ? r.symptoms.map(([n, c]) => n + ' ×' + c).join(', ') : 'none logged'],
          ['Usual treatment', r.grams != null ? Math.round(r.grams) + ' g fast carbs' + (r.back != null ? ', back in range in ~' + Math.round(r.back / MIN) + ' min' : '') + (r.used.length ? ', went high after ' + r.bounce + ' of ' + r.used.length : '') : '–'],
        ]);
      }
    }

    // meals + corrections
    const X = window.CGMHubExplore;
    if (X) {
      const ev = X.events(d.series, d.trs);
      const F = (o) => Object.assign({ kind: [], slot: [], tod: [], start: [], after: [] }, o);
      const mrows = [];
      for (const [slot, label] of [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner'], ['snack', 'Snacks']]) {
        const l = X.filter(ev, F({ kind: ['meal', 'mealcorr'], slot: [slot] }));
        if (!l.length) continue;
        const m = X.summarize(l);
        mrows.push([label, String(l.length), m.carbs != null ? Math.round(m.carbs) + ' g' : '–', m.units != null ? Math.round(m.units * 10) / 10 + ' u' : '–', m.pre != null ? C.fmtBG(m.pre) : '–', sg(m.d[2]), sg(m.d[4]), Math.round(m.low * 100) + '%']);
      }
      if (mrows.length) {
        s = section(root, '🍽️ Meals');
        rows(s, mrows, ['Meal', 'n', 'Carbs', 'Insulin', 'Start', '2 h', '4 h', 'Went low']);
        para(s, 'Typical (median) values. 2 h / 4 h = change from the start, only counted until the next food or dose.', 'rp-note');
      }
      const corr = X.filter(ev, F({ kind: ['corr'] }));
      if (corr.length) {
        const m = X.summarize(corr);
        s = section(root, '💧 Corrections (insulin, no food)');
        rows(s, [['Corrections', String(corr.length) + ' (median ' + (m.units != null ? Math.round(m.units * 10) / 10 : '–') + ' u from ' + (m.pre != null ? C.fmtBG(m.pre) : '–') + ')'], ['1 unit actually dropped', m.perUnit != null ? amt(m.perUnit) + ' ' + u + ' (from ' + m.nPer + ')' : '–'], ['Correction factor set to', m.isf != null ? amt(m.isf) + ' ' + u : '–'], ['Went low after', Math.round(m.low * 100) + '%']]);
      }
    }

    // settings now + changes
    s = section(root, '⚙️ Settings in use now');
    const Ch = window.CGMHubChanges;
    const sched = C.S.sched || {};
    const set = [];
    if (Ch) {
      set.push(['Carb ratio (ICR)', sched.ratio && sched.ratio.length ? Ch.describe('ratio', sched.ratio) : C.S.ratio ? '1:' + C.S.ratio : '–']);
      set.push(['Correction (ISF)', sched.isf && sched.isf.length ? Ch.describe('isf', sched.isf) : C.S.isf ? C.S.isf + ' ' + u + '/u' : '–']);
      set.push(['Target', sched.target && sched.target.length ? Ch.describe('target', sched.target) : C.S.target + ' ' + u]);
    }
    set.push(['Range', C.fmtBG(L) + '–' + C.fmtBG(H) + ' ' + u]);
    if (C.S.basalUnits) set.push(['Long-acting', (C.S.basalName ? C.S.basalName + ' ' : '') + C.S.basalUnits + ' u']);
    if (C.S.dia) set.push(['Insulin duration', C.S.dia + ' h']);
    rows(s, set);
    if (changes.length && Ch) {
      s = section(root, '📜 Changes I made');
      rows(s, changes.slice().reverse().map((c) => [new Date(c.t).toLocaleDateString([], { day: 'numeric', month: 'short' }), (Ch.KINDS[c.what] || ['', c.what])[1] + (c.win ? ' (' + c.win + ')' : ''), (c.from || '?') + ' → ' + (c.to || '?'), [c.reasons.join(', '), c.note || c.notes].filter(Boolean).join(' · ') || (c.auto ? 'changed in settings' : '')]), ['Date', 'Setting', 'Change', 'Why']);
    }

    // experiments
    const G = window.CGMHubGame;
    if (G) {
      const ex = [].concat(G.experiment ? [G.experiment] : [], G.past || []).filter((e) => e && e.start && new Date(e.start).getTime() >= a - 7 * DAY);
      if (ex.length) {
        s = section(root, '🧪 Things I tried');
        rows(s, ex.map((e) => [e.start, (e.title || '') + (e.text ? ': ' + e.text : ''), e.finished ? (e.result || 'done') : 'ongoing']));
      }
    }

    // patterns
    try {
      const res = I.analyze(d.series, d.trs);
      const top = res.insights.slice().sort((x, y) => (y.sev || 0) - (x.sev || 0)).slice(0, 4);
      if (top.length) {
        s = section(root, '💡 Patterns');
        for (const p of top) { const li = el('p'); li.appendChild(el('b', null, p.title + '. ')); li.appendChild(document.createTextNode(p.what || '')); s.appendChild(li); text.push('- ' + p.title + '. ' + (p.what || '')); }
      }
    } catch (e) { /* patterns are optional */ }

    // my questions
    s = section(root, '📝 My notes & questions');
    const ta = el('textarea', 'rp-notes'); ta.rows = 4; ta.placeholder = 'e.g. Should I change my lunch ratio? I keep going low around 3 PM.';
    ta.value = C.S.reportNotes || '';
    const out = el('div', 'rp-notes-print'); out.textContent = ta.value;
    ta.addEventListener('input', () => { C.S.reportNotes = ta.value; out.textContent = ta.value; C.saveSettings(); });
    s.appendChild(ta); s.appendChild(out);
    root.appendChild(el('p', 'rp-foot', 'Made with Glyco Quest from Nightscout data · ' + dfmt(Date.now())));
  }

  function ensure () {
    if (modal) return modal;
    modal = el('div', 'rp-modal');
    modal.id = 'report-modal';
    modal.hidden = true;
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', 'Report for your doctor');
    modal.setAttribute('aria-label', 'Clinician check-in');
    const bar = el('div', 'rp-actions');
    const top = el('div', 'ck-top');
    const close = el('button', 'ck-back', '‹'); close.type = 'button'; close.setAttribute('aria-label', 'Back');
    close.addEventListener('click', () => { modal.hidden = true; document.body.classList.remove('rp-open'); });
    const pr = el('button', 'ck-pdf', '📄 PDF / Share'); pr.type = 'button';
    top.append(close, el('h2', null, 'Clinician Check-In'), pr);
    bar.appendChild(top);
    const seg = el('div', 'chips');
    for (const n of [14, 30, 90]) { const c = el('button', 'chip', n + ' days'); c.type = 'button'; c.dataset.n = n; c.addEventListener('click', () => { days = n; paint(); }); seg.appendChild(c); }
    pr.addEventListener('click', async () => {
      const native = Cap && Cap.isNativePlatform && Cap.isNativePlatform();
      const has = native && Cap.isPluginAvailable ? Cap.isPluginAvailable('Print') : !!Printer;
      if (native && !has) { note('📲 Saving as PDF needs the newest Glyco Quest app. Settings → Connections → Health Connect → “Get the Android app”, install it over this one, then try again. Or use 📋 Copy text.'); return; }
      if (native) {
        try { await Printer.print({ name: 'Glyco Quest report ' + new Date().toISOString().slice(0, 10) }); } catch (e) { note('Couldn’t open the print screen: ' + (e && e.message ? e.message : e) + '. Use 📋 Copy text instead.'); }
        return;
      }
      try { window.print(); } catch (e) { note('This browser can’t print. Use 📋 Copy text instead.'); }
    });
    const note = (t) => { let n = bar.querySelector('.rp-note-msg'); if (!n) { n = el('p', 'notice warn rp-note-msg'); bar.appendChild(n); } n.textContent = t; };
    const cp = el('button', 'chip ck-copy', '📋 Copy text'); cp.type = 'button';
    cp.addEventListener('click', async () => {
      const t = text.concat(C.S.reportNotes ? ['', 'MY NOTES & QUESTIONS', C.S.reportNotes] : []).join('\n');
      try { await navigator.clipboard.writeText(t); cp.textContent = '✅ Copied'; } catch (e) { const ta = el('textarea', 'ex-copy'); ta.value = t; ta.readOnly = true; bar.appendChild(ta); ta.select(); cp.textContent = 'Select all & copy below'; }
      setTimeout(() => { cp.textContent = '📋 Copy text'; }, 2500);
    });
    seg.appendChild(cp); bar.appendChild(seg);
    modal.appendChild(bar);
    modal.appendChild(el('div', 'ck-wrap'));
    modal.appendChild(el('div', 'rp-page'));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close.click(); });
    document.body.appendChild(modal);
    return modal;
  }
  function paint () {
    const m = ensure();
    m.querySelectorAll('.rp-actions .chip').forEach((c) => c.classList.toggle('on', Number(c.dataset.n) === days));
    build(m.querySelector('.rp-page'));
  }
  function open () { const m = ensure(); m.hidden = false; document.body.classList.add('rp-open'); m.scrollTop = 0; paint(); }

  document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('[data-report]')) open(); });
  window.CGMHubReport = { open, glucose, agp };
})();
