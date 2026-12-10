/* CGM Hub: 🔎 Explore ("ask my data a question"). One query { what, when, after, ctx[] } drives the search bar,
 * the "Show … in … after … ＋ Context" sentence and the result view: a ranked top 5 (spikes, lows), an A/B
 * comparison (pre-bolus, exercise), or a summary strip + swipeable table (breakfasts, ISF check, low treats).
 * Follows the period in the Insights header (and Period B with ⇄ Compare). Each event only counts until the
 * next food or dose. events() / summarize() / filter() are also used by the lab, the report and the game. */
(function () {
  'use strict';
  const C = window.CGMHubCore;
  if (!C) return;
  const { $, el, sv, MIN, HOUR, DAY } = C;
  const TREAT = /\b(low|hypo)\b|jelly ?beans?|juice|glucose|dex(tro)?|skittles|gummies|smarties|rockets|candy|sugar tabs?|gatorade|g ?perform/i;
  const median = (a) => { a = a.filter((x) => x != null && isFinite(x)); if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const amt = (mg) => (C.mmol() ? (mg / C.MGDL_PER_MMOL).toFixed(1) : String(Math.round(mg)));
  const signed = (mg) => (mg == null ? '–' : (mg >= 0 ? '+' : '−') + amt(Math.abs(mg)));
  const HOURS = [1, 2, 3, 4];
  const ONSET = 45 * MIN;
  // hour-over-hour change: 1 h = BG@1h − start, 2 h = BG@2h − BG@1h, …
  const step = (e, h) => { const a = h === 1 ? e.pre : e.at[h - 1]; return e.at[h] != null && a != null ? e.at[h] - a : null; };
  const totalD = (e) => (e.endBg != null && e.pre != null ? e.endBg - e.pre : null);
  // realized ISF: the whole drop from start to end ÷ units (needs 2+ clean hours)
  // realized ISF. A correction cut short by a low / low treatment still counts: its drop to the lowest point
  // (before the sugar) ÷ units is a floor — without the rescue it would have dropped further.
  const lowCut = (e) => e.kind === 'corr' && e.end < e.t + 4 * HOUR - 5 * MIN && (e.cutTreat || e.lowIn || e.nadir <= 4.2 * C.MGDL_PER_MMOL);
  function dropInfo (e) {
    if (!(e.units > 0) || e.pre == null) return null;
    if (lowCut(e) && e.nadir != null) return { v: (e.pre - Math.min(e.nadir, e.endBg != null ? e.endBg : Infinity)) / e.units, floor: true };
    if (e.endBg != null && e.end - e.t >= 2 * HOUR) return { v: (e.pre - e.endBg) / e.units, floor: false };
    return null;
  }
  const dropPerUnit = (e) => { const d = dropInfo(e); return d ? d.v : null; };

  // every filter group is multi-select; an empty group means "any"
  const TOD = [['night', '🌙 Overnight 0–6'], ['morning', '🌅 Morning 6–11'], ['afternoon', '☀️ Afternoon 11–17'], ['evening', '🌆 Evening 17–22'], ['late', '🌃 Late 22–24']];
  const F0 = () => ({ kind: [], slot: [], tod: [], start: [], after: [] });
  const st = { f: F0() };
  // what kind of question the current filters ask (for the plain-language read and the columns)
  function mode () {
    const k = st.f.kind;
    const type = k.length === 1 && k[0] === 'corr' ? 'corr' : k.length && k.every((x) => x === 'meal' || x === 'mealcorr') ? 'meal' : k.length === 1 && k[0] === 'treat' ? 'treat' : 'mixed';
    const start = st.f.start.length === 1 ? st.f.start[0] : k.length === 1 && k[0] === 'mealcorr' ? 'high' : 'any';
    return { type, start };
  }

  // ---------- helpers on the 5-minute series ----------
  function lb (s, t) { let a = 0, b = s.length; while (a < b) { const m = (a + b) >> 1; if (s[m].t < t) a = m + 1; else b = m; } return a; }
  function near (s, t, tol) { tol = tol || 12 * MIN; const i = lb(s, t); let best = null, bd = Infinity; for (const j of [i - 1, i]) { if (j < 0 || j >= s.length) continue; const d = Math.abs(s[j].t - t); if (d < bd) { bd = d; best = s[j]; } } return best && bd <= tol ? best.mg : null; }
  function pts (s, a, b) { const out = []; for (let i = lb(s, a); i < s.length && s[i].t <= b; i++) out.push(s[i]); return out; }
  const slotOf = (t) => { const g = String((t.raw && t.raw.mealGroup) || '').toLowerCase(); if (/^(breakfast|lunch|dinner|snack)$/.test(g)) return g; const h = new Date(t.t).getHours() + new Date(t.t).getMinutes() / 60; return h >= 4 && h < 11 ? 'breakfast' : h >= 11 && h < 16 ? 'lunch' : h >= 16 && h < 22 ? 'dinner' : 'snack'; };
  // the setting that was in effect at time t: today's schedule, walked back through 📜 Settings history
  let CHANGES = [];
  function settingAt (kind, t) {
    const S = C.S;
    const cur = S.sched && Array.isArray(S.sched[kind]) && S.sched[kind].length ? S.sched[kind] : S[kind] != null ? [{ t: '00:00', v: S[kind] }] : [];
    const d = new Date(t); const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const at = (list) => { let v = list.length ? Number(list[0].v) : null; for (const x of list) if (x.t <= hm) v = Number(x.v); return v; };
    let v = at(cur);
    for (const c of CHANGES) { // newest first
      if (c.t <= t) break;
      if (c.what !== kind) continue;
      if (Array.isArray(c.raw && c.raw.fromVal) && c.raw.fromVal.length) v = at(c.raw.fromVal);
      else { const m = String(c.from || '').match(/^\s*(?:1:)?\s*([\d.]+)/); if (m && !/·/.test(c.from)) v = Number(m[1]); }
    }
    return v == null || !isFinite(v) ? null : v;
  }
  const isfAt = (t) => { const v = settingAt('isf', t); return v == null ? null : C.toMg(v); }; // per unit, in mg/dL

  // ---------- find the events ----------
  function events (series, trs) {
    const L = C.toMg(C.S.low), H = C.toMg(C.S.high);
    const all = trs.filter((x) => x.carbs >= 5 || (x.insulin > 0 && !C.isBasal(x))).sort((a, b) => a.t - b.t);
    const out = [];
    let last = -Infinity;
    for (const t of all) {
      if (t.t - last < 30 * MIN && !(t.insulin > 0 && !(t.carbs > 0))) continue; // part of the previous meal
      const ownBolus = all.find((b) => b !== t && b.insulin > 0 && !(b.carbs > 0) && Math.abs(b.t - t.t) <= 30 * MIN);
      const ownFood = all.find((b) => b !== t && b.carbs >= 5 && Math.abs(b.t - t.t) <= 45 * MIN);
      let type;
      const pre = near(series, t.t);
      const units = (t.insulin || 0) + (t.carbs > 0 && ownBolus ? ownBolus.insulin : 0) || Number(t.raw && t.raw.bolusUnits) || 0;
      if (t.carbs > 0) {
        const lowNow = pts(series, t.t - 30 * MIN, t.t + 5 * MIN).some((p) => p.mg < L);
        type = (t.raw && t.raw.lowTreat) || (!units && (TREAT.test(t.notes || '') || lowNow || (pre != null && pre < L + 10))) ? 'treat' : 'meal';
      } else {
        if (ownFood) continue; // the bolus for a meal (counted with the meal)
        type = 'corr';
      }
      last = t.t;
      if (pre == null) continue;
      // clean until the next unrelated food or dose
      const next = all.find((x) => x !== t && x !== ownBolus && x.t > t.t + 20 * MIN);
      const end = Math.min(t.t + 4 * HOUR, next ? next.t : Infinity);
      const at = {};
      for (const h of HOURS) at[h] = t.t + h * HOUR <= end + 5 * MIN ? near(series, t.t + h * HOUR) : null;
      const w = pts(series, t.t, end);
      if (w.length < 6) continue;
      // a low treat that cuts the window means the meal went (or was about to go) low:
      // look a little past the treat so the low that triggered it still counts
      const cutTreat = !!(next && next.t < t.t + 4 * HOUR && ((next.raw && next.raw.lowTreat) || (next.carbs > 0 && !(next.insulin > 0) && TREAT.test(next.notes || ''))));
      const wLow = cutTreat ? pts(series, t.t, end + 15 * MIN) : w;
      const lowIn = cutTreat || wLow.some((p) => p.mg < L);
      const peak = Math.max(...w.map((p) => p.mg)), nadir = Math.min(...wLow.map((p) => p.mg));
      // corrections: rapid insulin needs ~45 min to start working, so a small rise before then isn't a spike
      const wPost = w.filter((p) => p.t >= t.t + ONSET);
      const peakPost = wPost.length ? Math.max(...wPost.map((p) => p.mg)) : null;
      // how far it climbed back up from its lowest point once insulin was working
      let postRise = 0; { let lo = Infinity; for (const p of wPost) { lo = Math.min(lo, p.mg); postRise = Math.max(postRise, p.mg - lo); } }
      const lastP = w[w.length - 1];
      const startState = pre < L ? 'low' : pre > H ? 'high' : 'in';
      const kind = type === 'corr' ? 'corr' : type === 'treat' ? 'treat' : !units ? 'food' : startState === 'high' ? 'mealcorr' : 'meal';
      const hr = new Date(t.t).getHours();
      const tod = hr < 6 ? 'night' : hr < 11 ? 'morning' : hr < 17 ? 'afternoon' : hr < 22 ? 'evening' : 'late';
      out.push({ kind, tod, highIn: kind === 'corr' ? peakPost != null && peakPost > H && peakPost > pre : peak > H, peakPost, postRise, endBg: lastP.mg, endH: (lastP.t - t.t) / HOUR, t: t.t, type, slot: slotOf(t), name: t.notes || (type === 'corr' ? 'Correction' : 'Food'), carbs: t.carbs || 0, units, pre, at, end, lowIn, peak, nadir,
        startState, isf: isfAt(t.t), isfSet: settingAt('isf', t.t), icrSet: settingAt('ratio', t.t), cutBy: next && next.t < t.t + 4 * HOUR ? (next.notes || (next.carbs ? Math.round(next.carbs) + ' g' : next.insulin + ' u')) : '',
        cutTreat,
        stacked: all.some((x) => x !== t && x !== ownBolus && x.insulin > 0 && !C.isBasal(x) && x.t < t.t - 15 * MIN && t.t - x.t < 4 * HOUR) });
    }
    return out;
  }
  function filter (list, f) {
    const any = (arr, test) => !arr.length || arr.some(test);
    return list.filter((e) => any(f.kind, (k) => e.kind === k) && any(f.slot, (x) => e.slot === x) && any(f.tod, (x) => e.tod === x) &&
      any(f.start, (x) => e.startState === x) && any(f.after, (x) => (x === 'low' ? e.lowIn : x === 'high' ? e.highIn : !e.lowIn && !e.highIn)));
  }
  function summarize (list) {
    const out = { n: list.length, d: {}, nAt: {} };
    for (const h of HOURS) { const ds = list.map((e) => (e.at[h] != null ? e.at[h] - e.pre : null)).filter((x) => x != null); out.d[h] = median(ds); out.nAt[h] = ds.length; }
    out.low = list.length ? list.filter((e) => e.lowIn).length / list.length : 0;
    out.units = median(list.map((e) => e.units));
    out.carbs = median(list.map((e) => e.carbs));
    out.pre = median(list.map((e) => e.pre));
    out.rise = median(list.map((e) => e.peak - e.pre));
    // corrections: how far one unit really dropped you (by 3 h, or the lowest point if it was cut short)
    const per = list.map(dropPerUnit).filter((x) => x != null);
    out.perUnit = median(per); out.nPer = per.length; out.nFloor = list.filter((e) => { const d = dropInfo(e); return d && d.floor; }).length;
    out.isf = median(list.map((e) => e.isf));
    return out;
  }

  // ---------- honest verdicts (verdicts.js): lows count, clean events only, per time-of-day block ----------
  function smartVerdict (list, type, label, foot) {
    const V = window.CGMHubVerdicts;
    const box = el('div', 'ex-smart');
    const ask = C.S.selfAdjust ? '' : ' Talk it over with your care team before changing it.';
    const ev = list.map((e) => Object.assign({}, e, { units: e.units || 0, isfSet: e.isf, icrSet: e.icrSet, endBg: e.endBg }));
    const run = (l) => (type === 'corr' ? V.isfVerdict(l) : V.icrVerdict(l));
    const blocks = V.byBlock(ev, run);
    const show = blocks.length > 1 ? blocks : [Object.assign({ label: '' }, run(ev))];
    const excluded = [];
    for (const b of show) {
      const v = b.verdict;
      const head = [label, b.label].filter(Boolean).join(' · ');
      const icon = v.cls === 'ok' ? '✅ ' : v.cls === 'warn' ? '⚠️ ' : v.cls === 'tip' ? '⏱️ ' : 'ℹ️ ';
      box.appendChild(el('p', 'ex-verdict ' + (v.cls === 'none' ? '' : v.cls === 'tip' ? 'warn' : v.cls), icon + (head ? head + ': ' : '') + v.text + (v.cls === 'warn' && !/Not enough|Early hint/.test(v.text) ? ask : '')));
      if (type === 'meal' && b.wider && b.wider.lows) {
        const why = { extra: 0, stacked: 0, corr: 0, range: 0, clean: 0 };
        for (const r of b.rows.filter((r) => r.o.lowInterrupted)) {
          if (!r.why.length) why.clean++;
          if (r.why.some((w) => /extra insulin/.test(w))) why.extra++;
          if (r.why.some((w) => /still working/.test(w))) why.stacked++;
          if (r.why.some((w) => /correction in it/.test(w))) why.corr++;
        }
        const parts = [why.extra && why.extra + ' had extra insulin on top of carbs ÷ ratio', why.corr && why.corr + ' included a correction', why.stacked && why.stacked + ' had an earlier dose still working', why.clean && why.clean + ' clean (points at the ratio itself)'].filter(Boolean);
        if (b.wider.share >= 0.25 && why.clean < b.wider.lows) box.appendChild(el('p', 'ex-verdict warn', '⬇️ ' + (head ? head + ': ' : '') + b.wider.lows + ' of ' + b.wider.n + ' meals went low or near-low (≤ ' + C.fmtBG(V.T.nearLow) + ') or needed sugar. ' + parts.join(', ') + '.' + (why.extra + why.corr + why.stacked > why.clean ? ' Look at corrections and extra insulin first.' : '')));
      }
      for (const r of b.rows) if (!r.clean) excluded.push(r);
    }
    if (excluded.length) {
      const det = el('details', 'more-det'); det.appendChild(el('summary', null, 'Why ' + excluded.length + ' event' + (excluded.length === 1 ? ' wasn’t' : 's weren’t') + ' used for the verdict'));
      const ul = el('ul', 'ex-why');
      for (const r of excluded.sort((a, b) => b.e.t - a.e.t)) ul.appendChild(el('li', null, new Date(r.e.t).toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + C.clockTime(r.e.t) + ': ' + r.why.join('; ') + (r.o.lowInterrupted ? ' · ⬇️ went to ' + C.fmtBG(r.o.nadir) : '')));
      det.appendChild(ul); box.appendChild(det);
    }
    if (foot !== false) box.appendChild(el('p', 'muted small', 'Lows count: a meal or correction that dips to ' + C.fmtBG(V.T.nearLow) + ' or needs sugar is never dropped. “Fits” needs 3+ clean events (no extra insulin, nothing still working' + (type === 'meal' ? ', starting ' + C.fmtBG(V.T.icrLo) + '–' + C.fmtBG(V.T.icrHi) : '') + ').'));
    return box;
  }

  // ---------- drawing ----------
  function overlay (list) {
    const W = 320, Hh = 150, padL = 26, padR = 8, padT = 8, padB = 18;
    const T = 4 * HOUR;
    const curves = list.map((e) => ({ e, p: e.raw.filter((p) => p.t >= e.t && p.t <= e.end).map((p) => ({ x: p.t - e.t, y: p.mg - e.pre })) }));
    const ys = curves.flatMap((c) => c.p.map((p) => p.y));
    const lo = Math.min(-90, ...ys), hi = Math.max(90, ...ys);
    const x = (v) => padL + (v / T) * (W - padL - padR), y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (Hh - padT - padB);
    const svg = sv('svg', { viewBox: `0 0 ${W} ${Hh}`, class: 'mini-chart ex-chart', role: 'img', 'aria-label': 'All matching events, lined up at the start' });
    svg.appendChild(sv('line', { x1: padL, x2: W - padR, y1: y(0), y2: y(0), class: 'mc-line' }));
    svg.appendChild(sv('text', { x: padL - 3, y: y(0) + 3, class: 'mc-y' }, '0'));
    for (const v of [-54, 54]) svg.appendChild(sv('text', { x: padL - 3, y: y(v) + 3, class: 'mc-y' }, (v > 0 ? '+' : '−') + amt(Math.abs(v))));
    for (const h of HOURS) { svg.appendChild(sv('line', { x1: x(h * HOUR), x2: x(h * HOUR), y1: padT, y2: Hh - padB, class: 'mc-grid' })); svg.appendChild(sv('text', { x: x(h * HOUR), y: Hh - 5, class: 'mc-x' }, h + ' h')); }
    for (const c of curves) {
      let d = ''; let prev = null;
      for (const p of c.p) { d += (prev && p.x - prev.x <= 15 * MIN ? 'L' : 'M') + x(p.x).toFixed(1) + ' ' + y(p.y).toFixed(1); prev = p; }
      if (d) svg.appendChild(sv('path', { d, class: 'ex-path' + (c.e.lowIn ? ' low' : '') }));
    }
    // the typical (median) curve every 15 min
    const med = [];
    for (let m = 0; m <= 240; m += 15) { const v = median(curves.map((c) => { const q = c.p.find((p) => Math.abs(p.x - m * MIN) <= 8 * MIN); return q ? q.y : null; })); if (v != null) med.push([m * MIN, v]); }
    if (med.length > 1) svg.appendChild(sv('path', { d: med.map(([a, b], i) => (i ? 'L' : 'M') + x(a).toFixed(1) + ' ' + y(b).toFixed(1)).join(''), class: 'ex-med' }));
    return svg;
  }

  // ---------- 🔎 Ask your data: one query object drives the search bar, the sentence pills and the result ----------
  // q = { what, when, after, ctx[] } · the view is picked from what you asked (ranked / A-B / table / basal)
  const WHAT = [['spikes', '📈 Spikes'], ['lows', '📉 Lows'], ['meals', '🍽️ All meals'], ['breakfast', '🍳 Breakfasts'], ['lunch', '🥪 Lunches'], ['dinner', '🍝 Dinners'], ['snack', '🍪 Snacks'],
    ['corr', '💧 Corrections (ISF)'], ['icr', '🍞 Carb ratio check'], ['treats', '🍬 Low treats'], ['prebolus', '⏰ Pre-bolus effect'], ['exercise', '🏃 Exercise effect'], ['basal', '🌙 Overnight basal']];
  const WHEN = [['any', '☀️ Any time'], ['night', '🌙 Overnight 0–6'], ['morning', '🌅 Morning 6–11'], ['afternoon', '☀️ Afternoon 11–17'], ['evening', '🌆 Evening 17–22'], ['late', '🌃 Late 22–24']];
  const TRIG = [['any', '✨ Anything'], ['meal', '🍽️ Any meal'], ['breakfast', '🍳 Breakfast'], ['lunch', '🥪 Lunch'], ['dinner', '🍝 Dinner'], ['snack', '🍪 Snack'], ['corr', '💧 A correction'], ['treat', '🍬 A low treat'], ['exercise', '🏃 Exercise']];
  const CTX = [
    ['🍽️ Food & Macros', [['fast', '⚡ Fast-curve meal'], ['slow', '🐢 Slow-burn meal'], ['miscount', '🔢 Miscounted carbs'], ['ateless', '🍽️ Didn’t finish'], ['veggies', '🥦 Veggies/protein first']]],
    ['💉 Insulin & Dosing', [['pre15', '⏰ Pre-bolused 15m+'], ['late', '⚡ Late/at-meal bolus'], ['stacked', '📚 Stacked <3h'], ['setchange', '⚙️ After settings change']]],
    ['🏃 Movement & Sleep', [['walk', '🚶 Walk'], ['strength', '🏋️ Strength'], ['postwo', '⏳ Post-workout 0–24h'], ['sleep', '😴 Short sleep <6.5h']]],
    ['🌙 Cycle & Body', [['luteal', '🌙 Luteal phase'], ['follicular', '🌸 Follicular phase'], ['sick', '🤒 Sick/inflamed'], ['dehyd', '💧 Dehydrated']]],
    ['🧠 Meds & ADHD', [['stim', '💊 Vyvanse active'], ['lowspoon', '🔋 Low-spoon day'], ['stress', '😰 High stress'], ['unsure', '🤷 Not sure / ICR drift']]],
  ];
  const CTXL = Object.fromEntries(CTX.flatMap(([, l]) => l));
  const READY = ['Which meals spike me most?', 'When do I go low?', 'How does exercise affect me?', 'Does pre-bolusing help me?', 'Is my overnight ISF working?', 'Which low treats work best?', 'Show all my breakfasts'];
  const READY_IC = ['🍽️', '📉', '🏃', '⏰', '💧', '🍬', '🍳'];
  const DEF_PINS = [{ label: 'Lows after lunch', q: { what: 'lows', when: 'any', after: 'lunch', ctx: [] } }, { label: 'Overnight dips', q: { what: 'lows', when: 'night', after: 'any', ctx: [] } }, { label: 'Exercise', q: { what: 'exercise', when: 'any', after: 'any', ctx: [] } }];
  const Q0 = () => ({ what: 'spikes', when: 'any', after: 'meal', ctx: [] });
  let q = Q0(), text = '';
  const nameOf = (list, k) => ((list.find((x) => x[0] === k) || ['', k])[1]);
  const plain = (s) => s.replace(/^[^A-Za-z0-9]+/, '');

  // plain English → q (fast and local: keywords, no network)
  function parse (s) {
    const t = ' ' + String(s || '').toLowerCase() + ' ';
    const n = Q0(); n.after = 'any';
    const slot = /breakfast/.test(t) ? 'breakfast' : /lunch/.test(t) ? 'lunch' : /dinner|supper|tea\b/.test(t) ? 'dinner' : /snack/.test(t) ? 'snack' : null;
    if (/overnight|night|sleep|bed/.test(t)) n.when = 'night';
    else if (/morning|\bam\b/.test(t)) n.when = 'morning';
    else if (/afternoon/.test(t)) n.when = 'afternoon';
    else if (/evening/.test(t)) n.when = 'evening';
    if (/basal|long.?acting|background/.test(t)) n.what = 'basal';
    else if (/pre.?bolus|bolus early|timing/.test(t)) n.what = 'prebolus';
    else if (/treat|sugar|rescue|jelly|juice|glucose tab|gatorade/.test(t)) n.what = 'treats';
    else if (/\bisf\b|correction|correct/.test(t)) n.what = 'corr';
    else if (/carb ratio|\bicr\b|ratio/.test(t)) n.what = 'icr';
    else if (/exercise|workout|walk|gym|run|sport|strength/.test(t) && !/low|spike|dip/.test(t)) n.what = 'exercise';
    else if (/\blows?\b|dip|hypo|go low|went low|drop/.test(t)) n.what = 'lows';
    else if (/spike|high|rise|peak|jump/.test(t)) n.what = 'spikes';
    else if (slot) n.what = slot;
    else if (/meal|food|eat|ate/.test(t)) n.what = 'meals';
    else return null;
    if (/(after|from|with|following)\s+(my\s+)?(exercise|workout|walk|gym)/.test(t)) n.after = 'exercise';
    else if (slot && (n.what === 'lows' || n.what === 'spikes')) n.after = slot;
    else if (n.what === 'spikes' && /meal|food|eat/.test(t)) n.after = 'meal';
    else if (/after (a )?correction/.test(t)) n.after = 'corr';
    else if (/after (a )?(low )?treat/.test(t)) n.after = 'treat';
    if (n.what === 'corr' && n.when === 'any' && /overnight/.test(t)) n.when = 'night';
    for (const [k, re] of [['pre15', /pre.?bolus(ed)? 15/], ['stacked', /stack/], ['sleep', /short sleep|tired/], ['luteal', /luteal/], ['follicular', /follicular/], ['sick', /\bsick|ill\b/], ['stress', /stress/], ['stim', /vyvanse|stimulant|adhd med/], ['fast', /fast.?curve|fast carbs/], ['slow', /slow.?burn|high.?fat|pizza/]]) if (re.test(t)) n.ctx.push(k);
    return n;
  }
  // q → a sentence (keeps the search bar and the pills in sync)
  function describe (x) {
    const w = plain(nameOf(WHAT, x.what));
    return w + (x.when !== 'any' ? ' · ' + plain(nameOf(WHEN, x.when)).toLowerCase() : '') + (x.after !== 'any' && !['meals', 'breakfast', 'lunch', 'dinner', 'snack', 'treats', 'basal'].includes(x.what) ? ' after ' + plain(nameOf(TRIG, x.after)).toLowerCase() : '') + (x.ctx.length ? ' · ' + x.ctx.map((k) => plain(CTXL[k] || k).toLowerCase()).join(', ') : '');
  }
  const pins = () => (Array.isArray(C.S.exSaved) ? C.S.exSaved : DEF_PINS);
  const sameQ = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function togglePin () {
    const list = pins().slice();
    const i = list.findIndex((p) => sameQ(p.q, q));
    if (i >= 0) list.splice(i, 1); else list.unshift({ label: text && text.length < 40 ? text.replace(/\?$/, '') : describe(q), q: JSON.parse(JSON.stringify(q)) });
    C.S.exSaved = list.slice(0, 12); C.saveSettings(); render();
  }

  // ---------- data for the header period (and Period B with Compare on) ----------
  let data = null, busy = false, again = false;
  const H = () => window.CGMHubHistory;
  function period () { const p = H() && H().period(); if (p) return p; const b = Date.now(); return { a: b - 30 * DAY, b, days: 30, label: 'Last 30 days', cmp: null }; }
  async function loadWin (a, b) {
    const I = window.CGMHubInsights, W = window.CGMHubWhy;
    const d = await I.loadData(a, b);
    const ev = events(d.series, d.trs);
    let health = [];
    try { health = window.CGMHubHealth ? await window.CGMHubHealth.load(a - DAY, b) : []; } catch (e) { /* none */ }
    const hmap = new Map(health.map((s) => [s.day, s]));
    const tags = W && W.tagRecords ? W.tagRecords(d.trs) : [];
    let cyc = null;
    try { const F = window.CGMHubFeatures; const m = F.cycleModel(); if (m.cycles.length) cyc = (t) => F.phaseAt(t, m); } catch (e) { /* no cycle */ }
    const trs = d.trs.slice().sort((x, y) => x.t - y.t);
    const exs = trs.filter((x) => /exercise|workout/i.test(x.eventType || '')).map((x) => ({ t: x.t, kind: /strength|weights?|gym|lift|resist|hiit|crossfit/i.test((x.notes || '') + ' ' + ((x.raw && x.raw.exType) || '')) ? 'strength' : 'walk' }))
      .concat(health.flatMap((s) => (s.exercise || []).map((e) => ({ t: e.start, kind: /strength|weight|functional|hiit|cross/i.test(e.title || '') ? 'strength' : 'walk' }))));
    const dk = (t) => { const x = new Date(t); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
    const water = {};
    trs.forEach((x) => { if (x.water) water[new Date(x.t).toDateString()] = (water[new Date(x.t).toDateString()] || 0) + x.water; });
    for (const e of ev) {
      e.raw = pts(d.series, e.t - 15 * MIN, e.t + 4 * HOUR);
      const last = e.raw.filter((p) => p.t <= e.end).pop();
      e.endBg = last ? last.mg : null; e.endH = last ? (last.t - e.t) / HOUR : null;
      // when the bolus went in vs the food (+ = before eating)
      const bol = trs.filter((x) => x.insulin > 0 && !C.isBasal(x) && x.t >= e.t - 60 * MIN && x.t <= e.t + 45 * MIN);
      const own = trs.find((x) => x.t === e.t && x.raw && x.raw.preBolusMin != null);
      e.preMin = own ? Number(own.raw.preBolusMin) : bol.length && e.carbs ? Math.round((e.t - bol[0].t) / MIN) : null;
      const food = trs.filter((x) => x.carbs > 0 && Math.abs(x.t - e.t) <= 45 * MIN);
      e.protein = food.reduce((s, x) => s + (x.protein || 0), 0); e.fat = food.reduce((s, x) => s + (x.fat || 0), 0);
      const ex = exs.filter((x) => x.t <= e.t && e.t - x.t <= 24 * HOUR);
      e.exKinds = new Set(ex.map((x) => x.kind));
      e.exAgo = ex.length ? Math.min(...ex.map((x) => e.t - x.t)) : null;
      const hs = hmap.get(dk(e.t)) || null;
      e.sleepMin = hs && hs.sleepMin ? hs.sleepMin : null;
      const ph = cyc ? cyc(e.t) : null; e.phase = ph ? ph.phase : null;
      e.tags = new Set(tags.filter((r) => r.t >= e.t - 30 * MIN && r.t <= e.t + 5 * HOUR).map((r) => r.tag));
      e.stim = trs.some((x) => x.eventType === 'Medication' && /vyvanse|lisdex|elvanse|adderall|ritalin|concerta|methylphen|dexamfet/i.test((x.raw && x.raw.medName) || x.notes || '') && x.t <= e.t && e.t - x.t <= 11 * HOUR);
      e.lowspoon = trs.some((x) => x.eventType === 'Mood' && x.mood >= 1 && x.mood <= 2 && x.t <= e.t && e.t - x.t <= 18 * HOUR);
      const wd = water[new Date(e.t).toDateString()];
      e.dehyd = wd != null && wd < 1000;
      e.afterChange = CHANGES.some((c) => c.t <= e.t && e.t - c.t <= 7 * DAY);
    }
    return { a, b, ev, series: d.series, trs: d.trs };
  }
  async function load () {
    const p = period();
    const key = p.a + '|' + p.b + '|' + (p.cmp ? p.cmp.a + '|' + p.cmp.b : '');
    if (data && data.key === key && Date.now() - data.at < 5 * MIN) return data;
    try { if (window.CGMHubChanges) CHANGES = await window.CGMHubChanges.list(); } catch (e) { CHANGES = []; }
    const A = await loadWin(p.a, p.b);
    let B = null;
    if (p.cmp) { try { B = await loadWin(p.cmp.a, p.cmp.b); } catch (e) { B = null; } }
    data = { key, at: Date.now(), A, B, p };
    return data;
  }

  // ---------- which events a query is about ----------
  const CTXF = {
    fast: (e) => e.carbs >= 20 && e.fat < 10 && e.protein < 12, slow: (e) => e.fat >= 15 || e.protein >= 20, miscount: (e) => e.tags.has('atemore') || e.tags.has('unlogged'),
    ateless: (e) => e.tags.has('ateless'), veggies: (e) => e.tags.has('veggies'), pre15: (e) => e.preMin != null && e.preMin >= 15, late: (e) => e.preMin != null && e.preMin <= 5,
    stacked: (e) => e.stacked, setchange: (e) => e.afterChange, walk: (e) => e.exKinds.has('walk'), strength: (e) => e.exKinds.has('strength'), postwo: (e) => e.exAgo != null,
    sleep: (e) => e.sleepMin != null && e.sleepMin < 390, luteal: (e) => e.phase === 'luteal', follicular: (e) => e.phase === 'follicular', sick: (e) => e.tags.has('sick'),
    dehyd: (e) => e.dehyd, stim: (e) => e.stim, lowspoon: (e) => e.lowspoon || e.tags.has('lowmood'), stress: (e) => e.tags.has('stress'), unsure: (e) => e.tags.has('unknown'),
  };
  const isMeal = (e) => e.kind === 'meal' || e.kind === 'mealcorr' || e.kind === 'food';
  function select (ev, x) {
    let l = ev.slice();
    const slotQ = ['breakfast', 'lunch', 'dinner', 'snack'];
    if (slotQ.includes(x.what)) l = l.filter((e) => isMeal(e) && e.slot === x.what);
    else if (x.what === 'meals' || x.what === 'prebolus') l = l.filter(isMeal);
    else if (x.what === 'icr') l = l.filter((e) => e.kind === 'meal' || e.kind === 'mealcorr');
    else if (x.what === 'corr') l = l.filter((e) => e.kind === 'corr');
    else if (x.what === 'treats') l = l.filter((e) => e.kind === 'treat');
    else if (x.what === 'exercise') l = l.filter((e) => e.kind !== 'treat');
    else if (x.what === 'spikes') l = l.filter((e) => e.kind !== 'treat');
    if (x.after !== 'any' && ['spikes', 'lows', 'corr', 'exercise'].includes(x.what)) {
      if (x.after === 'meal') l = l.filter(isMeal);
      else if (slotQ.includes(x.after)) l = l.filter((e) => isMeal(e) && e.slot === x.after);
      else if (x.after === 'corr') l = l.filter((e) => e.kind === 'corr');
      else if (x.after === 'treat') l = l.filter((e) => e.kind === 'treat');
      else if (x.after === 'exercise') l = l.filter((e) => e.exAgo != null);
    }
    if (x.when !== 'any') l = l.filter((e) => e.tod === x.when);
    for (const k of x.ctx) if (CTXF[k]) l = l.filter(CTXF[k]);
    return l;
  }
  const viewOf = (x) => (x.what === 'basal' ? 'basal' : x.what === 'prebolus' || x.what === 'exercise' ? 'ab' : x.what === 'spikes' || x.what === 'lows' ? 'ranked' : 'table');
  const rise = (e) => e.peak - e.pre;
  const isLow = (e) => e.lowIn || (e.kind === 'corr' && e.nadir <= 4.2 * C.MGDL_PER_MMOL);
  // Outcome. Meals: the peak matters (ratio, pre-bolus timing). Corrections: where it lands once insulin works.
  function outcomeOf (e) {
    const L = C.toMg(C.S.low), H = C.toMg(C.S.high), NEAR = 4.2 * C.MGDL_PER_MMOL;
    if (e.kind !== 'corr') return e.lowIn ? ['Went low', 'low'] : rise(e) > 90 ? ['High spike', 'hi2'] : e.highIn ? ['Spike', 'hi'] : ['In range', 'ok'];
    if (e.lowIn || e.nadir <= NEAR) return ['Low', 'low'];
    const end = e.endBg;
    // rose after the onset window, or finished higher than it started
    const M1 = C.MGDL_PER_MMOL;
    if ((e.peakPost != null && e.peakPost - e.pre > 1.5 * M1) || (e.postRise || 0) > 2 * M1 || (end != null && end > e.pre + 0.5 * M1)) return ['Rebound', 'hi'];
    if (end != null && end > H) return e.cutBy && e.end < e.t + 4 * HOUR ? ['Cut short', 'mid'] : ['Under-corrected', 'hi'];
    if (end != null && end >= L) return ['In target', 'ok'];
    return ['Cut short', 'mid'];
  }
  const normName = (s) => String(s || 'Food').replace(/\s*\(.*?\)\s*/g, ' ').replace(/^(\d+(\.\d+)?\s*(g|u)\s*)+/i, '').trim().slice(0, 34) || 'Food';
  const fmtD = (mg) => signed(mg) + ' ' + C.unitLabel();

  // ---------- result views ----------
  function strip (res, cells) {
    const s = el('div', 'ix-strip');
    for (const [k, v, sub] of cells) { const c = el('div'); c.appendChild(el('span', 'muted small', k)); c.appendChild(el('b', null, v)); if (sub) c.appendChild(el('span', 'ix-was small', sub)); s.appendChild(c); }
    res.appendChild(s);
  }
  const wasB = (B, fn) => { if (!B) return ''; const v = fn(B); return v == null ? '' : 'B: ' + v; };
  function rankedView (res, list, B, x) {
    const lows = x.what === 'lows';
    const groups = {};
    for (const e of list) { const k = e.kind === 'corr' ? '💧 Corrections' : e.kind === 'treat' ? '🍬 Low treats' : normName(e.name); (groups[k] = groups[k] || []).push(e); }
    let rows = Object.entries(groups).map(([name, l]) => ({ name, l, n: l.length, low: l.filter((e) => e.lowIn).length, rise: median(l.map(rise)), nadir: median(l.map((e) => e.nadir - e.pre)), carbs: median(l.map((e) => e.carbs).filter(Boolean)) }));
    rows = lows ? rows.filter((r) => r.low).sort((p2, q2) => q2.low / q2.n - p2.low / p2.n || q2.low - p2.low) : rows.sort((p2, q2) => q2.rise - p2.rise);
    const head = el('div', 'card ix-card ix-res');
    head.appendChild(el('h3', null, lows ? '📉 Top low triggers' : '🍽️ Top spiking ' + (x.after === 'any' || x.after === 'meal' ? 'meals' : plain(nameOf(TRIG, x.after)).toLowerCase() + 's')));
    head.appendChild(el('p', 'muted small', lows ? 'What came before a low, ranked by how often it went low' : 'Ranked by typical (median) peak rise within 4 h'));
    if (lows) {
      const all = list.length, nl = list.filter((e) => e.lowIn).length;
      strip(head, [['Went low', all ? Math.round((nl / all) * 100) + '%' : '–', wasB(B, (b) => { const l = select(b.ev, x); return l.length ? Math.round((l.filter((e) => e.lowIn).length / l.length) * 100) + '%' : null; })], ['Lows', String(nl), ''], ['Typical low point', nl ? fmtD(median(list.filter((e) => e.lowIn).map((e) => e.nadir - e.pre))) : '–', '']]);
      const tods = ['night', 'morning', 'afternoon', 'evening', 'late'].map((k) => [k, list.filter((e) => e.lowIn && e.tod === k).length]);
      const mx = Math.max(1, ...tods.map((t) => t[1]));
      const bars = el('div', 'ix-bars');
      for (const [k, n] of tods) { const r = el('div', 'lows-bar'); r.appendChild(el('span', null, nameOf(TOD, k).replace(/ \d.*$/, ''))); const tr = el('span', 'lows-track'); const f = el('i'); f.style.width = (n / mx) * 100 + '%'; tr.appendChild(f); r.appendChild(tr); r.appendChild(el('b', null, String(n))); bars.appendChild(r); }
      head.appendChild(bars);
    }
    if (!rows.length) { head.appendChild(el('p', 'ok-note', lows ? '🎉 Nothing here went low.' : 'No meals to rank.')); res.appendChild(head); return; }
    const ol = el('ol', 'ix-rank');
    rows.slice(0, 5).forEach((r, i) => {
      const li = el('li'); const b = el('button', 'ix-rank-row'); b.type = 'button';
      b.appendChild(el('span', 'ix-rank-n', (i + 1) + '.'));
      b.appendChild(el('span', 'grow', r.name + (r.carbs ? ' (' + Math.round(r.carbs) + 'g)' : '')));
      b.appendChild(el('b', lows ? 'ix-bad' : 'ix-warm', lows ? r.low + '/' + r.n + ' low' : fmtD(r.rise) + ' (' + r.n + '×)'));
      b.appendChild(el('span', 'ix-chev', '›'));
      b.addEventListener('click', () => drill(r.name, r.l, x));
      li.appendChild(b); ol.appendChild(li);
    });
    head.appendChild(ol);
    head.appendChild(el('p', 'muted small', 'Tap any row to see every event and its curve.'));
    res.appendChild(head);
  }
  function abCurve (sets) {
    const W2 = 320, Hh = 140, padL = 26, padR = 8, padT = 10, padB = 18, T = 4 * HOUR;
    const meds = sets.map(([, l]) => { const out = []; for (let m = 0; m <= 240; m += 15) { const v = median(l.map((e) => { const p = e.raw.find((pp) => Math.abs(pp.t - e.t - m * MIN) <= 8 * MIN && pp.t <= e.end); return p ? p.mg - e.pre : null; })); if (v != null) out.push([m * MIN, v]); } return out; });
    const ys = meds.flat().map((p) => p[1]);
    const lo = Math.min(-36, ...ys), hi = Math.max(72, ...ys);
    const x = (v) => padL + (v / T) * (W2 - padL - padR), y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (Hh - padT - padB);
    const svg = sv('svg', { viewBox: `0 0 ${W2} ${Hh}`, class: 'mini-chart ex-chart ix-ab-chart', role: 'img', 'aria-label': 'Typical curve for each group' });
    svg.appendChild(sv('line', { x1: padL, x2: W2 - padR, y1: y(0), y2: y(0), class: 'mc-line' }));
    for (const h of HOURS) { svg.appendChild(sv('line', { x1: x(h * HOUR), x2: x(h * HOUR), y1: padT, y2: Hh - padB, class: 'mc-grid' })); svg.appendChild(sv('text', { x: x(h * HOUR), y: Hh - 5, class: 'mc-x' }, h + ' h')); }
    meds.forEach((m, i) => { if (m.length > 1) svg.appendChild(sv('path', { d: m.map(([a2, b2], j) => (j ? 'L' : 'M') + x(a2).toFixed(1) + ' ' + y(b2).toFixed(1)).join(''), class: 'ix-ab-' + (i ? 'b' : 'a') })); });
    return svg;
  }
  function abView (res, list, x) {
    let sets, title, tip;
    if (x.what === 'prebolus') {
      const m = list.filter((e) => e.preMin != null && e.carbs >= 10);
      sets = [['⏰ Pre-bolus 15m+', m.filter((e) => e.preMin >= 15)], ['⚡ 0–5 min / after', m.filter((e) => e.preMin <= 5)]];
      title = '⏰ Pre-bolus comparison';
    } else {
      const withEx = list.filter((e) => e.exAgo != null);
      const walk = withEx.filter((e) => e.exKinds.has('walk') && !e.exKinds.has('strength')), str = withEx.filter((e) => e.exKinds.has('strength'));
      sets = walk.length >= 2 && str.length >= 2 ? [['🚶 After a walk (0–24h)', walk], ['🏋️ After strength (0–24h)', str]] : [['🏃 0–24h after exercise', withEx], ['🛋️ No exercise before', list.filter((e) => e.exAgo == null)]];
      title = '🏃 Exercise effect';
      const late = withEx.filter((e) => e.lowIn && e.exAgo > 6 * HOUR).length;
      if (late) tip = '⏳ ' + late + ' low' + (late === 1 ? '' : 's') + ' came 6–24 h after exercise: delayed lows are real, so check before bed after a workout.';
    }
    const card = el('div', 'card ix-card ix-res');
    card.appendChild(el('h3', null, title + ' · ' + (sets[0][1].length + sets[1][1].length) + ' events'));
    const two = el('div', 'ix-ab');
    sets.forEach(([lab, l], i) => {
      const s = summarize(l);
      const inR = l.length ? Math.round((l.filter((e) => !e.lowIn && !e.highIn).length / l.length) * 100) : null;
      const c = el('button', 'ix-ab-card ' + (i ? 'b' : 'a')); c.type = 'button';
      c.appendChild(el('b', null, lab)); c.appendChild(el('span', 'muted small', l.length + ' event' + (l.length === 1 ? '' : 's')));
      c.appendChild(el('span', 'small', 'Avg peak: ' + (s.rise != null ? fmtD(s.rise) : '–')));
      c.appendChild(el('span', 'small', (inR != null ? inR + '% stayed in range' : '–') + ' · ' + Math.round(s.low * 100) + '% low'));
      c.addEventListener('click', () => l.length && drill(lab, l, x));
      two.appendChild(c);
    });
    card.appendChild(two);
    if (sets[0][1].length && sets[1][1].length) {
      card.appendChild(abCurve(sets));
      const lg = el('div', 'muted small ix-legend'); lg.appendChild(el('span', 'ix-sw a')); lg.appendChild(document.createTextNode(' ' + plain(sets[0][0]) + '  ')); lg.appendChild(el('span', 'ix-sw b')); lg.appendChild(document.createTextNode(' ' + plain(sets[1][0]))); card.appendChild(lg);
      const r0 = summarize(sets[0][1]).rise, r1 = summarize(sets[1][1]).rise;
      if (r0 != null && r1 != null && sets[0][1].length >= 2 && sets[1][1].length >= 2) card.appendChild(el('p', 'ex-verdict ' + (r0 < r1 ? 'ok' : ''), '💡 ' + plain(sets[0][0]) + (r0 < r1 ? ' cut' : ' raised') + ' your typical peak by ' + amt(Math.abs(r1 - r0)) + ' ' + C.unitLabel() + ' vs ' + plain(sets[1][0]).toLowerCase() + '.'));
    } else card.appendChild(el('p', 'muted small', 'Needs events in both groups. Try a longer time span (header) or log ' + (x.what === 'prebolus' ? 'bolus times with your meals.' : 'workouts.')));
    if (tip) card.appendChild(el('p', 'ex-verdict warn small', tip));
    res.appendChild(card);
  }
  function tableView (res, list, B, x, d) {
    const card = el('div', 'card ix-card ix-res');
    const nm = { meals: '🍽️ Meal outcomes', breakfast: '🍳 Breakfast outcomes', lunch: '🥪 Lunch outcomes', dinner: '🍝 Dinner outcomes', snack: '🍪 Snack outcomes', corr: '💧 ISF check', icr: '🍞 Carb ratio check', treats: '🍬 Low treat effectiveness' }[x.what] || 'Results';
    card.appendChild(el('h3', null, nm + ' · ' + list.length + ' events'));
    if (x.what === 'treats') { treatsView(card, d); res.appendChild(card); return; }
    st.f = Object.assign(F0(), { kind: x.what === 'corr' ? ['corr'] : x.what === 'icr' ? ['meal'] : ['meal', 'mealcorr', 'food'] });
    const s = summarize(list);
    const bl = B ? select(B.ev, x) : null, bs = bl && bl.length ? summarize(bl) : null;
    if (x.what === 'corr') {
      // the same "clean corrections, lowest point" maths as the verdict below, so the numbers agree
      const V = window.CGMHubVerdicts;
      const perOf = (l, s2) => { const iv = V ? V.isfVerdict(l.map((e) => Object.assign({}, e, { units: e.units || 0, isfSet: e.isf }))) : null; return iv && iv.perU != null ? iv.perU : s2 && s2.perUnit; };
      const per = perOf(list, s), perB = bl && bl.length ? perOf(bl, bs) : null;
      card.appendChild(el('div', 'ix-big', per != null ? '1 unit drops you ' + (s.nFloor ? '≥ ' : '') + amt(per) + ' ' + C.unitLabel() : 'Not enough clean corrections yet'));
      if (per != null && s.nFloor) card.appendChild(el('div', 'muted small', '⬇️ Includes ' + s.nFloor + ' correction' + (s.nFloor === 1 ? '' : 's') + ' cut short by a low: they’d have dropped you further, so your real sensitivity may be higher.'));
      if (perB != null) card.appendChild(el('span', 'ix-pill-was', 'B: ' + amt(perB) + ' (' + d.p.cmp.label + ')'));
      strip(card, [['Start', s.pre != null ? C.fmtBG(s.pre) : '–', ''], ['1h', s.d[1] != null ? signed(s.d[1]) : '–', ''], ['2h', s.d[2] != null ? signed(s.d[2]) : '–', ''], ['3h', s.d[3] != null ? signed(s.d[3]) : '–', ''], ['ISF set', s.isf != null ? amt(s.isf) : '–', '']]);
    } else {
      const best = (() => { const m = list.filter((e) => e.preMin != null); const pre = m.filter((e) => e.preMin >= 15), late = m.filter((e) => e.preMin <= 5); const p1 = median(pre.map(rise)), p2 = median(late.map(rise)); return pre.length >= 2 && late.length >= 1 && p1 < p2 ? '15m+ pre' + (median(pre.map((e) => e.protein)) >= 15 ? ' & 15g+ prot' : '') : null; })();
      strip(card, [['Avg peak', s.rise != null ? fmtD(s.rise) : '–', bs && bs.rise != null ? 'B: ' + signed(bs.rise) : ''], ['Went low', Math.round(s.low * 100) + '% (' + list.filter((e) => e.lowIn).length + '/' + list.length + ')', bs ? 'B: ' + Math.round(bs.low * 100) + '%' : ''], ['Best', best || '–', '']]);
    }
    const ch = el('div', 'ex-chart-box'); ch.appendChild(overlay(list)); ch.appendChild(el('div', 'muted small', 'Every event lined up at the start · bold = typical · red = went low')); card.appendChild(ch);
    if (x.what === 'corr' || x.what === 'icr') card.appendChild(smartVerdict(list, x.what === 'corr' ? 'corr' : 'meal', '', true));
    card.appendChild(outcomeTable(list));
    const det = el('details', 'why-more'); det.appendChild(el('summary', null, '📋 Full table (every column, copyable)')); det.appendChild(eventTable(list)); card.appendChild(det);
    res.appendChild(card);
  }
  // the short swipeable table: Meal/Date sticky, then Pre-bolus · ICR/ISF · Peak · 1/2/3 h · Outcome
  function outcomeTable (list) {
    const wrap = el('div', 'ex-tbl-scroll ix-otbl-wrap');
    const t = el('table', 'ex-tbl ix-otbl');
    const hr = el('tr'); ['Meal / Date', 'Pre-bolus', 'ICR/ISF', 'Peak', '1h', '2h', '3h', 'Total Δ', 'Outcome'].forEach((h) => hr.appendChild(el('th', null, h)));
    t.appendChild(el('thead')).appendChild(hr);
    const tb = el('tbody');
    for (const e of list.slice().sort((a2, b2) => b2.t - a2.t).slice(0, 60)) {
      const tr = el('tr', 'tap');
      const oc = outcomeOf(e);
      const cells = [new Date(e.t).toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' · ' + (e.kind === 'corr' ? 'Correction ' + (Math.round(e.units * 10) / 10) + 'u' : normName(e.name) + (e.carbs ? ' (' + Math.round(e.carbs) + 'g)' : '')),
        e.preMin == null ? '–' : e.preMin > 0 ? e.preMin + 'm pre' : e.preMin === 0 ? '0m' : Math.abs(e.preMin) + 'm late',
        e.kind === 'corr' ? (e.isfSet != null ? String(e.isfSet) : '–') : e.icrSet != null ? '1:' + e.icrSet : '–', signed(rise(e)),
        signed(step(e, 1)), signed(step(e, 2)), signed(step(e, 3)), signed(totalD(e))];
      cells.forEach((c) => tr.appendChild(el('td', null, c)));
      const td = el('td'); td.appendChild(el('span', 'ix-oc ' + oc[1], oc[0])); tr.appendChild(td);
      tr.addEventListener('click', () => window.CGMHubMini && window.CGMHubMini.open('🔎 ' + e.name, e.t - 30 * MIN, e.t + 4.5 * HOUR, { mark: e.t, cut: e.end < e.t + 4 * HOUR ? e.end : null }));
      tb.appendChild(tr);
    }
    t.appendChild(tb); wrap.appendChild(t);
    const box = el('div');
    box.appendChild(el('div', 'muted small', 'Swipe for more columns → · tap a row for its curve'));
    box.appendChild(wrap);
    box.appendChild(el('p', 'muted small', '1h / 2h / 3h = the change during that hour (1h = first hour from the start, 2h = hour 1→2, …), so you can see insulin working hour by hour. Total Δ = start → end. Corrections: a small rise in the first 45 min (before insulin kicks in) doesn’t count as a spike; the outcome is where you land: In target, Under-corrected (still high at the end), Rebound (rose after 45 min or ended above the start) or Low (≤ 4.2 or needed sugar).'));
    return box;
  }
  function treatsView (card, d) {
    const Lw = window.CGMHubLows;
    if (!Lw) return;
    const r = Lw.compute(d.A.series, d.A.trs);
    if (!r.treats.length) { card.appendChild(el('p', 'muted', 'No low treatments logged in this period.')); return; }
    card.appendChild(el('p', 'muted small', 'Ranked by fast recovery without overshooting'));
    const score = (t) => (t.r30 || 0) - (t.bounceOf ? (t.bounce / t.bounceOf) * 60 : 0);
    const ol = el('ol', 'ix-rank');
    const ranked = r.treats.slice().sort((a2, b2) => score(b2) - score(a2));
    const h3 = card.querySelector('h3'); if (h3) h3.textContent = '🍬 Low treat effectiveness · ' + r.used.length + ' treats';
    ranked.forEach((t, i) => {
      const li = el('li'); const row = el('div', 'ix-rank-row');
      row.appendChild(el('span', 'ix-rank-n', (i + 1) + '.'));
      const mid = el('span', 'grow'); mid.appendChild(el('b', null, t.name + ' (' + t.n + '×)' + (t.carbs != null ? ' · ' + Math.round(t.carbs) + 'g' : '')));
      mid.appendChild(el('div', 'muted small', (t.r30 != null ? signed(t.r30) + ' at 30m' : '–') + ' · ' + (t.bounceOf ? Math.round((t.bounce / t.bounceOf) * 100) + '% rebound' : 'no rebound data') + (t.back != null ? ' · back in range ' + Math.round(t.back / MIN) + ' min' : '')));
      row.appendChild(mid);
      const rb = t.bounceOf ? t.bounce / t.bounceOf : 0;
      row.appendChild(el('span', 'small ' + (rb <= 0.15 ? 'ix-good' : rb >= 0.4 ? 'ix-warm' : ''), rb <= 0.15 ? '🟢 Steady' : rb >= 0.4 ? '⚡ Overshoots' : '🐢 OK'));
      li.appendChild(row); ol.appendChild(li);
    });
    card.appendChild(ol);
    const best = ranked.length > 1 ? ranked.filter((t) => t.bounceOf && t.bounce / t.bounceOf <= 0.15)[0] : null;
    if (best) card.appendChild(el('p', 'ex-verdict ok small', '💡 ' + best.name + ' gave the steadiest recovery with the lowest rebound risk.'));
  }
  // drill-down sheet: every curve + the typical one, pre-bolus split, clues, save / pin
  function drill (title, list, x) {
    const HS = window.CGMHubHomeSheets;
    if (!HS || !HS.sheet) return;
    HS.sheet('🔎 ' + title, (c) => {
      const s = summarize(list);
      c.appendChild(el('p', 'small', list.length + ' event' + (list.length === 1 ? '' : 's') + ' · typical peak ' + (s.rise != null ? fmtD(s.rise) : '–') + ' · ' + Math.round(s.low * 100) + '% went low'));
      c.appendChild(overlay(list));
      c.appendChild(el('div', 'muted small', 'Every event lined up at the start · bold = typical · red = went low'));
      const pre = list.filter((e) => e.preMin != null);
      if (pre.length) {
        const a15 = pre.filter((e) => e.preMin >= 15), a5 = pre.filter((e) => e.preMin <= 5);
        c.appendChild(el('div', 'ix-pat-h', 'Pre-bolus'));
        c.appendChild(el('p', 'small', '⏰ 15m+ before: ' + a15.length + (a15.length ? ' · peak ' + fmtD(median(a15.map(rise))) : '') + '   ⚡ 0–5 min: ' + a5.length + (a5.length ? ' · peak ' + fmtD(median(a5.map(rise))) : '')));
      }
      const cl = Object.entries(CTXF).map(([k, f]) => [k, list.filter(f).length]).filter(([, n]) => n >= 2).sort((p2, q2) => q2[1] - p2[1]).slice(0, 5);
      if (cl.length) { c.appendChild(el('div', 'ix-pat-h', 'Showed up with')); const ul = el('ul', 'ix-clues'); cl.forEach(([k, n]) => ul.appendChild(el('li', null, CTXL[k] + ' (' + n + '/' + list.length + ')'))); c.appendChild(ul); }
      const rows = el('div', 'ix-drill-rows');
      list.slice().sort((a2, b2) => b2.t - a2.t).slice(0, 12).forEach((e) => { const r = el('button', 'ix-ex-row small'); r.type = 'button'; r.textContent = new Date(e.t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' ' + C.clockTime(e.t) + ' · ' + C.fmtBG(e.pre) + ' → peak ' + signed(rise(e)) + (e.lowIn ? ' · ⬇️' : ''); r.addEventListener('click', () => window.CGMHubMini && window.CGMHubMini.open('🔎 ' + e.name, e.t - 30 * MIN, e.t + 4.5 * HOUR, { mark: e.t })); rows.appendChild(r); });
      c.appendChild(rows);
      const act = el('div', 'hs-actions');
      const sv2 = el('button', 'btn', '⭐ Save question'); sv2.type = 'button'; sv2.addEventListener('click', () => { if (!pins().some((p) => sameQ(p.q, x))) { C.S.exSaved = [{ label: title.slice(0, 30), q: JSON.parse(JSON.stringify(x)) }].concat(pins()).slice(0, 12); C.saveSettings(); } sv2.textContent = '⭐ Saved'; render(); });
      act.appendChild(sv2);
      const G = window.CGMHubGame;
      if (G) {
        const txt = x.what === 'lows' ? 'Keep a small snack ready 2–3 h after ' + title + ' for 3 days.' : 'Pre-bolus 15 min before ' + title + ' for 3 days and compare the peak.';
        const pin = el('button', 'btn primary', '📌 Pin to Goals'); pin.type = 'button';
        pin.addEventListener('click', () => { HS.close(); G.startExperiment({ id: 'ex_' + x.what + '_' + normName(title).toLowerCase().replace(/\W+/g, '_'), title: title, icon: x.what === 'lows' ? '📉' : '📈', experiment: txt }); });
        act.appendChild(pin);
      }
      c.appendChild(act);
    }, 'ix-drill');
  }

  // ---------- the page ----------
  function pill (label, list, cur, on) {
    const wrap = el('label', 'ix-qpill');
    const s = el('select'); s.setAttribute('aria-label', label);
    for (const [k, t] of list) s.appendChild(new Option(t, k));
    s.value = cur; s.addEventListener('change', () => on(s.value));
    wrap.appendChild(s); return wrap;
  }
  function ctxSheet () {
    const HS = window.CGMHubHomeSheets;
    if (!HS || !HS.sheet) return;
    const sel = new Set(q.ctx);
    HS.sheet('Add context filters', (c) => {
      const go = el('button', 'btn primary ix-apply'); go.type = 'button';
      const paint = () => { go.textContent = sel.size ? 'Apply ' + sel.size + ' context filter' + (sel.size === 1 ? '' : 's') : 'Apply (no filters)'; };
      const clr = el('button', 'link small ix-clear', 'Clear all'); clr.type = 'button'; clr.addEventListener('click', () => { sel.clear(); c.querySelectorAll('.chip.on').forEach((b) => { b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); }); paint(); });
      c.appendChild(clr);
      for (const [h, items] of CTX) {
        c.appendChild(el('div', 'ix-pat-h', h));
        const row = el('div', 'chips');
        for (const [k, t] of items) { const b = el('button', 'chip' + (sel.has(k) ? ' on' : ''), t); b.type = 'button'; b.setAttribute('aria-pressed', String(sel.has(k))); b.addEventListener('click', () => { if (sel.has(k)) sel.delete(k); else sel.add(k); b.classList.toggle('on', sel.has(k)); b.setAttribute('aria-pressed', String(sel.has(k))); paint(); }); row.appendChild(b); }
        c.appendChild(row);
      }
      go.addEventListener('click', () => { q.ctx = [...sel]; text = describe(q); HS.close(); render(); });
      paint(); c.appendChild(go);
    }, 'ix-ctx-sheet');
  }
  function setQ (n, t) { q = n; text = t != null ? t : describe(n); render(); }
  function ask (t) { const n = parse(t); if (n) setQ(n, t); if (H()) H().setTab('explore'); C.go('trends'); }
  async function render () {
    const box = $('ex-body');
    if (!box) return;
    const p = period();
    if (p.tab && p.tab !== 'explore') return;
    if (busy) { again = true; return; }
    box.textContent = '';
    // search + save
    const sb = el('form', 'ix-search'); sb.setAttribute('role', 'search');
    sb.appendChild(el('span', 'ix-search-ic', '🔍'));
    const inp = el('input'); inp.type = 'search'; inp.placeholder = 'Ask your data…'; inp.value = text; inp.setAttribute('aria-label', 'Ask your data a question'); inp.enterKeyHint = 'search';
    sb.appendChild(inp);
    const saved = pins().some((x) => sameQ(x.q, q));
    const star = el('button', 'ix-star' + (saved ? ' on' : ''), saved ? '★ Saved' : '☆ Save'); star.type = 'button'; star.setAttribute('aria-pressed', String(saved));
    star.addEventListener('click', togglePin); sb.appendChild(star);
    const hint = el('p', 'muted small ix-hint'); hint.hidden = true;
    sb.addEventListener('submit', (e) => { e.preventDefault(); const n = parse(inp.value); if (n) setQ(n, inp.value); else { hint.hidden = false; hint.textContent = 'Try words like “lows after lunch”, “which meals spike me”, “pre-bolus”, “overnight ISF” or “low treats”.'; } });
    box.appendChild(sb); box.appendChild(hint);
    // pinned favourites
    const pr = el('div', 'ix-scroll-row');
    for (const x of pins()) { const c = el('button', 'chip ix-pinchip' + (sameQ(x.q, q) ? ' on' : ''), '📌 ' + x.label); c.type = 'button'; c.addEventListener('click', () => setQ(JSON.parse(JSON.stringify(x.q)), x.label)); pr.appendChild(c); }
    box.appendChild(pr);
    // ready-made questions (until you ask something)
    if (!text) {
      const rr = el('div', 'ix-ready');
      READY.forEach((t, i) => { const c = el('button', 'ix-ready-btn', READY_IC[i] + ' ' + t); c.type = 'button'; c.addEventListener('click', () => setQ(parse(t), t)); rr.appendChild(c); });
      box.appendChild(rr);
    }
    // build-a-question sentence
    const bq = el('div', 'ix-build');
    bq.appendChild(el('div', 'muted small', 'Build a question'));
    const sent = el('div', 'ix-sentence');
    sent.appendChild(el('span', null, 'Show'));
    sent.appendChild(pill('What', WHAT, q.what, (v) => setQ(Object.assign({}, q, { what: v }))));
    sent.appendChild(el('span', null, 'in'));
    sent.appendChild(pill('When', WHEN, q.when, (v) => setQ(Object.assign({}, q, { when: v }))));
    if (['spikes', 'lows', 'corr', 'exercise'].includes(q.what)) { sent.appendChild(el('span', null, 'after')); sent.appendChild(pill('After', TRIG, q.after, (v) => setQ(Object.assign({}, q, { after: v })))); }
    const cx = el('button', 'ix-ctx-btn', '＋ Context' + (q.ctx.length ? ' (' + q.ctx.length + ')' : '')); cx.type = 'button'; cx.addEventListener('click', ctxSheet);
    sent.appendChild(cx);
    bq.appendChild(sent);
    if (q.ctx.length) {
      const cr = el('div', 'chips ix-active');
      for (const k of q.ctx) { const c = el('button', 'chip on', CTXL[k] + ' ✕'); c.type = 'button'; c.setAttribute('aria-label', 'Remove ' + plain(CTXL[k])); c.addEventListener('click', () => setQ(Object.assign({}, q, { ctx: q.ctx.filter((z) => z !== k) }))); cr.appendChild(c); }
      bq.appendChild(cr);
    }
    box.appendChild(bq);
    const res = el('div', 'ex-res'); box.appendChild(res);
    const basal = $('ix-basal-card');
    const view = viewOf(q);
    if (basal) basal.hidden = view !== 'basal';
    if (view === 'basal') { res.appendChild(el('p', 'muted small', 'Uses its own nights setting below (not the header period).')); if (window.CGMHubBasal) window.CGMHubBasal.render(); return; }
    res.appendChild(el('p', 'muted small', 'Looking…'));
    busy = true;
    let d;
    try { d = await load(); } catch (e) { res.textContent = ''; res.appendChild(el('p', 'muted', 'Couldn’t load your data (offline?).')); busy = false; return; }
    busy = false;
    if (again) { again = false; render(); return; }
    res.textContent = '';
    const list = select(d.A.ev, q);
    res.appendChild(el('p', 'muted small ix-scope', d.p.label + ' · ' + list.length + ' event' + (list.length === 1 ? '' : 's') + (d.p.cmp ? ' · B = ' + d.p.cmp.label : '') + (list.length < 3 && d.p.days < 30 ? ' · try 30d in the header for more' : '')));
    if (!list.length && view !== 'table') { res.appendChild(el('p', 'muted', 'Nothing matches. Try a longer time span in the header, or fewer context filters.')); return; }
    if (view === 'ranked') rankedView(res, list, d.B, q);
    else if (view === 'ab') abView(res, list, q);
    else tableView(res, list, d.B, q, d);
  }
  if (window.CGMHubHistory) window.CGMHubHistory.onChange((p) => { if (p.tab === 'explore' && !$('view-trends').hidden) render(); });

  // ---------- the table: one row per event + Average / Median ----------
  const mean = (a) => { a = a.filter((x) => x != null && isFinite(x)); return a.length ? a.reduce((s2, x) => s2 + x, 0) / a.length : null; };
  function eventTable (list) {
    const f = mode();
    const ICON = { corr: '💧', mealcorr: '🍽️💧', meal: '🍽️', food: '🍪', treat: '🍬' };
    const kinds = new Set(list.map((e) => e.kind));
    const r1 = (v) => Math.round(v * 10) / 10;
    // [header, value(e) as number|null, format(number) → text, text for the copy]
    const cols = [
      ['Date', null],
      kinds.size > 1 ? ['Type', null] : null,
      f.type !== 'corr' && st.f.slot.length !== 1 ? ['Meal', null] : null,
      ['Start', (e) => e.pre, (v) => C.fmtBG(v)],
      f.type !== 'corr' ? ['Carbs', (e) => e.carbs || null, (v) => Math.round(v) + 'g'] : null,
      f.type !== 'treat' ? ['Insulin', (e) => e.units || null, (v) => r1(v) + 'u'] : null,
      [...kinds].some((k) => k === 'meal' || k === 'mealcorr') ? ['ICR', (e) => (e.kind === 'meal' || e.kind === 'mealcorr' ? e.icrSet : null), (v) => '1:' + r1(v)] : null,
      [...kinds].some((k) => k === 'corr' || k === 'mealcorr') ? ['ISF', (e) => (e.kind === 'corr' || e.kind === 'mealcorr' ? e.isfSet : null), (v) => String(r1(v))] : null,
      ['1 h', (e) => step(e, 1), signed],
      ['2 h', (e) => step(e, 2), signed],
      ['3 h', (e) => step(e, 3), signed],
      ['4 h', (e) => step(e, 4), signed],
      ['Total Δ', totalD, signed],
      ['End', (e) => e.endBg, (v) => C.fmtBG(v)],
      f.type !== 'corr' ? ['Peak', (e) => e.peak - e.pre, signed] : null,
      list.some((e) => e.kind === 'corr' && dropPerUnit(e) != null) ? ['Drop / u', (e) => (e.kind === 'corr' ? dropPerUnit(e) : null), (v) => (v < 0 ? '−' : '') + amt(Math.abs(v))] : null,
      ['Low', (e) => (isLow(e) ? 1 : 0), (v) => (v ? '⬇️' : '–')],
    ].filter(Boolean);
    const rows = list.slice().sort((a, b) => b.t - a.t).slice(0, 120);
    const wrap = el('div', 'ex-tbl-wrap');
    const head = el('div', 'ex-tbl-head');
    head.appendChild(el('div', 'small b', '📋 All ' + list.length + ' events'));
    const copy = el('button', 'link small', 'Copy table'); copy.type = 'button';
    head.appendChild(copy);
    wrap.appendChild(head);
    const scroller = el('div', 'ex-tbl-scroll');
    const tbl = el('table', 'ex-tbl');
    const thead = el('thead'); const hr = el('tr');
    cols.forEach((c) => hr.appendChild(el('th', null, c[0])));
    thead.appendChild(hr); tbl.appendChild(thead);
    const tb = el('tbody');
    const text = [cols.map((c) => c[0]).join('\t')];
    for (const e of rows) {
      const tr = el('tr', 'tap' + (isLow(e) ? ' low' : ''));
      const cells = [];
      for (const c of cols) {
        let v;
        if (c[0] === 'Date') v = new Date(e.t).toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + new Date(e.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?([ap])\.?m\.?/i, (m, x) => x.toLowerCase());
        else if (c[0] === 'Meal') v = e.kind === 'corr' ? '' : e.slot.charAt(0).toUpperCase() + e.slot.slice(1, 3);
        else if (c[0] === 'Type') v = ICON[e.kind] || '';
        else if (c[0] === 'Drop / u') { const d = e.kind === 'corr' ? dropInfo(e) : null; v = d ? (d.floor ? '>' : '') + c[2](d.v) : '–'; }
        else { const n = c[1](e); v = n == null ? '–' : c[2](n) + (c[0] === 'End' && e.endH != null ? ' @' + (Math.round(e.endH * 2) / 2) + 'h' : ''); }
        const td = el('td', /^[+−-]/.test(v) ? (v[0] === '+' ? 'up' : 'down') : null, v);
        tr.appendChild(td); cells.push(v);
      }
      tr.title = e.name + (e.cutBy ? ' · counted until ' + C.clockTime(e.end) + ' (' + e.cutBy + ')' : '');
      tr.addEventListener('click', () => { if (window.CGMHubMini) window.CGMHubMini.open('🔎 ' + e.name, e.t - 30 * MIN, e.t + 4.5 * HOUR, { mark: e.t, cut: e.end < e.t + 4 * HOUR ? e.end : null, sub: e.cutBy ? 'counted until ' + C.clockTime(e.end) + ' (' + e.cutBy + ')' : '' }); });
      tb.appendChild(tr);
      text.push(cells.join('\t'));
    }
    tbl.appendChild(tb);
    const tf = el('tfoot');
    for (const [label, fn] of [['Average', mean], ['Median', median]]) {
      const tr = el('tr'); const cells = [];
      for (const c of cols) {
        let v;
        if (c[0] === 'Date') v = label;
        else if (c[0] === 'Meal' || c[0] === 'Type') v = '';
        else if (c[0] === 'Low') { const n = list.filter(isLow).length; v = label === 'Average' ? Math.round((n / list.length) * 100) + '%' : n + '/' + list.length; }
        else { const n = fn(list.map(c[1])); v = n == null ? '–' : (c[0] === 'Drop / u' && list.some((e) => e.kind === 'corr' && lowCut(e) && dropInfo(e)) ? '≥' : '') + c[2](n); }
        tr.appendChild(el('td', null, v)); cells.push(v);
      }
      tf.appendChild(tr); text.push(cells.join('\t'));
    }
    tbl.appendChild(tf);
    scroller.appendChild(tbl);
    wrap.appendChild(scroller);
    wrap.appendChild(el('p', 'muted small', '1 h–4 h = the change during that hour (1 h = start → 1 h, 2 h = 1 h → 2 h, 3 h = 2 h → 3 h, 4 h = 3 h → 4 h), in ' + C.unitLabel() + '. Total Δ = the whole change from Start to End. Drop / u = the total drop ÷ units (corrections). >X.X in Drop / u = cut short by a low or low treatment: that’s the drop to the lowest point ÷ units, a minimum (it would have dropped further without sugar), and it counts in the Average / Median (shown as ≥). – in Drop / u = cut short by food or another dose, so it isn’t counted. – elsewhere = something else (food or a dose) happened before then. End = your glucose where the event stopped counting (@ hours after). ICR / ISF = the setting in effect then (from 📜 Settings history).' + (kinds.has('corr') && !list.some((e) => e.kind === 'corr' && dropPerUnit(e) != null) ? ' Drop / u is hidden: it needs a correction with 2+ hours before the next food or dose.' : kinds.has('corr') ? ' Drop / u is for corrections only.' : '') + ' Tap a row for its chart. Swipe sideways for more columns.'));
    copy.addEventListener('click', async () => {
      const txt = text.join('\n');
      try { await navigator.clipboard.writeText(txt); copy.textContent = '✅ Copied'; }
      catch (e) { const ta = el('textarea', 'ex-copy'); ta.value = txt; ta.readOnly = true; wrap.appendChild(ta); ta.select(); copy.textContent = 'Select all & copy below'; }
      setTimeout(() => { copy.textContent = 'Copy table'; }, 2500);
    });
    return wrap;
  }

  C.hooks.logSaved.push(() => { data = null; });
  // from a "did it help?" reminder: the right question, before vs after that change
  function focusChange (c) {
    const slotOf = (w) => { const m = /^(\d\d):/.exec(w || ''); if (!m) return 'meals'; const h = Number(m[1]); return h >= 4 && h < 11 ? 'breakfast' : h >= 11 && h < 16 ? 'lunch' : h >= 16 && h < 22 ? 'dinner' : 'meals'; };
    const n = Q0(); n.after = 'any';
    n.what = c.what === 'isf' ? 'corr' : c.what === 'ratio' ? slotOf(c.win) : 'lows';
    q = n; text = describe(n); data = null;
    const days = [7, 14, 30, 90].find((x) => x * DAY >= Date.now() - c.t) || 90;
    C.go('trends');
    if (H()) { H().setTab('explore'); H().setRange(days, 'change:' + c.t); }
  }
  // from a care visit / the clinician report: one question (breakfast, corr, night…) from a moment on, vs the same span before
  function focusVisit (t, what, until) {
    const n = Q0(); n.after = 'any';
    if (what === 'night') { n.what = 'lows'; n.when = 'night'; } else n.what = what || 'lows';
    q = n; text = describe(n); data = null;
    const end = until || (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime() + DAY; })();
    C.go('trends');
    if (H()) { H().setTab('explore'); if (H().setCustom) H().setCustom(t, end, 'change:' + t); }
  }
  window.CGMHubExplore = { render, events, summarize, filter, focusChange, focusVisit, ask, parse, describe, select };
})();
