/* Glyco Quest: the bolus calculator math, on its own so it can be tested.
 *
 * Nothing in here reads the app's globals. Every function gets the settings, the treatments
 * and "now" as arguments, so the same numbers come out in the browser and in the tests.
 *
 * - isBasal(): long-acting insulin is never counted as insulin on board.
 * - iobOne() / cobOne(): Nightscout's insulin curve (scaled to DIA) and a straight carb line.
 * - onBoard(): insulin on board (split into food and correction) and carbs on board.
 * - schedule helpers: which carb ratio / sensitivity / target applies at a given time.
 * - calcReady(): what is still missing before a dose can be suggested.
 * - bolusCalc(): the steps Diabetes:M shows (rules 1, 2 and 3), always rounded DOWN.
 * - calcFor(): the whole thing for a screen, including the CGM reading and the low check.
 *
 * Rule: no change to this file merges without tests (tests/cgmhub.bolus.test.js).
 */
(function () {
  'use strict';
  const MIN = 60 * 1000, HOUR = 60 * MIN;
  const MGDL_PER_MMOL = 18;
  const FRESH_MIN = 10; // a CGM reading up to this old is used for the dose

  // ---------- small helpers (the same text formatting the app used before) ----------
  const r2 = (x) => Math.round(x * 100) / 100;
  const plusMinus = (x) => (x < 0 ? '− ' + r2(-x) : '+ ' + r2(x));
  const minusOf = (x) => (x < 0 ? '+ ' + r2(-x) : '− ' + r2(x));
  const fmtClock = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };
  const isMmol = (S) => S.units === 'mmol';
  const toMg = (S, v) => (isMmol(S) ? v * MGDL_PER_MMOL : v);
  const fmtBG = (S, mg) => (mg == null || isNaN(mg) ? '--' : isMmol(S) ? (mg / MGDL_PER_MMOL).toFixed(1) : String(Math.round(mg)));

  // ---------- insulin + carbs on board (same curves Nightscout uses) ----------
  // in the notes only "long acting" counts, not "long" on its own: "after a long walk" must stay insulin on board
  const isBasal = (t) => /basal|long/i.test(t.eventType) || /basal|long[\s-]*acting|lantus|basaglar|levemir|tresiba|toujeo/i.test(t.notes);

  function iobOne (insulin, minsAgo, dia) {
    // Nightscout's bilinear-ish curve from lib/plugins/iob.js, scaled to DIA
    const m = (3.0 / dia) * minsAgo;
    const peak = 75;
    if (minsAgo < 0) return 0;
    if (m < peak) { const x1 = m / 5 + 1; return insulin * (1 - 0.001852 * x1 * x1 + 0.001852 * x1); }
    if (m < 180) { const x2 = (m - peak) / 5; return insulin * (0.001323 * x2 * x2 - 0.054233 * x2 + 0.55556); }
    return 0;
  }
  function cobOne (carbs, minsAgo, carbsHr) {
    const delay = 20;
    if (minsAgo < 0) return carbs;
    const absorbed = Math.max(0, minsAgo - delay) * (carbsHr / 60);
    return Math.max(0, carbs - absorbed);
  }
  // treatments: normalised [{t, insulin, carbs, eventType, notes}], S: settings, now: ms
  function onBoard (treatments, S, now) {
    const dia = Number(S.dia) || 4;
    const carbsHr = Number(S.carbsHr) || 30;
    let iob = 0, iobCarb = 0, iobCorr = 0, cob = 0, insLeftMs = 0, carbLeftMs = 0;
    const items = [];
    for (const t of treatments) {
      const minsAgo = (now - t.t) / MIN;
      // carbs logged up to 1 h ahead (a pre-bolus: "eating in 15 min") already count as carbs on board
      if (minsAgo > 24 * 60 || (minsAgo < 0 && !(t.carbs > 0 && minsAgo > -60))) continue;
      let i = 0, c = 0;
      if (t.insulin > 0 && !isBasal(t)) {
        i = iobOne(t.insulin, minsAgo, dia);
        if (i > 0.01) {
          iob += i;
          if (t.carbs > 0) iobCarb += i; else iobCorr += i;
          insLeftMs = Math.max(insLeftMs, dia * HOUR - (now - t.t));
        } else i = 0;
      }
      if (t.carbs > 0) {
        c = cobOne(t.carbs, minsAgo, carbsHr);
        if (c > 0.5) {
          cob += c;
          const total = (20 + t.carbs / (carbsHr / 60)) * MIN;
          carbLeftMs = Math.max(carbLeftMs, total - (now - t.t));
        } else c = 0;
      }
      if (i > 0 || c > 0) items.push({ t, iob: i, cob: c });
    }
    return { iob, iobCarb, iobCorr, cob, insLeftMs, carbLeftMs, items };
  }

  // ---------- schedules: [{t: 'HH:MM', v}] sorted by time, like the Nightscout profile ----------
  function getSched (S, kind) {
    if (S.sched && Array.isArray(S.sched[kind]) && S.sched[kind].length) return S.sched[kind];
    return S[kind] != null ? [{ t: '00:00', v: Number(S[kind]) }] : []; // older single-value settings
  }
  function schedIndexAt (list, date) {
    const hhmm = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
    let idx = 0;
    list.forEach((x, i) => { if (x.t <= hhmm) idx = i; });
    return idx;
  }
  function valueAt (S, kind, date) {
    const list = getSched(S, kind);
    if (!list.length) return null;
    const i = schedIndexAt(list, date);
    return { v: Number(list[i].v), from: list[i].t, multi: list.length > 1 };
  }

  // ---------- what is still missing before a dose can be suggested ----------
  function calcReady (S) {
    const missing = [];
    const ok = (k) => { const l = getSched(S, k); return l.length && l.every((x) => Number(x.v) > 0); };
    if (!ok('ratio')) missing.push('carb ratio');
    if (!ok('isf')) missing.push('sensitivity');
    if (!ok('target')) missing.push('target');
    if (!S.confirmed) missing.push('the “I’ve checked these numbers” box');
    return missing;
  }

  // ---------- the bolus (same steps Diabetes:M shows) ----------
  // bgUser: glucose in the user's units (or null), carbs: g, ob: onBoard() result, S: settings, now: ms
  function bolusCalc (bgUser, carbs, ob, S, now) {
    const date = new Date(now);
    const R = valueAt(S, 'ratio', date), I = valueAt(S, 'isf', date), T = valueAt(S, 'target', date);
    const ratio = R.v, isf = I.v, target = T.v;
    const steps = [];
    const fromTxt = (x) => (x.multi ? ` (your ${fmtClock(x.from)} setting)` : '');
    steps.push({ text: `Using right now: carb ratio ${ratio}${fromTxt(R)}, sensitivity ${isf}${fromTxt(I)}, target ${target}${fromTxt(T)}` });
    const IOB = ob.iob, IOBcarb = ob.iobCarb, IOBcorr = ob.iobCorr;
    steps.push({ text: `Insulin on board: ${r2(IOB)}u (${r2(IOBcarb)}u covering food + ${r2(IOBcorr)}u correction)` });
    const carbPart = carbs > 0 ? carbs / ratio : 0;
    steps.push({ text: `Food: ${carbs || 0}g ÷ ${ratio} = ${r2(carbPart)}u` });

    let corr = 0;
    if (bgUser == null || isNaN(bgUser)) {
      steps.push({ text: 'No glucose entered → correction = 0' });
    } else {
      const raw = (bgUser - target) / isf;
      steps.push({ text: `Correction: (${bgUser} − ${target}) ÷ ${isf} = ${r2(raw)}u` });
      if (bgUser > target) {
        if (raw <= IOBcarb) {
          corr = -IOBcorr;
          steps.push({ text: `Glucose is above target, but the food insulin still active (${r2(IOBcarb)}u) already covers it → correction = −${r2(IOBcorr)}u`, why: 'Diabetes:M rule 1' });
        } else {
          corr = raw - IOB;
          steps.push({ text: `Glucose is above target and more than the food insulin covers → correction = ${r2(raw)} ${minusOf(IOB)} = ${r2(corr)}u`, why: 'Diabetes:M rule 2' });
        }
      } else {
        corr = raw - IOBcorr;
        steps.push({ text: `Glucose is at or below target → correction = ${r2(raw)} ${minusOf(IOBcorr)} = ${r2(corr)}u`, why: 'Diabetes:M rule 3: lowers the food dose' });
      }
    }
    const total = carbPart + corr;
    const step = Number(S.round) || 0.5;
    // always rounded DOWN; the last Math.round only removes floating point junk (3 × 0.1 = 0.30000000000000004)
    const shown = total <= 0 ? 0 : Math.round(Math.floor(total / step + 1e-9) * step * 1000) / 1000;
    steps.push({ text: `Total: ${r2(carbPart)} ${plusMinus(corr)} = ${r2(total)}u → rounded down to ${shown}u (${step}u steps)` });
    return { total, shown, steps };
  }

  // ---------- input checks: block with a clear message, never fix silently ----------
  const BG_RANGE = { mmol: [1.1, 33.3], mgdl: [20, 600] };
  const CARB_MAX = 300; // g in one entry
  const blank = (v) => v == null || (typeof v === 'string' && v.trim() === '');
  const asNum = (v) => (typeof v === 'number' ? v : typeof v === 'string' && /^\s*-?(\d+\.?\d*|\.\d+)\s*$/.test(v) ? Number(v) : NaN);
  // bgRaw: what was typed (null / '' = nothing typed), carbsRaw: typed carbs (null / '' = 0), units: 'mmol' | 'mgdl'
  // -> { blocks: [messages: no dose until fixed], warns: [messages: dose shown, but check] }
  function checkInputs (bgRaw, carbsRaw, units) {
    const blocks = [], warns = [];
    const mmol = units === 'mmol', U = mmol ? 'mmol/L' : 'mg/dL', [lo, hi] = BG_RANGE[mmol ? 'mmol' : 'mgdl'];
    if (!blank(bgRaw)) {
      const bg = asNum(bgRaw);
      if (!Number.isFinite(bg)) blocks.push('Glucose must be a number.');
      else if (mmol && bg >= 40 && bg <= 600) blocks.push(`${bg} looks like mg/dL, but your units are mmol/L. Check the number, or your units in Settings.`);
      else if (!mmol && bg >= 1.1 && bg < 20) blocks.push(`${bg} looks like mmol/L, but your units are mg/dL. Check the number, or your units in Settings.`);
      else if (bg < lo || bg > hi) blocks.push(`Glucose ${bg} is outside ${lo} to ${hi} ${U}. Check the number.`);
      else if (!mmol && bg <= 33.3) warns.push(`${bg} mg/dL is extremely low. If you meant ${bg} mmol/L, change your units in Settings.`);
    }
    if (!blank(carbsRaw)) {
      const c = asNum(carbsRaw);
      if (!Number.isFinite(c)) blocks.push('Carbs must be a number.');
      else if (c < 0) blocks.push('Carbs can’t be negative.');
      else if (c > CARB_MAX) blocks.push(`${c} g is more than ${CARB_MAX} g, the most for one entry. Check the number, or log it in parts.`);
    }
    return { blocks, warns };
  }
  // at or below the low line counts as low: no bolus suggested
  const isLowBg = (S, bg) => bg != null && toMg(S, bg) <= toMg(S, S.low);

  // the line under the big number on the calculator screen
  function doseNote (res, isLow) {
    return isLow ? 'Treat the low first.' : res.total < 0 ? 'The math came out below zero, so the suggestion is 0u.' : 'Exact: ' + r2(res.total) + 'u';
  }

  // ---------- the calculator for a screen ----------
  // o: { carbs, bgUser (typed glucose, or null to use a fresh CGM reading), S, treatments, entries (newest first), now }
  function calcFor (o) {
    const S = o.S, now = o.now;
    const missing = calcReady(S);
    const cur = o.entries && o.entries[0];
    const fresh = !!cur && now - cur.t <= FRESH_MIN * MIN;
    let bg = o.bgUser, bgSrc = 'typed';
    // only "nothing typed" falls back to the CGM; typed text that isn't a number is blocked below
    if (blank(bg)) { bg = fresh ? Number(fmtBG(S, cur.mg)) : null; bgSrc = fresh ? 'cgm' : 'none'; }
    if (missing.length) return { ready: false, missing, bg, bgSrc };
    const chk = checkInputs(bgSrc === 'typed' ? o.bgUser : null, o.carbs, S.units);
    if (chk.blocks.length) return { ready: false, missing: [], blocked: chk.blocks, warns: chk.warns, bg: bgSrc === 'typed' ? null : bg, bgSrc };
    bg = bg == null ? null : Number(bg);
    const res = bolusCalc(bg, Number(o.carbs) || 0, onBoard(o.treatments, S, now), S, now);
    const isLow = isLowBg(S, bg);
    return { ready: true, bg, bgSrc, bgAge: fresh ? now - cur.t : null, isLow, warns: chk.warns, shown: isLow ? 0 : res.shown, total: res.total, steps: res.steps };
  }

  const api = { MGDL_PER_MMOL, FRESH_MIN, isBasal, iobOne, cobOne, onBoard, getSched, schedIndexAt, valueAt, calcReady, bolusCalc, calcFor, doseNote, checkInputs, isLowBg, BG_RANGE, CARB_MAX, r2, plusMinus, minusOf, fmtClock };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.CGMHubBolus = api;
})();
