/* Glyco Quest: did each change work?
 * - atoms(): splits one logged setting change into single changes ("Breakfast carb ratio 1:9 → 1:10",
 *   "Long-acting 18 → 16 u"), so every time block and every setting is judged on its own.
 * - guessAim(): which character a change is meant to tame. Less insulin (a bigger carb ratio or ISF,
 *   less long-acting, a higher target) is aimed at Dip (lows); more insulin is aimed at Spike (highs).
 *   You can change it; the choice is saved on the change in Nightscout ("aims").
 * - outcome(): the matching events before vs after, only for that change: meals in that block for a
 *   carb ratio, corrections in that block for ISF, nights for long-acting, the block's time low/high
 *   for a target. Then a verdict: Worked / Partly / No change / Worse / Too few yet.
 * - The browser part: Insights → Changes (grouped by visit), a sheet per change, a visit review
 *   ("what we changed, and what happened"), and the Home "did it help?" rows. */
(function () {
  'use strict';
  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const BEFORE_DAYS = 14, AFTER_MAX = 30;

  // ---------- 1. one change → single changes ----------
  const hOf = (hm) => { const m = /^(\d{1,2}):(\d\d)/.exec(hm || ''); return m ? Number(m[1]) + Number(m[2]) / 60 : 0; };
  const valAt = (list, h) => { if (!list.length) return null; let v = Number(list[0].v); for (const x of list) if (hOf(x.t) <= h) v = Number(x.v); return v; };
  const blockName = (a, b) => { const mid = (a + b) / 2; return a === 0 && b >= 24 ? 'All day' : mid < 5 ? 'Overnight' : mid < 11 ? 'Breakfast' : mid < 16 ? 'Lunch' : mid < 21 ? 'Supper' : 'Evening'; };
  const hh = (h) => { const H = Math.floor(h), M = Math.round((h - H) * 60); return String(H % 24).padStart(2, '0') + ':' + String(M).padStart(2, '0'); };
  const num = (v) => { const n = Number(String(v == null ? '' : v).replace(/^1:/, '').replace(/[^\d.\-]/g, '')); return isFinite(n) && String(v).trim() !== '' ? n : null; };
  function parseWin (w) { const m = /^(\d\d):(\d\d)\s*[–-]\s*(\d\d):(\d\d)/.exec(w || ''); return m ? [hOf(m[1] + ':' + m[2]), hOf(m[3] + ':' + m[4]) || 24] : null; }
  const KIND_NAME = { ratio: 'carb ratio', isf: 'correction factor', target: 'target', basal: 'long-acting', basaltime: 'long-acting time', dia: 'insulin duration', other: 'setting' };
  const fmtVal = (kind, v) => (v == null ? '?' : kind === 'ratio' ? '1:' + Math.round(v * 10) / 10 : kind === 'basal' ? Math.round(v * 10) / 10 + ' u' : String(Math.round(v * 10) / 10));

  // c: { _id, t, what, from, to, win, reasons, raw: { fromVal, toVal, visitId, aims } }
  function atoms (c) {
    const raw = c.raw || {};
    const out = [];
    const push = (o) => out.push(Object.assign({ id: c._id + ':' + out.length, cid: c._id, idx: out.length, t: c.t, visitId: raw.visitId || '', reasons: c.reasons || [], change: c }, o));
    if (['ratio', 'isf', 'target'].includes(c.what) && Array.isArray(raw.toVal) && raw.toVal.length) {
      const to = raw.toVal.slice().sort((a, b) => hOf(a.t) - hOf(b.t));
      const from = Array.isArray(raw.fromVal) ? raw.fromVal.slice().sort((a, b) => hOf(a.t) - hOf(b.t)) : [];
      const cuts = Array.from(new Set([0].concat(to.map((x) => hOf(x.t)), from.map((x) => hOf(x.t))))).sort((a, b) => a - b);
      const segs = [];
      cuts.forEach((a, i) => {
        const b = i + 1 < cuts.length ? cuts[i + 1] : 24;
        const fv = valAt(from, a), tv = valAt(to, a);
        if (fv === tv) return;
        const last = segs[segs.length - 1];
        if (last && last.b === a && last.from === fv && last.to === tv) last.b = b; else segs.push({ a, b, from: fv, to: tv });
      });
      const real = segs.filter((g) => g.b - g.a >= 0.5); // a 1-minute 23:59 row is tidying, not a change
      if (!real.length) { push({ kind: c.what, tidy: true, block: null, from: null, to: null, label: KIND_NAME[c.what][0].toUpperCase() + KIND_NAME[c.what].slice(1) + ': same values, times tidied', when: 'all day' }); return out; }
      for (const s of real) push({ kind: c.what, block: s.a === 0 && s.b >= 24 ? null : [s.a, s.b], from: s.from, to: s.to, label: blockName(s.a, s.b) + ' ' + KIND_NAME[c.what] + ' ' + fmtVal(c.what, s.from) + ' → ' + fmtVal(c.what, s.to), when: s.a === 0 && s.b >= 24 ? 'all day' : hh(s.a) + '–' + hh(s.b) });
      if (out.length) return out;
    }
    if (c.what === 'basal') {
      const f = num(raw.fromVal != null ? raw.fromVal : c.from), t = num(raw.toVal != null ? raw.toVal : c.to);
      push({ kind: 'basal', block: null, from: f, to: t, label: 'Long-acting ' + (f != null ? Math.round(f * 10) / 10 + ' → ' : '') + fmtVal('basal', t), when: 'nights' });
      return out;
    }
    if (c.what === 'other' && /long-acting at/i.test(c.to || '')) { push({ kind: 'basaltime', block: null, from: null, to: null, label: c.to.replace(/^Long-acting at/i, 'Long-acting moved to'), when: 'nights' }); return out; }
    const w = parseWin(c.win);
    const f = num(c.from), t = num(c.to);
    push({ kind: c.what, block: w, from: f, to: t, label: (w ? blockName(w[0], w[1]) + ' ' : '') + KIND_NAME[c.what] + ' ' + (c.from || '?') + ' → ' + (c.to || '?'), when: w ? hh(w[0]) + '–' + hh(w[1]) : 'all day' });
    return out;
  }

  // ---------- 2. which character is it aimed at? ----------
  function guessAim (a) {
    if (a.from == null || a.to == null || a.from === a.to) return 'both';
    const up = a.to > a.from;
    if (a.kind === 'ratio' || a.kind === 'isf' || a.kind === 'target') return up ? 'dip' : 'spike'; // more g/u or mmol/u = less insulin
    if (a.kind === 'basal') return up ? 'spike' : 'dip';
    return 'both';
  }
  // the reasons you picked when logging it say it best; then the direction of the change
  function aimFromReasons (rs) {
    const t = (rs || []).join(' ').toLowerCase();
    const lo = /low|overshoot/.test(t), hi = /high|not coming down/.test(t);
    return lo && !hi ? 'dip' : hi && !lo ? 'spike' : lo && hi ? 'both' : null;
  }
  const aimOf = (a) => { const r = (a.change && a.change.raw) || {}; return (r.aims && r.aims[a.idx]) || r.aim || aimFromReasons(a.reasons) || guessAim(a); };
  const AIM = {
    dip: { who: 'Dip', img: 'dip-face', title: 'Taming Dip', icon: '🐰' },
    spike: { who: 'Spike', img: 'spike-face', title: 'Taming Spike', icon: '⚡' },
    both: { who: 'Lumi', img: 'lumi-face', title: 'Keeping steady', icon: '✨' },
  };

  // ---------- 3. what happened ----------
  // data: { series ascending [{t, mg}], trs ascending normalised treatments, low, high (mg/dL), now, isBasal(t), isTreat(t) }
  const hourOf = (t) => { const d = new Date(t); return d.getHours() + d.getMinutes() / 60; };
  const inBlock = (t, bl) => !bl || (hourOf(t) >= bl[0] && hourOf(t) < bl[1]);
  function lb (s, t) { let a = 0, b = s.length; while (a < b) { const m = (a + b) >> 1; if (s[m].t < t) a = m + 1; else b = m; } return a; }
  const slice = (s, a, b) => s.slice(lb(s, a), lb(s, b));
  function near (s, t) { const i = lb(s, t); let best = null; for (const j of [i - 1, i]) if (j >= 0 && j < s.length && Math.abs(s[j].t - t) <= 15 * MIN && (!best || Math.abs(s[j].t - t) < Math.abs(best.t - t))) best = s[j]; return best ? best.mg : null; }
  const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

  const UNIT = { ratio: 'meals', isf: 'corrections', basal: 'nights', basaltime: 'nights', target: 'days', dia: 'meals', other: 'days' };
  const METRIC = {
    meals: { dip: ['Meals followed by a low', 'rate'], spike: ['Rise after meals', 'mg'] },
    corrections: { dip: ['Corrections followed by a low', 'rate'], spike: ['Still high 3 h after a correction', 'rate'] },
    nights: { dip: ['Nights with a low', 'rate'], spike: ['Glucose when you wake up', 'mgabs'] },
    days: { dip: ['Time low', 'rate'], spike: ['Time high', 'rate'] },
  };

  function eventsFor (a, d, from, to) {
    const unit = UNIT[a.kind] || 'days';
    const s = d.series;
    const out = [];
    if (unit === 'meals') {
      for (const x of d.trs) {
        if (x.t < from || x.t >= to || !(x.carbs >= 10) || d.isTreat(x) || !inBlock(x.t, a.block)) continue;
        if (out.length && x.t - out[out.length - 1].t < 45 * MIN) continue; // one meal, not every bite
        const st = near(s, x.t); const win = slice(s, x.t, x.t + 4 * HOUR);
        if (st == null || win.length < 12) continue;
        const peak = Math.max.apply(null, win.map((p) => p.mg));
        const low = slice(s, x.t, x.t + 5 * HOUR).some((p) => p.mg < d.low);
        out.push({ t: x.t, what: x.notes || Math.round(x.carbs) + ' g', start: st, rise: peak - st, dip: low, spike: peak - st });
      }
    } else if (unit === 'corrections') {
      for (const x of d.trs) {
        if (x.t < from || x.t >= to || !(x.insulin > 0) || d.isBasal(x) || !inBlock(x.t, a.block)) continue;
        if (d.trs.some((y) => y.carbs >= 5 && Math.abs(y.t - x.t) <= 45 * MIN)) continue; // a meal dose, not a correction
        const st = near(s, x.t); const end = near(s, x.t + 3 * HOUR);
        if (st == null || end == null) continue;
        const low = slice(s, x.t, x.t + 4 * HOUR).some((p) => p.mg < d.low);
        out.push({ t: x.t, what: Math.round(x.insulin * 10) / 10 + 'u correction', start: st, end, drop: (st - end) / x.insulin, dip: low, spike: end > d.high });
      }
    } else if (unit === 'nights') {
      const d0 = new Date(from); d0.setHours(0, 0, 0, 0);
      for (let n = d0.getTime(); n < to; n += DAY) {
        const night = slice(s, n, n + 6 * HOUR); if (n < from || night.length < 36 || n + 6 * HOUR > d.now) continue;
        const wake = slice(s, n + 6 * HOUR, n + 7.5 * HOUR);
        const lowest = Math.min.apply(null, night.map((p) => p.mg));
        out.push({ t: n, what: 'Night', lowest, wake: wake.length ? mean(wake.map((p) => p.mg)) : null, dip: lowest < d.low, spike: wake.length ? mean(wake.map((p) => p.mg)) : null });
      }
    } else {
      const d0 = new Date(from); d0.setHours(0, 0, 0, 0);
      for (let n = d0.getTime(); n < to; n += DAY) {
        const pts = slice(s, Math.max(n, from), Math.min(n + DAY, to)).filter((p) => inBlock(p.t, a.block));
        if (pts.length < 12) continue;
        out.push({ t: n, what: 'Day', dip: pts.filter((p) => p.mg < d.low).length / pts.length, spike: pts.filter((p) => p.mg > d.high).length / pts.length, frac: true });
      }
    }
    return out;
  }
  function summarize (ev, unit) {
    const M = METRIC[unit === 'days' ? 'days' : unit];
    const val = (side) => {
      if (!ev.length) return null;
      const kind = M[side][1];
      const xs = ev.map((e) => e[side]).filter((v) => v != null);
      if (!xs.length) return null;
      if (kind === 'rate') return mean(xs.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v)));
      return mean(xs);
    };
    return { n: ev.length, dip: val('dip'), spike: val('spike'), events: ev };
  }
  const MIN_N = { meals: 4, corrections: 3, nights: 4, days: 3 };
  // how much better counts: rates in points, rises / waking glucose in mg/dL
  const STEP = { rate: [0.10, 0.03], mg: [18, 5], mgabs: [18, 5] };

  function judge (o, aim) {
    const M = METRIC[o.unit];
    const side = (k) => {
      const b = o.before[k], a = o.after[k];
      if (b == null || a == null) return null;
      const st = STEP[M[k][1]];
      const gain = b - a; // lower is better for every metric
      return gain >= st[0] ? 2 : gain >= st[1] ? 1 : gain <= -st[0] ? -2 : gain <= -st[1] ? -1 : 0;
    };
    if (o.after.n < MIN_N[o.unit]) return { key: 'few', text: 'Too few ' + o.unit + ' yet (' + o.after.n + '/' + MIN_N[o.unit] + ')' };
    if (o.before.n < MIN_N[o.unit]) return { key: 'few', text: 'Not enough from before to compare' };
    const dip = side('dip'), spike = side('spike');
    const main = aim === 'spike' ? spike : aim === 'dip' ? dip : Math.min(dip == null ? 0 : dip, spike == null ? 0 : spike);
    const other = aim === 'spike' ? dip : aim === 'dip' ? spike : null;
    if (main == null) return { key: 'few', text: 'Not enough data' };
    let key = main >= 2 ? 'worked' : main === 1 ? 'partly' : main === 0 ? 'same' : 'worse';
    let note = '';
    if (key === 'worked' && other != null && other <= -2) { key = 'partly'; note = aim === 'dip' ? ' but Spike got stronger' : ' but Dip got stronger'; }
    else if (other != null && other <= -2 && key !== 'worse') note = aim === 'dip' ? ', Spike got stronger' : ', Dip got stronger';
    const T = { worked: 'Worked', partly: 'Partly', same: 'No change yet', worse: 'Worse' };
    return { key, text: T[key] + note };
  }

  // until: when the next change to the same setting (and block) took over
  function outcome (a, d, until) {
    const unit = UNIT[a.kind] || 'days';
    const end = Math.min(d.now, until || Infinity, a.t + AFTER_MAX * DAY);
    const before = summarize(eventsFor(a, d, a.t - BEFORE_DAYS * DAY, a.t), unit);
    const after = summarize(eventsFor(a, d, a.t, end), unit);
    const o = { unit: unit === 'days' ? 'days' : unit, before, after, days: Math.max(0, (end - a.t) / DAY), aim: aimOf(a) };
    o.verdict = judge(o, o.aim);
    return o;
  }
  // the next change that replaced this one (same setting, overlapping block)
  function untilOf (a, all) {
    // a 'times tidied' row or the same value logged again (e.g. a later save of the whole schedule) doesn't replace it
    const later = all.filter((b) => b.t > a.t && b.kind === a.kind && !b.tidy && !(b.to != null && b.to === a.to) && (!a.block || !b.block || (b.block[0] < a.block[1] && b.block[1] > a.block[0])));
    return later.length ? Math.min.apply(null, later.map((b) => b.t)) : null;
  }
  // "57% → 44%", "+3.1 → +2.4 mmol/L"
  function metricText (o, side, fmtBG) {
    const M = METRIC[o.unit][side];
    const f = (v) => (v == null ? '–' : M[1] === 'rate' ? Math.round(v * 100) + '%' : M[1] === 'mg' ? (v >= 0 ? '+' : '') + fmtBG(v) : fmtBG(v));
    return { label: M[0], before: f(o.before[side]), after: f(o.after[side]), better: o.before[side] != null && o.after[side] != null ? o.before[side] - o.after[side] : null };
  }

  const api = { atoms, guessAim, aimOf, aimFromReasons, outcome, untilOf, judge, eventsFor, metricText, blockName, AIM, METRIC, UNIT, MIN_N };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ---------- browser ----------
  const C = window.CGMHubCore;
  if (!C) return;
  const { $, el } = C;
  const W = () => window.CGMHubWhy;
  const HS = () => window.CGMHubHomeSheets;
  const fmtDay = (t) => new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const bgTxt = (mg) => { const s = C.fmtBG(Math.abs(mg)); return (mg < 0 ? '−' : '') + s; };
  const VCLS = { worked: 'ok', partly: 'mid', same: 'flat', worse: 'bad', few: 'few' };
  const VIC = { worked: '✅', partly: '🟡', same: '➖', worse: '🔺', few: '⏳' };

  // finished results (their 'since' window has closed) are kept on the phone, so they don't need the data again
  const CK = 'gq.impact.v1';
  const thr = () => Math.round(C.toMg(C.S.low)) + '-' + Math.round(C.toMg(C.S.high));
  let store = null;
  function readStore () { if (store) return store; try { const x = JSON.parse(localStorage.getItem(CK) || 'null'); store = x && x.thr === thr() ? x : { thr: thr(), items: {} }; } catch (e) { store = { thr: thr(), items: {} }; } return store; }
  function saveStore () { try { localStorage.setItem(CK, JSON.stringify(store)); } catch (e) { /* full or private mode */ } }
  const ckey = (a) => a.id + '|' + a.from + '>' + a.to + '|' + (a._until || 0);
  const endOf = (a) => Math.min(a._until || Infinity, a.t + AFTER_MAX * DAY);
  const isDone = (a) => endOf(a) + 6 * HOUR < Date.now(); // meals need a few hours after to judge

  let loaded = null; // { at, all: atoms, data }
  async function load (force) {
    if (loaded && !force && Date.now() - loaded.at < 5 * MIN) return loaded;
    const Ch = window.CGMHubChanges, I = window.CGMHubInsights;
    if (!Ch || !I) return { all: [], data: null };
    const changes = await Ch.list(true);
    const all = [];
    changes.forEach((c) => atoms(c).forEach((a) => all.push(a)));
    all.sort((x, y) => y.t - x.t);
    const recent = all.filter((a) => Date.now() - a.t <= 90 * DAY);
    all.forEach((a) => { a._until = untilOf(a, all); });
    const st = readStore();
    const keep = {};
    recent.forEach((a) => { const k = ckey(a); if (st.items[k]) keep[k] = st.items[k]; });
    st.items = keep; saveStore();
    const need = recent.filter((a) => !a.tidy && !st.items[ckey(a)]);
    let data = null;
    if (need.length) {
      const a0 = Math.min.apply(null, need.map((a) => a.t)) - BEFORE_DAYS * DAY;
      const raw = await I.loadData(a0, Date.now());
      const trs = raw.trs.slice().sort((x, y) => x.t - y.t);
      data = { series: raw.series, trs, low: C.toMg(C.S.low), high: C.toMg(C.S.high), now: Date.now(), isBasal: C.isBasal, isTreat: W() ? W().isTreat : () => false };
    }
    const visits = window.CGMHubVisits && window.CGMHubVisits.list ? await window.CGMHubVisits.list().catch(() => []) : [];
    loaded = { at: Date.now(), all, recent, data, visits };
    return loaded;
  }
  function resultOf (L, a) {
    if (a.tidy || Date.now() - a.t > 90 * DAY) return null;
    if (a._o) return a._o;
    const st = readStore(), k = ckey(a);
    let o = st.items[k] ? Object.assign({}, st.items[k]) : null;
    if (!o) {
      if (!L.data) return null;
      o = outcome(a, L.data, a._until);
      if (isDone(a)) { st.items[k] = { unit: o.unit, before: o.before, after: o.after, days: o.days }; saveStore(); }
    }
    o.aim = aimOf(a); o.verdict = judge(o, o.aim); // the aim can change, so judge again every time
    return (a._o = o);
  }
  // the picture for a result: tamed when it worked, sneaking back when worse, waiting when too few
  function verdictImg (aim, o) {
    const k = o ? o.verdict.key : 'few';
    if (k === 'few') return 'lumi-wait';
    if (k === 'worked' || k === 'partly') return aim === 'dip' ? 'dip-cozy' : aim === 'spike' ? 'spike-calm' : 'lumi-thumbs';
    if (k === 'worse') return aim === 'dip' ? 'dip-sneak' : aim === 'spike' ? 'spike-sneak' : 'lumi-alert';
    return AIM[aim].img;
  }

  function aimBadge (aim) { const A = AIM[aim]; const b = el('span', 'imp-aim ' + aim); const im = el('img'); im.src = 'img/' + A.img + '.webp'; im.alt = ''; b.append(im, el('span', null, A.title)); return b; }
  function verdictPill (v) { return el('span', 'imp-v ' + VCLS[v.key], VIC[v.key] + ' ' + v.text); }

  function row (L, a, onOpen) {
    const o = resultOf(L, a);
    const r = el('button', 'imp-row'); r.type = 'button';
    const top = el('div', 'imp-top'); top.appendChild(aimBadge(o ? o.aim : aimOf(a)));
    if (o) top.appendChild(verdictPill(o.verdict));
    r.appendChild(top);
    r.appendChild(el('div', 'b', a.label));
    if (o) {
      const side = o.aim === 'spike' ? 'spike' : 'dip';
      const m = metricText(o, side, bgTxt);
      r.appendChild(el('div', 'muted small', !o.before.n && !o.after.n ? 'No ' + o.unit + ' in this time block yet' : m.label + ': ' + m.before + ' → ' + m.after + ' · ' + o.after.n + ' ' + o.unit + ' since'));
    } else r.appendChild(el('div', 'muted small', a.tidy ? 'Nothing to measure' : 'Older than 90 days'));
    r.addEventListener('click', () => (onOpen || openDetail)(a));
    return r;
  }

  // ---------- Insights → Changes ----------
  function groups (L) {
    const out = [];
    for (const a of L.all) {
      const key = a.visitId || new Date(a.t).toDateString();
      let g = out.find((x) => x.key === key);
      if (!g) { g = { key, t: a.t, visit: a.visitId ? (L.visits || []).find((v) => v.raw && v.raw.visitId === a.visitId) : null, items: [] }; out.push(g); }
      g.items.push(a);
    }
    return out;
  }
  async function renderTab () {
    const box = $('imp-body'); if (!box) return;
    box.textContent = '';
    box.appendChild(el('p', 'muted small', 'Loading your changes…'));
    let L;
    try { L = await load(); } catch (e) { box.textContent = ''; box.appendChild(el('p', 'muted small', 'Couldn’t load your changes (offline?).')); return; }
    box.textContent = '';
    const intro = el('div', 'card imp-intro');
    const li = el('img'); li.src = 'img/lumi-doctor.webp'; li.alt = ''; intro.appendChild(li);
    const it = el('div');
    it.appendChild(el('h2', null, 'Your changes'));
    it.appendChild(el('p', 'muted small', 'Each change on its own, with the meals, corrections or nights it affects, 14 days before vs since. Tap one for the details.'));
    intro.appendChild(it);
    box.appendChild(intro);
    if (!L.all.length) { box.appendChild(el('p', 'muted small', 'No setting changes yet. They’re logged when you change a setting, log one, or log a care visit.')); return; }
    for (const g of groups(L).slice(0, 20)) {
      const card = el('div', 'card imp-group');
      const head = el('div', 'card-head');
      head.appendChild(el('h2', null, (g.visit ? '🩺 Visit · ' : '⚙️ ') + fmtDay(g.t)));
      if (g.items.length > 1 || g.visit) { const rv = el('button', 'link small', '📋 Review'); rv.type = 'button'; rv.addEventListener('click', () => openReview(g, L)); head.appendChild(rv); }
      card.appendChild(head);
      const nReal = g.items.filter((x) => !x.tidy).length;
      if (nReal > 1) card.appendChild(el('p', 'muted small', nReal + ' changes on the same day, so their effects overlap.'));
      g.items.forEach((a) => card.appendChild(row(L, a)));
      box.appendChild(card);
    }
  }

  // ---------- one change ----------
  async function openDetail (a) {
    const L = await load();
    a = L.all.find((x) => x.id === a.id) || a;
    const o = resultOf(L, a);
    const aim = o ? o.aim : aimOf(a);
    const A = AIM[aim];
    HS().sheet(A.icon + ' ' + A.title, (c) => {
      const head = el('div', 'wn-head ' + (aim === 'both' ? 'lumi' : aim));
      const im = el('img'); im.src = 'img/' + (a.tidy ? A.img : verdictImg(aim, o)) + '.webp'; im.alt = A.who; head.appendChild(im);
      const say = el('div', 'wn-say');
      say.appendChild(el('b', null, a.label));
      say.appendChild(el('div', 'muted small', 'Changed ' + fmtDay(a.t) + (a.visitId ? ' at a care visit' : '') + (a.reasons.length ? ' · because: ' + a.reasons.join(', ') : '')));
      head.appendChild(say); c.appendChild(head);
      // which character is it for?
      const aimRow = el('div', 'chips imp-aims');
      aimRow.appendChild(el('span', 'muted small', 'Aimed at:'));
      for (const k of ['dip', 'spike', 'both']) {
        const ch = el('button', 'chip' + (aim === k ? ' on' : ''), AIM[k].icon + ' ' + (k === 'both' ? 'Both' : AIM[k].who)); ch.type = 'button'; ch.setAttribute('aria-pressed', String(aim === k));
        ch.addEventListener('click', () => setAim(a, k));
        aimRow.appendChild(ch);
      }
      if (!(a.change.raw && ((a.change.raw.aims && a.change.raw.aims[a.idx]) || a.change.raw.aim))) aimRow.appendChild(el('span', 'muted small', '(my guess)'));
      c.appendChild(aimRow);
      if (!o) { c.appendChild(el('p', 'muted small', a.tidy ? 'Only the times in the schedule moved, every value stayed the same, so there’s nothing to measure.' : 'This change is older than 90 days.')); return; }
      c.appendChild(el('div', 'imp-verdict')).appendChild(verdictPill(o.verdict));
      const grid = el('div', 'imp-metrics');
      for (const side of aim === 'spike' ? ['spike', 'dip'] : ['dip', 'spike']) {
        const m = metricText(o, side, bgTxt);
        const box = el('div', 'imp-m ' + side + (side === (aim === 'spike' ? 'spike' : 'dip') ? ' main' : ''));
        box.appendChild(el('div', 'muted small', (side === 'dip' ? '🐰 ' : '⚡ ') + m.label));
        const v = el('div', 'imp-mv'); v.appendChild(el('s', 'muted', m.before)); v.appendChild(document.createTextNode(' → ')); v.appendChild(el('b', null, m.after)); box.appendChild(v);
        if (m.better != null) box.appendChild(el('div', 'small ' + (m.better > 0 ? 'imp-up' : m.better < 0 ? 'imp-down' : 'muted'), m.better > 0 ? '▼ better' : m.better < 0 ? '▲ worse' : 'same'));
        grid.appendChild(box);
      }
      c.appendChild(grid);
      c.appendChild(el('p', 'muted small', o.before.n + ' ' + o.unit + ' in the 14 days before · ' + o.after.n + ' in the ' + Math.round(o.days * 10) / 10 + ' days since' + (a.when && a.when !== 'nights' && a.when !== 'all day' ? ' · ' + a.when + ' only' : '') + '.'));
      if (a._until && a._until < Date.now()) c.appendChild(el('p', 'muted small', '⏹️ Measured until ' + fmtDay(a._until) + ', when this was changed again.'));
      const same = L.all.filter((x) => x !== a && !x.tidy && Math.abs(x.t - a.t) < DAY);
      if (same.length) c.appendChild(el('p', 'muted small', '⚠️ ' + same.length + ' other change' + (same.length === 1 ? '' : 's') + ' started the same day, so their effects overlap.'));
      c.appendChild(eventList('Since the change', o.after.events, o.unit));
      c.appendChild(eventList('Before', o.before.events, o.unit));
      const acts = el('div', 'hs-actions');
      const ask = el('button', 'btn primary', '💬 Ask Lumi about this change'); ask.type = 'button';
      ask.addEventListener('click', () => {
        HS().close();
        const mm = ['dip', 'spike'].map((s) => { const m = metricText(o, s, bgTxt); return m.label + ' ' + m.before + ' → ' + m.after; }).join('; ');
        const text = 'Look at this one setting change: ' + a.label + ' (' + fmtDay(a.t) + ', ' + (a.when || '') + '). It is aimed at ' + A.who + '. Before vs since: ' + mm + ' (' + o.before.n + ' vs ' + o.after.n + ' ' + o.unit + '). The app says: ' + o.verdict.text + '. ' + (same.length ? same.length + ' other changes started the same day. ' : '') + 'Let ' + (aim === 'both' ? 'Lumi' : A.who) + ' react in one line first if it fits, then as Lumi explain what this means, what else could explain it, and what to watch or ask my care team. No insulin doses or setting numbers.';
        if (window.CGMHubCoach) { window.CGMHubCoach.open(); window.CGMHubCoach.send(text, 'How is “' + a.label + '” going?'); }
      });
      acts.appendChild(ask);
      c.appendChild(acts);
    }, 'imp-sheet');
  }
  function eventList (title, ev, unit) {
    const d = el('details', 'imp-ev');
    d.appendChild(el('summary', null, title + ' (' + ev.length + ')'));
    const ul = el('ul');
    for (const e of ev.slice().reverse().slice(0, 12)) {
      const when = unit === 'nights' || unit === 'days' ? fmtDay(e.t) : fmtDay(e.t) + ' ' + C.clockTime(e.t);
      let txt;
      if (unit === 'meals') txt = e.what + ' · ' + C.fmtBG(e.start) + ', ' + (e.rise >= 0 ? '+' : '−') + C.fmtBG(Math.abs(e.rise)) + ' peak';
      else if (unit === 'corrections') txt = e.what + ' · ' + C.fmtBG(e.start) + ' → ' + C.fmtBG(e.end) + ' at 3 h';
      else if (unit === 'nights') txt = 'lowest ' + C.fmtBG(e.lowest) + (e.wake != null ? ' · waking ' + C.fmtBG(e.wake) : '');
      else txt = Math.round(e.dip * 100) + '% low · ' + Math.round(e.spike * 100) + '% high';
      const li = el('li', null, when + ' · ' + txt);
      if (unit !== 'days' && e.dip) li.appendChild(el('span', 'imp-tag dip', ' 🐰 low'));
      if (unit === 'corrections' && e.spike) li.appendChild(el('span', 'imp-tag spike', ' ⚡ still high'));
      ul.appendChild(li);
    }
    if (!ev.length) ul.appendChild(el('li', 'muted', 'None'));
    d.appendChild(ul);
    return d;
  }
  async function setAim (a, k) {
    const raw = Object.assign({}, a.change.raw);
    raw.aims = Object.assign({}, raw.aims || {}, { [a.idx]: k });
    try { await C.apiPutTreatment(raw); } catch (e) { if (HS()) HS().toast('Couldn’t save (offline?)'); return; }
    a.change.raw = raw; a._o = null;
    loaded && loaded.all.filter((x) => x.cid === a.cid).forEach((x) => { x.change.raw = raw; x._o = null; });
    if (window.CGMHubChanges && window.CGMHubChanges.refresh) window.CGMHubChanges.refresh();
    openDetail(a); renderTabIfOpen(); renderHomeRows();
  }

  // ---------- visit review: concern → change → what happened ----------
  function openReview (g, L) {
    HS().sheet('📋 What we changed, and what happened', (c) => {
      const v = g.visit;
      const hd = el('div', 'imp-intro'); const hi = el('img'); hi.src = 'img/lumi-doctor.webp'; hi.alt = ''; hd.appendChild(hi);
      hd.appendChild(el('p', 'small', 'Here’s what we changed, what each change was for, and what happened since.')); c.appendChild(hd);
      c.appendChild(el('p', 'muted small', (v ? 'Care visit ' : 'Changes on ') + fmtDay(g.t) + ' · ' + Math.max(0, Math.round((Date.now() - g.t) / DAY)) + ' days ago' + (v && v.who.length ? ' · ' + v.who.join(', ') : '')));
      for (const a of g.items) {
        const o = resultOf(L, a);
        const aim = o ? o.aim : aimOf(a);
        const r = el('button', 'imp-rv'); r.type = 'button';
        const concern = el('div', 'imp-rv-c ' + aim);
        concern.appendChild(el('b', null, AIM[aim].icon + ' ' + AIM[aim].title));
        concern.appendChild(el('div', 'small', a.reasons.filter((x) => !/^(Care team visit|Fewer )/.test(x)).join(', ') || (aim === 'dip' ? 'Lows' : aim === 'spike' ? 'Highs' : '')));
        const chg = el('div', 'imp-rv-x'); chg.appendChild(el('b', null, a.label)); chg.appendChild(el('div', 'small', a.when || ''));
        const res = el('div', 'imp-rv-r');
        if (o) {
          const m = metricText(o, aim === 'spike' ? 'spike' : 'dip', bgTxt);
          if (!o.before.n && !o.after.n) { res.appendChild(el('div', 'small muted', 'No ' + o.unit + ' in this time block yet')); r.append(concern, el('span', 'imp-rv-arrow', '→'), chg, el('span', 'imp-rv-arrow', '→'), res); r.addEventListener('click', () => openDetail(a)); c.appendChild(r); continue; }
          res.appendChild(el('div', 'small muted', m.label));
          const val = el('div'); val.appendChild(el('s', 'muted', m.before)); val.appendChild(document.createTextNode(' → ')); val.appendChild(el('b', null, m.after)); res.appendChild(val);
          res.appendChild(verdictPill(o.verdict));
          res.appendChild(el('div', 'muted small', o.after.n + ' ' + o.unit + ' now'));
        } else res.appendChild(el('div', 'muted small', 'Older than 90 days'));
        r.append(concern, el('span', 'imp-rv-arrow', '→'), chg, el('span', 'imp-rv-arrow', '→'), res);
        r.addEventListener('click', () => openDetail(a));
        c.appendChild(r);
      }
      if (g.items.length > 1) c.appendChild(el('p', 'muted small', 'Note: these changed together, so their effects overlap.'));
      if (v && v.watch && v.watch.length) c.appendChild(el('p', 'small', '👀 To watch: ' + v.watch.map((w) => w.text).filter(Boolean).join(' · ')));
    }, 'imp-sheet');
  }

  // ---------- Home "did it help?" cards: the single changes inside ----------
  async function homeRows (cid, box) {
    box.textContent = '';
    if (C.historyReady) await C.historyReady(); // the current reading and chart come first
    let L; try { L = await load(); } catch (e) { return; }
    L.all.filter((a) => a.cid === cid).forEach((a) => box.appendChild(row(L, a)));
  }
  function renderHomeRows () { document.querySelectorAll('[data-imp-cid]').forEach((b) => homeRows(b.dataset.impCid, b)); }
  function renderTabIfOpen () { const p = document.querySelector('[data-ixpane="changes"]'); if (p && !p.hidden) renderTab(); }
  function openTab () { C.go('trends'); const H = window.CGMHubHistory; if (H) H.setTab('changes'); renderTab(); }

  if (window.CGMHubHistory && window.CGMHubHistory.onChange) window.CGMHubHistory.onChange(() => renderTabIfOpen());
  C.hooks.view.push((v) => { if (v === 'trends') renderTabIfOpen(); });
  window.CGMHubImpact = Object.assign({ load, renderTab, openDetail, openReview, homeRows, openTab, refresh: () => { loaded = null; renderTabIfOpen(); renderHomeRows(); } }, api);
})();
