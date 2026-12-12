/* CGM Hub: 📈 Insights. One sticky header (time span, ‹ ›, ⇄ Compare) drives three sub-tabs:
 * Stats (this file), Patterns (patterns.js) and Explore (explore.js). Other modules ask for the
 * current period with CGMHubHistory.period() and get told about changes with onChange(fn). */
(function () {
  'use strict';
  const C = window.CGMHubCore;
  const I = window.CGMHubInsights;
  if (!C || !I) return;
  const { $, el, sv, MIN, HOUR, DAY } = C;

  // ---------- state (remembered on this phone) ----------
  const KEY = 'cgmhub.ix.v1';
  let cmpOpen = false; // the B picker is open (otherwise a one-line summary)
  const st = Object.assign({ days: 7, endOff: 0, custom: null, cmp: false, cmpB: 'prev', cmpCustom: null, tab: 'stats' }, (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } })());
  st.endOff = 0; // always open on "now"
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ days: st.days, tab: st.tab, cmp: st.cmp, cmpB: /^change:/.test(st.cmpB) ? 'change' : st.cmpB })); } catch (e) { /* private mode */ } };
  let busy = false, again = false, lastRun = 0, changes = [];
  const listeners = [];

  const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const tomorrow = () => dayStart(Date.now()) + DAY;
  const fmt = (t, y) => new Date(t).toLocaleDateString([], y ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
  const spanText = (a, b) => (b - a <= DAY + HOUR ? new Date(a).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : fmt(a) + ' – ' + fmt(b - 1, true));

  // the focus period [a, b) and, with Compare on, the baseline
  function rangeA () {
    if (st.days === 'custom' && st.custom) return st.custom.slice();
    const n = st.days === 'custom' ? 7 : st.days;
    const b = tomorrow() - st.endOff * n * DAY;
    return [b - n * DAY, b];
  }
  function rangeB (a, b) {
    const span = b - a;
    if (st.cmpB === 'p7') return [a - 7 * DAY, a];
    if (st.cmpB === 'p14') return [a - 14 * DAY, a];
    if (st.cmpB === 'custom' && st.cmpCustom) return st.cmpCustom.slice();
    if (/^change:/.test(st.cmpB)) { const t = Number(st.cmpB.slice(7)); return [t - Math.max(span, 3 * DAY), t]; }
    return [a - span, a];
  }
  function cmpLabel () {
    if (st.cmpB === 'p7') return 'the 7 days before';
    if (st.cmpB === 'p14') return 'the 14 days before';
    if (st.cmpB === 'custom') return 'your custom period';
    if (/^change:/.test(st.cmpB)) { const c = changes.find((x) => 'change:' + x.t === st.cmpB); if (c) return 'before ' + fmt(c.t) + ' change'; const t = Number(st.cmpB.slice(7)); const V = window.CGMHubVisits && window.CGMHubVisits.visitAt && window.CGMHubVisits.visitAt(t); return V ? 'before ' + fmt(t) + ' visit' : 'before ' + fmt(t); }
    return 'the period before';
  }
  function label (a, b) {
    const n = Math.round((b - a) / DAY);
    if (b === tomorrow()) return n === 1 ? 'Today' : 'Last ' + n + ' days';
    if (n === 1 && b === tomorrow() - DAY) return 'Yesterday';
    return n === 1 ? new Date(a).toLocaleDateString([], { weekday: 'long' }) : n + ' days';
  }
  function period () {
    const [a, b] = rangeA();
    const out = { a, b, days: Math.max(1, Math.round((b - a) / DAY)), label: label(a, b), sub: spanText(a, b), tab: st.tab, cmp: null };
    if (st.cmp) { const [ca, cb] = rangeB(a, b); out.cmp = { a: ca, b: cb, label: cmpLabel(), sub: spanText(ca, cb), change: /^change:/.test(st.cmpB) ? Number(st.cmpB.slice(7)) : null }; }
    return out;
  }
  const notify = (why) => listeners.forEach((f) => { try { f(period(), why); } catch (e) { /* a broken tab shouldn't break the others */ } });

  // ---------- stats from 5-minute series ----------
  function glucoseStats (series) {
    const L = C.toMg(C.S.low), H = C.toMg(C.S.high);
    const n = series.length;
    if (n < 12) return null;
    let s = 0, s2 = 0, nl = 0, nh = 0, min = Infinity, max = -Infinity;
    const bins = [0, 0, 0, 0, 0]; // <54, 54-L, L-H, H-250, >250
    for (const p of series) {
      s += p.mg; s2 += p.mg * p.mg; if (p.mg < L) nl++; else if (p.mg > H) nh++; min = Math.min(min, p.mg); max = Math.max(max, p.mg);
      bins[p.mg < 54 ? 0 : p.mg < L ? 1 : p.mg <= H ? 2 : p.mg <= 250 ? 3 : 4]++;
    }
    const mean = s / n, cv = (Math.sqrt(Math.max(0, s2 / n - mean * mean)) / mean) * 100;
    const runs = (test) => {
      let count = 0, time = 0, start = null, prev = null;
      for (const p of series) {
        if (test(p.mg)) { if (start === null || p.t - prev > 15 * MIN) { if (start !== null) time += prev - start + 5 * MIN; count++; start = p.t; } prev = p.t; }
        else if (start !== null) { time += prev - start + 5 * MIN; start = null; }
      }
      if (start !== null) time += prev - start + 5 * MIN;
      return { count, time };
    };
    return { n, mean, cv, tir: ((n - nl - nh) / n) * 100, min, max, bins: bins.map((x) => (x / n) * 100), lows: runs((v) => v < L), highs: runs((v) => v > H) };
  }
  const dur = (ms) => { const m = Math.round(ms / MIN); return m < 60 ? m + ' min' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm'; };

  // ---------- header ----------
  function paintHeader () {
    const p = period();
    document.querySelectorAll('#ix-range [data-d]').forEach((b) => { const on = String(st.days) === b.dataset.d; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $('hist-label').textContent = p.label;
    $('ix-sub').textContent = p.sub;
    $('hist-next').disabled = p.b >= tomorrow();
    const cb = $('ix-cmp-btn'); cb.classList.toggle('on', st.cmp); cb.setAttribute('aria-pressed', String(st.cmp));
    $('ix-cmp').hidden = !st.cmp || !cmpOpen;
    $('ix-cmp-mini').hidden = !st.cmp || cmpOpen;
    document.querySelectorAll('[data-ixtab]').forEach((b) => { const on = b.dataset.ixtab === st.tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
    document.querySelectorAll('[data-ixpane]').forEach((x) => { x.hidden = x.dataset.ixpane !== st.tab; });
    $('view-trends').classList.toggle('ix-1d', p.days === 1);
    $('view-trends').classList.toggle('ix-chg', st.tab === 'changes'); // the Changes tab picks its own dates
    if (st.cmp) paintCompare(p);
  }
  function paintCompare (p) {
    const near = changes.find((c) => c.t >= p.a - 2 * DAY && c.t <= p.a + 2 * DAY);
    $('ix-cmp-a').textContent = p.label + ' · ' + p.sub + (near ? ' (after your ' + fmt(near.t) + ' change)' : '');
    const box = $('ix-cmp-b'); box.textContent = '';
    const latest = changes.find((c) => c.t < p.b);
    const opts = [['prev', 'Previous ' + p.days + 'd'], ['p7', 'Prior 7d'], ['p14', 'Prior 14d']];
    if (latest) opts.push(['change:' + latest.t, '⚙️ Before vs after ' + fmt(latest.t) + ' change']);
    opts.push(['custom', 'Custom']);
    for (const [k, t] of opts) {
      const c = el('button', 'chip' + (st.cmpB === k ? ' on' : ''), t); c.type = 'button'; c.setAttribute('aria-pressed', String(st.cmpB === k));
      c.addEventListener('click', () => {
        if (k === 'custom') { pickRange('Compare with…', st.cmpCustom || rangeB(p.a, p.b), (r) => { st.cmpCustom = r; st.cmpB = 'custom'; cmpOpen = false; changed('cmp'); }); return; }
        if (/^change:/.test(k)) { const t2 = Number(k.slice(7)); st.days = st.days === 'custom' ? 7 : st.days; st.endOff = 0; if (t2 > Date.now() - st.days * DAY) { /* focus = since the change */ st.custom = [dayStart(t2), tomorrow()]; st.days = 'custom'; } }
        st.cmpB = k; cmpOpen = false; changed('cmp');
      });
      box.appendChild(c);
    }
    if (p.cmp) box.appendChild(el('div', 'muted small ix-cmp-sub', 'B: ' + p.cmp.sub));
    const cur = opts.find(([k]) => k === st.cmpB);
    $('ix-cmp-mini-t').textContent = (cur && !/^(prev|p7|p14)$/.test(cur[0]) ? cur[1].replace(/^⚙️ /, '') + ' · ' : '') + (p.cmp ? p.cmp.sub : '');
  }
  // a small sheet with two date fields
  function pickRange (title, cur, done) {
    const HS = window.CGMHubHomeSheets;
    const toD = (t) => C.toLocalInput(new Date(t)).slice(0, 10);
    const fill = (c) => {
      const row = el('div', 'hs-split');
      const f = (lab, v) => { const l = el('label', 'field'); l.appendChild(el('span', null, lab)); const i = el('input'); i.type = 'date'; i.value = toD(v); i.max = toD(Date.now()); l.appendChild(i); row.appendChild(l); return i; };
      const fa = f('From', cur[0]), fb = f('To', cur[1] - 1);
      c.appendChild(row);
      const go = el('button', 'btn primary', 'Show this period'); go.type = 'button';
      go.addEventListener('click', () => {
        const pa = fa.value.split('-').map(Number), pb = fb.value.split('-').map(Number);
        if (pa.length < 3 || pb.length < 3) return;
        const a = new Date(pa[0], pa[1] - 1, pa[2]).getTime(), b = new Date(pb[0], pb[1] - 1, pb[2]).getTime() + DAY;
        if (!(b > a)) { go.textContent = '“To” needs to be after “From”'; return; }
        if (HS) HS.close();
        done([a, Math.min(b, tomorrow())]);
      });
      c.appendChild(go);
    };
    if (HS && HS.sheet) HS.sheet(title, fill, 'ix-range-sheet');
  }
  function changed (why) { save(); paintHeader(); render(); notify(why); }

  // ---------- Stats: hero ----------
  function distribution (s) {
    const box = $('ix-dist'); box.textContent = '';
    if (!s) return;
    const L = C.toMg(C.S.low), H = C.toMg(C.S.high);
    const r = (mg) => C.fmtBG(mg);
    const rows = [['vhigh', '> ' + r(250), s.bins[4]], ['high', r(H + 1) + '–' + r(250), s.bins[3]], ['in', r(L) + '–' + r(H), s.bins[2]], ['low', r(54) + '–' + r(L - 1), s.bins[1]], ['vlow', '< ' + r(54), s.bins[0]]];
    for (const [k, lab, v] of rows) {
      const row = el('div', 'ix-dist-row ' + k);
      row.appendChild(el('span', 'ix-dist-k', lab));
      const bar = el('span', 'ix-dist-bar'); const fill = el('i'); fill.style.width = Math.max(v > 0 ? 2 : 0, v) + '%'; bar.appendChild(fill); row.appendChild(bar);
      row.appendChild(el('b', null, v > 0 && v < 1 ? '<1%' : Math.round(v) + '%'));
      box.appendChild(row);
    }
  }
  function delta (id, cur, prev, fmtV, goodDown, word) {
    const n = $(id); if (!n) return;
    if (cur == null || prev == null) { n.textContent = ''; n.className = 'ix-dl'; return; }
    const d = cur - prev;
    const good = goodDown ? d <= 0 : d >= 0;
    n.textContent = (d >= 0 ? '↑ ' : '↓ ') + fmtV(Math.abs(d)) + (word ? ' ' + word : '');
    n.className = 'ix-dl ' + (Math.abs(d) < 0.05 ? '' : good ? 'up' : 'down');
  }

  // ---------- Stats: the day chart (1d), with Period B as a dashed ghost ----------
  function dayChart (series, trs, a, b, ghost) {
    const svg = $('hist-chart');
    svg.textContent = '';
    const W = svg.clientWidth || 340, Hh = 220;
    svg.setAttribute('viewBox', `0 0 ${W} ${Hh}`);
    if (!series.length) { svg.appendChild(sv('text', { class: 'axis-text', x: W / 2, y: Hh / 2, 'text-anchor': 'middle' }, 'No readings for this day')); return; }
    const L = C.toMg(C.S.low), H = C.toMg(C.S.high);
    const padL = 6, padR = 34, padT = 22, padB = 22;
    const all = series.concat(ghost ? ghost.series : []);
    const maxMg = Math.max(C.toMg(C.mmol() ? 15 : 270), ...all.map((p) => p.mg)) + 10, minMg = C.mmol() ? 2 * C.MGDL_PER_MMOL : 40;
    const x = (t) => padL + ((t - a) / (b - a)) * (W - padL - padR);
    const y = (mg) => padT + (1 - (Math.min(maxMg, Math.max(minMg, mg)) - minMg) / (maxMg - minMg)) * (Hh - padT - padB);
    svg.appendChild(sv('rect', { class: 'band', x: padL, y: y(H), width: W - padL - padR, height: y(L) - y(H) }));
    const ticks = C.mmol() ? [3, 6, 9, 12, 15, 18, 21] : [54, 108, 162, 216, 270, 324];
    for (const tv of ticks) { const mg = C.mmol() ? tv * C.MGDL_PER_MMOL : tv; if (mg < minMg || mg > maxMg) continue; svg.appendChild(sv('line', { class: 'grid', x1: padL, x2: W - padR, y1: y(mg), y2: y(mg) })); svg.appendChild(sv('text', { class: 'axis-text', x: W - padR + 4, y: y(mg) + 4 }, String(tv))); }
    svg.appendChild(sv('line', { class: 'lim-low', x1: padL, x2: W - padR, y1: y(L), y2: y(L) }));
    svg.appendChild(sv('line', { class: 'lim-high', x1: padL, x2: W - padR, y1: y(H), y2: y(H) }));
    [0, 6, 12, 18].forEach((h) => svg.appendChild(sv('text', { class: 'axis-text', x: x(a + h * HOUR) + (h ? 0 : 8), y: Hh - 6, 'text-anchor': h ? 'middle' : 'start' }, new Date(a + h * HOUR).toLocaleTimeString([], { hour: 'numeric' }))));
    if (ghost && ghost.series.length) {
      let d = '', prev = null;
      for (const p of ghost.series) { const t = p.t + ghost.shift; if (t < a || t > b) continue; d += (prev && t - prev <= 20 * MIN ? 'L' : 'M') + x(t).toFixed(1) + ' ' + y(p.mg).toFixed(1); prev = t; }
      if (d) svg.appendChild(sv('path', { d, class: 'hl-ghost' }));
    }
    let seg = [], cls = null, prev = null;
    const flush = () => { if (seg.length > 1) svg.appendChild(sv('polyline', { class: 'hl hl-' + cls, points: seg.join(' ') })); };
    for (const p of series) {
      const c = p.mg < L ? 'low' : p.mg > H ? 'high' : 'in';
      const pt = `${x(p.t).toFixed(1)},${y(p.mg).toFixed(1)}`;
      if (prev && (p.t - prev.t > 20 * MIN)) { flush(); seg = []; cls = c; }
      if (cls !== null && c !== cls) { seg.push(pt); flush(); seg = [seg[seg.length - 1]]; }
      cls = c; seg.push(pt); prev = p;
    }
    flush();
    C.drawBadges(svg, trs, x, (t) => t.t >= a && t.t < b, { small: true, rows: [9, 25, 41] });
  }

  // ---------- Stats: 2×2 daily averages (tap a tile for the full breakdown) ----------
  let openTile = null;
  function grid (trs, a, b, hd, days) {
    const box = $('hist-sum');
    box.textContent = '';
    const dayKeys = new Set(trs.filter((t) => t.insulin || t.carbs || t.eventType === 'Exercise' || t.water).map((t) => new Date(t.t).toDateString()));
    const per = days === 1 ? 1 : Math.max(1, dayKeys.size);
    $('hist-sum-note').textContent = days === 1 ? '' : `Daily averages · logged on ${dayKeys.size} of ${days} days` + (dayKeys.size < days ? ' (averages count logged days only)' : '');
    const sum = (f) => trs.reduce((s, t) => s + (f(t) || 0), 0);
    const one = (v) => (Math.round(v * 10) / 10).toString();
    const avg = (f) => { const v = (hd || []).map(f).filter((x) => x != null && x > 0); return v.length ? v.reduce((p, q) => p + q, 0) / v.length : null; };
    const rapid = sum((t) => (C.isBasal(t) ? 0 : t.insulin)), basal = sum((t) => (C.isBasal(t) ? t.insulin : 0));
    const carbs = sum((t) => t.carbs), prot = sum((t) => t.protein), fib = sum((t) => t.fiber), fat = sum((t) => t.fat), kcal = sum((t) => t.calories);
    const water = sum((t) => t.water), exMin = sum((t) => (t.eventType === 'Exercise' ? t.duration : 0));
    const steps = avg((s) => s.steps), slp = avg((s) => s.sleepMin), rhr = avg((s) => s.restingHR), hex = avg((s) => s.exerciseMin);
    let phase = '';
    try { const F = window.CGMHubFeatures; const m = F.cycleModel(); const p = m.cycles.length ? F.phaseAt(Math.min(b, Date.now()) - 1, m) : null; if (p) phase = F.phaseName ? F.phaseName(p.phase) : p.phase; } catch (e) { /* no cycle */ }
    const moods = trs.filter((t) => t.eventType === 'Mood');
    const tiles = [
      { k: 'ins', ic: '💉', name: 'Insulin', v: one((rapid + basal) / per) + 'u' + (days === 1 ? '' : ' / day'), sub: one(rapid / per) + 'u rapid · ' + one(basal / per) + 'u long',
        more: [['⚡ Rapid', one(rapid / per) + ' u'], ['🌙 Long-acting', one(basal / per) + ' u'], ['💧 Doses logged', String(trs.filter((t) => t.insulin > 0).length)]] },
      { k: 'carb', ic: '🍞', name: 'Nutrition', v: Math.round(carbs / per) + 'g carbs', sub: Math.round(prot / per) + 'g protein · ' + one(fib / per) + 'g fibre',
        more: [['🔥 Calories', kcal ? Math.round(kcal / per) + ' kcal' : '–'], ['🥚 Protein', Math.round(prot / per) + ' g'], ['🥑 Fat', Math.round(fat / per) + ' g'], ['🥦 Fibre', one(fib / per) + ' g']] },
      { k: 'move', ic: '💧', name: 'Hydration & Steps', v: water ? one(water / per / 1000) + ' L water' : steps ? Math.round(steps).toLocaleString() + ' steps' : '–', sub: [steps && water ? Math.round(steps).toLocaleString() + ' steps' : '', (exMin / per || hex) ? Math.round(exMin / per || hex) + ' min active' : ''].filter(Boolean).join(' · ') || 'log water or connect Health',
        more: [['💧 Water', water ? one(water / per / 1000) + ' L' : '–'], ['👟 Steps', steps ? Math.round(steps).toLocaleString() : '–'], ['🏃 Activity logged', exMin ? Math.round(exMin / per) + ' min' : '–'], ['🏋️ Workouts (Health)', hex ? Math.round(hex) + ' min' : '–'], ['❤️ Resting heart rate', rhr ? Math.round(rhr) + ' bpm' : '–']] },
      { k: 'sleep', ic: '😴', name: 'Sleep & Cycle', v: slp ? Math.floor(slp / 60) + 'h ' + Math.round(slp % 60) + 'm' + (days === 1 ? '' : ' avg') : '–', sub: phase ? '🌙 ' + phase : moods.length ? '🙂 ' + (moods[moods.length - 1].notes || '').replace(/^Feeling: /, '') : 'connect Health for sleep',
        more: [['😴 Sleep', slp ? Math.floor(slp / 60) + 'h ' + Math.round(slp % 60) + 'm' : '–'], ['🌙 Cycle phase', phase || '–'], ['🙂 Feeling', moods.length ? moods.map((m) => (m.notes || '').replace(/^Feeling: /, '')).slice(-3).join(' / ') : '–']] },
    ];
    for (const t of tiles) {
      const b2 = el('button', 'ix-tile ix-' + t.k + (openTile === t.k ? ' on' : '')); b2.type = 'button'; b2.setAttribute('aria-expanded', String(openTile === t.k));
      b2.appendChild(el('span', 'ix-tile-k', t.ic + ' ' + t.name));
      b2.appendChild(el('b', 'ix-tile-v', t.v));
      b2.appendChild(el('span', 'ix-tile-s', t.sub));
      b2.addEventListener('click', () => { openTile = openTile === t.k ? null : t.k; grid(trs, a, b, hd, days); });
      box.appendChild(b2);
      if (openTile === t.k) {
        const more = el('div', 'ix-tile-more');
        const ul = el('ul', 'sum-rows');
        for (const [k, v] of t.more) { const li = el('li'); li.appendChild(el('span', null, k)); li.appendChild(el('b', null, v)); ul.appendChild(li); }
        more.appendChild(ul);
        if (t.k === 'carb') { const go = el('button', 'link small', 'All nutrients & food ideas ↓'); go.type = 'button'; go.addEventListener('click', () => { const d = $('hist-nut').closest('details'); d.open = true; d.scrollIntoView({ behavior: 'smooth' }); }); more.appendChild(go); }
        if (t.k === 'sleep') { const go = el('button', 'link small', 'Cycle & glucose ↓'); go.type = 'button'; go.addEventListener('click', () => { const d = $('ix-cycle'); d.open = true; d.scrollIntoView({ behavior: 'smooth' }); }); more.appendChild(go); }
        box.appendChild(more);
      }
    }
  }

  function logbook (trs) {
    const ul = $('hist-log');
    ul.textContent = '';
    $('hist-log-n').textContent = trs.length + ' record' + (trs.length === 1 ? '' : 's');
    if (!trs.length) { ul.appendChild(el('li', 'empty', 'Nothing logged in this period.')); return; }
    const multi = new Set(trs.map((t) => new Date(t.t).toDateString())).size > 1;
    for (const t of trs.slice().sort((x, y) => y.t - x.t).slice(0, 200)) {
      const li = el('li');
      li.appendChild(C.iconFor(t));
      const mid = el('div', 'grow');
      mid.appendChild(el('div', 'title', C.treatmentLabel(t)));
      mid.appendChild(el('div', 'muted small', (multi ? new Date(t.t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' ' : '') + C.clockTime(t.t)));
      li.appendChild(mid);
      const r = el('div', 'right');
      if (t.insulin) r.appendChild(el('div', null, Math.round(t.insulin * 10) / 10 + 'u'));
      if (t.carbs) r.appendChild(el('div', null, Math.round(t.carbs) + 'g'));
      li.appendChild(r);
      ul.appendChild(C.tappable(li, t));
    }
  }

  // ---------- render Stats ----------
  async function render () {
    paintHeader();
    if (st.tab !== 'stats') return;
    if (busy) { again = true; return; }
    busy = true; again = false; lastRun = Date.now();
    const p = period();
    const { a, b } = p;
    try {
      const { d } = await I.renderWindow(a, b, p.label.toLowerCase());
      const s = glucoseStats(d.series);
      const [pa, pb] = p.cmp ? [p.cmp.a, p.cmp.b] : [a - (b - a), a];
      let pd = null, ps = null;
      try { pd = await I.loadData(pa, pb); ps = glucoseStats(pd.series); } catch (e) { /* no comparison */ }
      const word = p.cmp ? 'vs B' : 'vs prior ' + p.days + 'd';
      if (s) {
        $('hist-tir').textContent = (Math.round(s.tir * 10) / 10) + '%';
        $('hist-tir-box').className = 'tir-big ' + (s.tir >= 70 ? 'good' : s.tir >= 50 ? 'mid' : 'low');
        delta('hist-tir-delta', s.tir, ps && ps.tir, (v) => Math.round(v * 10) / 10 + '%', false, word);
        $('hist-avg').textContent = C.fmtBG(s.mean) + ' ' + C.unitLabel();
        $('hist-cv').textContent = Math.round(s.cv * 10) / 10 + '%';
        delta('ix-avg-d', p.cmp ? s.mean : null, ps && ps.mean, (v) => C.fmtBG(v), true);
        delta('ix-cv-d', p.cmp ? s.cv : null, ps && ps.cv, (v) => Math.round(v * 10) / 10 + '%', true);
        $('hist-lows').textContent = '🔻 Lows: ' + (s.lows.count ? `${s.lows.count} · ${dur(s.lows.time)} · min ${C.fmtBG(s.min)}` : 'none 🎉');
        $('hist-highs').textContent = '🔺 Highs: ' + (s.highs.count ? `${s.highs.count} · ${dur(s.highs.time)} · max ${C.fmtBG(s.max)}` : 'none 🎉');
      } else {
        ['hist-tir', 'hist-avg', 'hist-cv'].forEach((id) => { $(id).textContent = '--'; });
        $('hist-tir-delta').textContent = 'No glucose data for this period';
        ['ix-avg-d', 'ix-cv-d'].forEach((id) => { $(id).textContent = ''; });
        $('hist-lows').textContent = ''; $('hist-highs').textContent = '';
      }
      distribution(s);
      if (p.days === 1) dayChart(d.series, d.trs, a, b, p.cmp && pd ? { series: pd.series, shift: a - pa } : null);
      logbook(d.trs.filter((t) => !/^CGMHub Settings/.test(t.eventType || '')));
      let hd = [];
      try { hd = window.CGMHubHealth ? await window.CGMHubHealth.load(a, b) : []; } catch (e) { /* no health data */ }
      grid(d.trs, a, b, hd, p.days);
      if (window.CGMHubNutrition) window.CGMHubNutrition.renderNutrition($('hist-nut'), d.trs, p.days === 1);
      nutSummary(d.trs, p.days === 1, a, b);
    } catch (e) {
      $('hist-tir-delta').textContent = '⚠️ ' + e.message;
    } finally { busy = false; if (again) { again = false; render(); } }
  }

  // 🥗 a few key averages; the full list sits under it
  function nutSummary (trs, isDay, a, b) {
    const box = $('hist-nut-sum');
    const N = window.CGMHubNutrition;
    if (!box || !N) return;
    box.textContent = '';
    const days = isDay ? 1 : Math.max(1, Math.round((Math.min(b, Date.now()) - a) / C.DAY));
    const food = trs.filter((t) => t.carbs > 0 && !/\b(low|hypo)\b|jelly|juice|glucose|gatorade/i.test(t.notes || ''));
    const carbs = food.reduce((s2, t) => s2 + t.carbs, 0);
    const { sum, meals, days: nd } = N.totalsOf(trs);
    const per = isDay ? 1 : Math.max(1, nd);
    const T = N.targets ? N.targets() : {};
    const chip = (lab, v, unit, goal) => {
      const c = el('div', 'nut-chip');
      c.appendChild(el('b', null, v == null ? '–' : Math.round(v) + (unit ? ' ' + unit : '')));
      c.appendChild(el('span', 'muted small', lab + (goal ? ' · goal ' + Math.round(goal) : '')));
      box.appendChild(c);
    };
    chip(isDay ? 'Carbs' : 'Carbs / day', food.length ? carbs / days : null, 'g', T.carbs);
    chip(isDay ? 'Fibre' : 'Fibre / day', meals && sum.fiber != null ? sum.fiber / per : null, 'g', T.fiber || 25);
    chip(isDay ? 'Protein' : 'Protein / day', meals && sum.protein != null ? sum.protein / per : null, 'g', T.protein);
    chip(isDay ? 'Meals' : 'Meals / day', food.length / days, '', null);
    if (!meals) box.appendChild(el('p', 'muted small nut-note', 'Fibre and protein show up for foods added with 🔎 search, 📷 scan or Cronometer.'));
  }

  // ---------- wiring ----------
  document.querySelectorAll('#ix-range [data-d]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.d === 'custom') { pickRange('Pick a period', rangeA(), (r) => { st.custom = r; st.days = 'custom'; st.endOff = 0; changed('range'); }); return; }
    st.days = Number(b.dataset.d); st.endOff = 0; changed('range');
  }));
  const step = (dir) => {
    if (st.days === 'custom' && st.custom) {
      const span = st.custom[1] - st.custom[0];
      const n = [st.custom[0] + dir * span, st.custom[1] + dir * span];
      if (n[1] > tomorrow()) return;
      st.custom = n;
    } else { const n = st.endOff - dir; if (n < 0) return; st.endOff = n; }
    changed('range');
  };
  $('hist-prev').addEventListener('click', () => step(-1));
  $('hist-next').addEventListener('click', () => step(1));
  $('ix-cmp-btn').addEventListener('click', () => { st.cmp = !st.cmp; cmpOpen = st.cmp; changed('cmp'); });
  $('ix-cmp-mini').addEventListener('click', () => { cmpOpen = true; paintHeader(); });
  $('ix-cmp-done').addEventListener('click', () => { cmpOpen = false; paintHeader(); });
  // scrolled down: shrink the sticky header to the date line + tabs so more of the page fits
  let mini = false;
  window.addEventListener('scroll', () => {
    if ($('view-trends').hidden) return;
    const y = window.scrollY || document.documentElement.scrollTop;
    const want = mini ? y > 10 : y > 140;
    if (want !== mini) { mini = want; $('ix-head').classList.toggle('ix-mini', mini); if (mini && cmpOpen) { cmpOpen = false; paintHeader(); } }
  }, { passive: true });
  document.querySelectorAll('[data-ixtab]').forEach((b) => b.addEventListener('click', () => { st.tab = b.dataset.ixtab; save(); paintHeader(); if (st.tab === 'stats') render(); notify('tab'); }));
  async function loadChanges () { try { if (window.CGMHubChanges) changes = await window.CGMHubChanges.list(); } catch (e) { changes = []; } }
  C.hooks.view.push((v) => { if (v === 'trends') { loadChanges().then(() => { if (st.cmp) paintHeader(); }); render(); notify('view'); } });
  // keep "today" fresh while it's on screen
  C.hooks.render.push(() => { if (!$('view-trends').hidden && Date.now() - lastRun > 2 * MIN && rangeA()[1] >= tomorrow()) render(); });
  if (st.cmpB === 'change') st.cmpB = 'prev';
  paintHeader();

  window.CGMHubHistory = {
    render, glucoseStats, period, onChange: (f) => listeners.push(f),
    setTab: (t) => { st.tab = t; save(); paintHeader(); if (t === 'stats') render(); notify('tab'); },
    setCustom: (a, b, cmpB) => { st.custom = [a, b]; st.days = 'custom'; st.endOff = 0; if (cmpB) { st.cmp = true; st.cmpB = cmpB; } cmpOpen = false; changed('range'); },
    setRange: (days, cmpB) => { st.days = days; st.endOff = 0; if (cmpB) { st.cmp = true; st.cmpB = cmpB; } changed('range'); },
    get changes () { return changes; },
  };
})();
