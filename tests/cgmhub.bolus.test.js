'use strict';
/* Glyco Quest bolus calculator: characterization tests (Phase 1).
 *
 * These tests pin how cgm-hub/bolus.js behaves today. They do not change it.
 * Anything marked "KNOWN ISSUE" is current behavior that may be wrong; it is pinned so a fix
 * is a deliberate, visible change, never a silent one.
 *
 * Runs offline, no network, no browser. Run on its own with:
 *   npx mocha tests/cgmhub.bolus.test.js
 */
const assert = require('assert');
const B = require('../cgm-hub/bolus.js');

const MIN = 60000, HOUR = 60 * MIN;
// local time, so schedule tests behave the same in any time zone
const at = (h, m) => new Date(2026, 11, 12, h, m || 0).getTime();
const NOON = at(12, 0);
const ZERO = { iob: 0, iobCarb: 0, iobCorr: 0 };

// settings in mmol/L with one value all day (override what a test needs)
function mmolS (o) {
  return Object.assign({ units: 'mmol', round: 0.5, low: 4.0, dia: 4, carbsHr: 30, confirmed: true,
    sched: { ratio: [{ t: '00:00', v: 10 }], isf: [{ t: '00:00', v: 2 }], target: [{ t: '00:00', v: 6 }] } }, o);
}
function mgS (o) {
  return Object.assign({ units: 'mgdl', round: 0.5, low: 72, dia: 4, carbsHr: 30, confirmed: true,
    sched: { ratio: [{ t: '00:00', v: 10 }], isf: [{ t: '00:00', v: 36 }], target: [{ t: '00:00', v: 108 }] } }, o);
}
const calc = (bg, carbs, ob, S, now) => B.bolusCalc(bg, carbs, ob || ZERO, S || mmolS(), now || NOON);
const near = (a, b, eps) => Math.abs(a - b) <= (eps || 1e-9);

// ---------- an independent reference, written from the rules (no app code) ----------
// food = carbs / ratio
// correction raw = (bg - target) / isf
//   bg above target, raw <= food IOB        -> rule 1: correction = -correction IOB
//   bg above target, raw >  food IOB        -> rule 2: correction = raw - all IOB
//   bg at or below target                   -> rule 3: correction = raw - correction IOB
//   no glucose                              -> correction = 0
// total = food + correction; shown = 0 if total <= 0, else floor(total / step) * step
function reference (bg, carbs, ob, ratio, isf, target, step) {
  const food = carbs > 0 ? carbs / ratio : 0;
  let corr = 0, rule = 0;
  if (bg != null && !Number.isNaN(bg)) {
    const raw = (bg - target) / isf;
    if (bg > target) {
      if (raw <= ob.iobCarb) { corr = -ob.iobCorr; rule = 1; } else { corr = raw - ob.iob; rule = 2; }
    } else { corr = raw - ob.iobCorr; rule = 3; }
  }
  const total = food + corr;
  const n = total <= 0 ? 0 : Math.floor(total / step + 1e-9); // tiny epsilon: 0.3 / 0.1 is 2.9999999999999996 in floating point
  return { total, units: n * step, rule };
}

// a small seeded random generator (no new dependencies), the same numbers every run
function rng (seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

describe('Glyco Quest bolus calculator (bolus.js)', function () {
  describe('hand-checked vectors', function () {
    it('1) food only: 60 g at 1:10 with no glucose = 6.0u', function () {
      // 60 / 10 = 6.0; no glucose -> correction 0; 6.0 / 0.5 = 12 steps -> 6.0
      const r = calc(null, 60);
      assert.strictEqual(r.total, 6); assert.strictEqual(r.shown, 6);
      assert.ok(r.steps.some((s) => s.text === 'No glucose entered → correction = 0'));
    });
    it('2) correction only: bg 12.0, target 6.0, ISF 2.0 = 3.0u', function () {
      // (12 - 6) / 2 = 3.0; no IOB -> rule 2: 3.0 - 0 = 3.0
      const r = calc(12, 0);
      assert.strictEqual(r.total, 3); assert.strictEqual(r.shown, 3);
      assert.ok(r.steps.some((s) => s.why === 'Diabetes:M rule 2'));
    });
    it('3) food plus correction: 45 g, 1:10, bg 10, target 6, ISF 2 = 6.5u', function () {
      // food 45 / 10 = 4.5; correction (10 - 6) / 2 = 2.0; 4.5 + 2.0 = 6.5
      const r = calc(10, 45);
      assert.strictEqual(r.total, 6.5); assert.strictEqual(r.shown, 6.5);
    });
    it('4) below target lowers the food dose: 30 g, bg 4.5 -> 2.25 raw, 2.0 shown at 0.5u steps', function () {
      // food 30 / 10 = 3.0; correction (4.5 - 6) / 2 = -0.75 (rule 3, no IOB); 3.0 - 0.75 = 2.25
      // 2.25 / 0.5 = 4.5 -> floor 4 -> 2.0
      const r = calc(4.5, 30);
      assert.strictEqual(r.total, 2.25); assert.strictEqual(r.shown, 2);
      assert.ok(r.steps.some((s) => s.why === 'Diabetes:M rule 3: lowers the food dose'));
    });
    it('5) rule 1: above target, but food IOB already covers the correction', function () {
      // bg 9 -> raw (9 - 6) / 2 = 1.5; food IOB 2.5 >= 1.5 -> correction = -correction IOB = -0.5
      // food 20 / 10 = 2.0; total 2.0 - 0.5 = 1.5 -> 1.5
      const r = calc(9, 20, { iob: 3, iobCarb: 2.5, iobCorr: 0.5 });
      assert.strictEqual(r.total, 1.5); assert.strictEqual(r.shown, 1.5);
      assert.ok(r.steps.some((s) => s.why === 'Diabetes:M rule 1'));
    });
    it('5b) rule 1 edge: raw exactly equal to food IOB still counts as covered', function () {
      // bg 8 -> raw 1.0 = food IOB 1.0 -> rule 1 -> correction = -0.25; food 1.0; total 0.75 -> 0.5
      const r = calc(8, 10, { iob: 1.25, iobCarb: 1, iobCorr: 0.25 });
      assert.ok(r.steps.some((s) => s.why === 'Diabetes:M rule 1'));
      assert.strictEqual(r.total, 0.75); assert.strictEqual(r.shown, 0.5);
    });
    it('6) rule 2: above target and more than food IOB covers', function () {
      // bg 12 -> raw 3.0 > food IOB 1.0 -> correction = 3.0 - all IOB 1.5 = 1.5; no carbs -> 1.5
      const r = calc(12, 0, { iob: 1.5, iobCarb: 1, iobCorr: 0.5 });
      assert.strictEqual(r.total, 1.5); assert.strictEqual(r.shown, 1.5);
      assert.ok(r.steps.some((s) => s.why === 'Diabetes:M rule 2'));
    });
    it('7) rule 3: at or below target with correction IOB', function () {
      // bg 5 -> raw (5 - 6) / 2 = -0.5; correction = -0.5 - correction IOB 1.0 = -1.5
      // food 40 / 10 = 4.0; total 4.0 - 1.5 = 2.5 -> 2.5
      const r = calc(5, 40, { iob: 1, iobCarb: 0, iobCorr: 1 });
      assert.strictEqual(r.total, 2.5); assert.strictEqual(r.shown, 2.5);
      // exactly at target is rule 3 too: raw 0 - 1.0 = -1.0; 4.0 - 1.0 = 3.0
      const r2 = calc(6, 40, { iob: 1, iobCarb: 0, iobCorr: 1 });
      assert.ok(r2.steps.some((s) => s.why === 'Diabetes:M rule 3: lowers the food dose'));
      assert.strictEqual(r2.total, 3);
    });
    it('8) IOB larger than the whole dose: total negative, shown 0, and the note says so', function () {
      // bg 14 -> raw 4.0 > food IOB 1.0 -> rule 2: 4.0 - 6.0 = -2.0; no carbs; total -2.0 -> 0
      const r = calc(14, 0, { iob: 6, iobCarb: 1, iobCorr: 5 });
      assert.strictEqual(r.total, -2); assert.strictEqual(r.shown, 0);
      assert.strictEqual(B.doseNote(r, false), 'The math came out below zero, so the suggestion is 0u.');
      assert.ok(/rounded down to 0u/.test(r.steps[r.steps.length - 1].text));
      // and the other two notes
      assert.strictEqual(B.doseNote({ total: 2.25 }, false), 'Exact: 2.25u');
      assert.strictEqual(B.doseNote({ total: 2.25 }, true), 'Treat the low first.');
    });
    it('9) rounding is always DOWN: 2.49 -> 2.0 and 2.5 -> 2.5 at 0.5u, 1u steps, never up', function () {
      // carbs / 10 gives the total directly
      assert.strictEqual(calc(null, 24.9).shown, 2); // 2.49 / 0.5 = 4.98 -> 4 -> 2.0
      assert.strictEqual(calc(null, 25).shown, 2.5); // 2.5 / 0.5 = 5 -> 2.5
      assert.strictEqual(calc(null, 29.9, null, mmolS({ round: 1 })).shown, 2); // 2.99 -> 2
      assert.strictEqual(calc(null, 30, null, mmolS({ round: 1 })).shown, 3);
      assert.strictEqual(calc(null, 0.1, null, mmolS({ round: 0.5 })).shown, 0); // 0.01 -> 0
      // a missing step setting means 0.5u steps
      assert.strictEqual(calc(null, 24.9, null, mmolS({ round: '' })).shown, 2);
    });
    it('9b) 0.1u steps: 0.3 stays 0.3 (the floating point case), 0.39 -> 0.3', function () {
      // 3 / 10 = 0.3; 0.3 / 0.1 = 2.9999999999999996 in floating point; the epsilon keeps it at 3 steps
      const r = calc(null, 3, null, mmolS({ round: 0.1 }));
      assert.ok(near(r.shown, 0.3)); assert.ok(r.shown >= 0.3 - 1e-9);
      assert.ok(near(calc(null, 3.9, null, mmolS({ round: 0.1 })).shown, 0.3));
    });
    it('9c) KNOWN ISSUE: at 0.1u steps the number carries floating point junk (0.30000000000000004)', function () {
      // 3 steps * 0.1 = 0.30000000000000004. The calculator and the dose box show String(shown),
      // so the screen can show "0.30000000000000004". Pinned here; fixing it is a behavior change.
      assert.strictEqual(String(calc(null, 3, null, mmolS({ round: 0.1 })).shown), '0.30000000000000004');
      assert.strictEqual(String(calc(null, 7, null, mmolS({ round: 0.1 })).shown), '0.7000000000000001');
    });
    it('10) low glucose: below the low line gives 0 even with carbs', function () {
      // low line 4.0; bg 3.9 -> isLow -> 0, whatever the math says
      const r = B.calcFor({ carbs: 60, bgUser: 3.9, S: mmolS(), treatments: [], entries: [], now: NOON });
      assert.strictEqual(r.isLow, true); assert.strictEqual(r.shown, 0);
      assert.ok(r.total > 0); // the math still runs (60 / 10 + (3.9 - 6) / 2 = 4.95)
    });
    it('10b) exactly AT the low line is not low today: the dose is worked out as usual', function () {
      // documented current behavior: the check is "below", so 4.0 with a 4.0 low line is not low
      // 60 / 10 = 6.0; (4.0 - 6) / 2 = -1.0 (rule 3); 6.0 - 1.0 = 5.0
      const r = B.calcFor({ carbs: 60, bgUser: 4.0, S: mmolS(), treatments: [], entries: [], now: NOON });
      assert.strictEqual(r.isLow, false); assert.strictEqual(r.shown, 5);
      const m = B.calcFor({ carbs: 60, bgUser: 72, S: mgS(), treatments: [], entries: [], now: NOON });
      assert.strictEqual(m.isLow, false);
    });
    it('11) glucose missing, NaN or empty uses a fresh CGM reading, else no correction', function () {
      const S = mmolS();
      const cgm = [{ t: NOON - 4 * MIN, mg: 180 }]; // 10.0 mmol/L, 4 min old
      for (const bg of [null, undefined, NaN, '']) {
        const r = B.calcFor({ carbs: 0, bgUser: bg, S, treatments: [], entries: cgm, now: NOON });
        assert.strictEqual(r.bg, 10); assert.strictEqual(r.bgSrc, 'cgm'); assert.strictEqual(r.bgAge, 4 * MIN);
        assert.strictEqual(r.shown, 2); // (10 - 6) / 2 = 2.0
        const none = B.calcFor({ carbs: 30, bgUser: bg, S, treatments: [], entries: [], now: NOON });
        assert.strictEqual(none.bg, null); assert.strictEqual(none.bgSrc, 'none'); assert.strictEqual(none.shown, 3);
      }
    });
    it('11b) a CGM reading exactly 10 minutes old is used, older than 10 minutes is not', function () {
      const S = mmolS();
      const ten = B.calcFor({ carbs: 0, bgUser: null, S, treatments: [], entries: [{ t: NOON - 10 * MIN, mg: 180 }], now: NOON });
      assert.strictEqual(ten.bgSrc, 'cgm'); assert.strictEqual(ten.bg, 10);
      const old = B.calcFor({ carbs: 0, bgUser: null, S, treatments: [], entries: [{ t: NOON - 10 * MIN - 1, mg: 180 }], now: NOON });
      assert.strictEqual(old.bgSrc, 'none'); assert.strictEqual(old.bg, null); assert.strictEqual(old.shown, 0);
    });
    it('11c) a typed glucose wins over the CGM', function () {
      const r = B.calcFor({ carbs: 0, bgUser: 12, S: mmolS(), treatments: [], entries: [{ t: NOON - MIN, mg: 180 }], now: NOON });
      assert.strictEqual(r.bg, 12); assert.strictEqual(r.bgSrc, 'typed'); assert.strictEqual(r.shown, 3);
    });
    it('11d) KNOWN ISSUE: typed text that is not a number quietly falls back to the CGM (or to no correction)', function () {
      // calcFor treats NaN like "nothing typed". The Calculator screen passes Number('abc') = NaN to bolusCalc,
      // which says "No glucose entered" instead of blocking. Phase 2 (input sanity) should block this.
      const r = calc(Number('abc'), 30);
      assert.strictEqual(r.shown, 3);
      assert.ok(r.steps.some((s) => s.text === 'No glucose entered → correction = 0'));
    });
    it('12) any missing setting, or numbers not confirmed: not ready and no dose', function () {
      const cases = [
        [{ sched: { ratio: [], isf: [{ t: '00:00', v: 2 }], target: [{ t: '00:00', v: 6 }] } }, 'carb ratio'],
        [{ sched: { ratio: [{ t: '00:00', v: 10 }], isf: [], target: [{ t: '00:00', v: 6 }] } }, 'sensitivity'],
        [{ sched: { ratio: [{ t: '00:00', v: 10 }], isf: [{ t: '00:00', v: 2 }], target: [] } }, 'target'],
        [{ sched: { ratio: [{ t: '00:00', v: 0 }], isf: [{ t: '00:00', v: 2 }], target: [{ t: '00:00', v: 6 }] } }, 'carb ratio'],
        [{ sched: { ratio: [{ t: '00:00', v: 10 }], isf: [{ t: '00:00', v: -2 }], target: [{ t: '00:00', v: 6 }] } }, 'sensitivity'],
        [{ sched: { ratio: [{ t: '00:00', v: 10 }, { t: '12:00', v: null }], isf: [{ t: '00:00', v: 2 }], target: [{ t: '00:00', v: 6 }] } }, 'carb ratio'],
        [{ sched: { ratio: [{ t: '00:00', v: 'abc' }], isf: [{ t: '00:00', v: 2 }], target: [{ t: '00:00', v: 6 }] } }, 'carb ratio'],
        [{ confirmed: false }, 'the “I’ve checked these numbers” box'],
        [{ sched: undefined }, 'carb ratio'],
      ];
      for (const [o, want] of cases) {
        const S = mmolS(o);
        assert.ok(B.calcReady(S).includes(want), JSON.stringify(o));
        const r = B.calcFor({ carbs: 60, bgUser: 10, S, treatments: [], entries: [], now: NOON });
        assert.strictEqual(r.ready, false);
        assert.ok(!('shown' in r) && !('total' in r), 'no number when not ready');
      }
      assert.deepStrictEqual(B.calcReady(mmolS()), []);
      assert.deepStrictEqual(B.calcReady({}), ['carb ratio', 'sensitivity', 'target', 'the “I’ve checked these numbers” box']);
    });
    it('12b) older single-value settings (ratio / isf / target, no schedule) still work', function () {
      const S = { units: 'mmol', round: 0.5, low: 4, confirmed: true, ratio: 10, isf: 2, target: 6 };
      assert.deepStrictEqual(B.calcReady(S), []);
      assert.strictEqual(calc(10, 45, null, S).shown, 6.5);
    });
    it('13) unit invariance: mmol/L and the same numbers in mg/dL give the same dose', function () {
      // ISF 2.0 mmol = 36 mg/dL, target 6.0 = 108, bg 10.0 = 180
      for (const [bg, carbs] of [[10, 45], [4.5, 30], [12, 0], [6, 20], [15.3, 72]]) {
        const a = B.calcFor({ carbs, bgUser: bg, S: mmolS(), treatments: [], entries: [], now: NOON });
        const b = B.calcFor({ carbs, bgUser: Math.round(bg * 18 * 1000) / 1000, S: mgS(), treatments: [], entries: [], now: NOON });
        assert.strictEqual(a.shown, b.shown, bg + ' / ' + carbs);
        assert.ok(near(a.total, b.total));
        assert.strictEqual(a.isLow, b.isLow);
      }
      // low line in each unit: 3.9 mmol = 70.2 mg/dL is low against 4.0 / 72
      assert.strictEqual(B.calcFor({ carbs: 30, bgUser: 70, S: mgS(), treatments: [], entries: [], now: NOON }).isLow, true);
    });
    it('13b) a CGM reading is rounded to what the screen shows (0.1 mmol/L, whole mg/dL) before the math', function () {
      // 185 mg/dL = 10.277 mmol/L, shown as 10.3 -> (10.3 - 6) / 2 = 2.15 -> 2.0
      const r = B.calcFor({ carbs: 0, bgUser: null, S: mmolS(), treatments: [], entries: [{ t: NOON, mg: 185 }], now: NOON });
      assert.strictEqual(r.bg, 10.3); assert.ok(near(r.total, 2.15)); assert.strictEqual(r.shown, 2);
      const m = B.calcFor({ carbs: 0, bgUser: null, S: mgS(), treatments: [], entries: [{ t: NOON, mg: 185.4 }], now: NOON });
      assert.strictEqual(m.bg, 185);
    });
    it('14) time-varying schedules: segment edges and exact boundaries', function () {
      const S = mmolS({ sched: {
        ratio: [{ t: '00:00', v: 10 }, { t: '06:00', v: 8 }, { t: '22:00', v: 12 }],
        isf: [{ t: '00:00', v: 2 }], target: [{ t: '00:00', v: 6 }] } });
      const ratioAt = (h, m) => B.valueAt(S, 'ratio', new Date(at(h, m))).v;
      assert.strictEqual(ratioAt(0, 0), 10);
      assert.strictEqual(ratioAt(5, 59), 10);
      assert.strictEqual(ratioAt(6, 0), 8); // exactly at a boundary: the new value starts
      assert.strictEqual(ratioAt(21, 59), 8);
      assert.strictEqual(ratioAt(22, 0), 12);
      assert.strictEqual(ratioAt(23, 59), 12);
      // and the dose uses the value for "now": 48 g at 06:00 = 48 / 8 = 6.0; at 05:59 = 4.8 -> 4.5
      assert.strictEqual(calc(null, 48, null, S, at(6, 0)).shown, 6);
      assert.strictEqual(calc(null, 48, null, S, at(5, 59)).shown, 4.5);
      // the step text names the setting when there is more than one
      assert.ok(/carb ratio 8 \(your .+ setting\)/.test(calc(null, 48, null, S, at(6, 0)).steps[0].text));
    });
    it('14b) overnight: a schedule that starts at 00:00 gives the 00:00 value after midnight', function () {
      const S = mmolS({ sched: { ratio: [{ t: '00:00', v: 12 }, { t: '06:00', v: 8 }, { t: '22:00', v: 12 }], isf: [{ t: '00:00', v: 2 }], target: [{ t: '00:00', v: 6 }] } });
      assert.strictEqual(B.valueAt(S, 'ratio', new Date(at(23, 30))).v, 12);
      assert.strictEqual(B.valueAt(S, 'ratio', new Date(at(0, 30))).v, 12);
      assert.strictEqual(B.valueAt(S, 'ratio', new Date(at(3, 0))).v, 12);
    });
    it('14c) KNOWN ISSUE: a schedule with no 00:00 row uses its FIRST row before that time, not the last one', function () {
      // The Settings screen always makes the first row 00:00, so this only matters for schedules saved some
      // other way. Expected (wrap past midnight): 03:00 -> 12 (the 22:00 value). Today: 8 (the 06:00 value).
      const S = mmolS({ sched: { ratio: [{ t: '06:00', v: 8 }, { t: '22:00', v: 12 }], isf: [{ t: '00:00', v: 2 }], target: [{ t: '00:00', v: 6 }] } });
      assert.strictEqual(B.valueAt(S, 'ratio', new Date(at(3, 0))).v, 8);
    });
  });

  describe('insulin on board (IOB)', function () {
    it('all of a dose is on board at 0 minutes, and none at DIA', function () {
      for (const dia of [3, 4, 5, 6]) {
        assert.strictEqual(B.iobOne(1, 0, dia), 1);
        assert.strictEqual(B.iobOne(5, 0, dia), 5);
        assert.strictEqual(B.iobOne(1, dia * 60, dia), 0);
        assert.strictEqual(B.iobOne(1, dia * 60 + 30, dia), 0);
        assert.ok(B.iobOne(1, dia * 60 - 1, dia) < 0.001);
      }
    });
    it('DIA 3, 4, 5 and 6 are the same curve stretched in time', function () {
      for (const dia of [3, 4, 5, 6]) {
        for (let m = 0; m <= 180; m += 7.5) assert.ok(near(B.iobOne(2, m * dia / 3, dia), B.iobOne(2, m, 3), 1e-9), dia + ' ' + m);
      }
      // halfway at 4 h DIA: about 0.52 of the dose is left (Nightscout curve)
      assert.ok(near(B.iobOne(1, 120, 4), B.iobOne(1, 90, 3)));
    });
    it('the curve never goes up (KNOWN ISSUE: a tiny rise in the last 2 minutes of DIA)', function () {
      // Nightscout's curve dips to about -0.00001 and comes back up to +0.00011 per unit just before DIA.
      // Harmless (onBoard drops anything under 0.01u), but pinned: rises are never more than 0.0002u per unit.
      for (const dia of [3, 4, 5, 6]) {
        let prev = Infinity, maxRise = 0;
        for (let m = 0; m <= dia * 60; m += 0.25) { const v = B.iobOne(1, m, dia); maxRise = Math.max(maxRise, v - prev); prev = v; }
        assert.ok(maxRise < 0.0002, 'dia ' + dia + ' rise ' + maxRise);
        // up to 2 minutes before DIA it is strictly non-increasing
        prev = Infinity;
        for (let m = 0; m <= (dia * 60) * 0.98; m += 0.25) { const v = B.iobOne(1, m, dia); assert.ok(v <= prev + 1e-12, 'dia ' + dia + ' at ' + m); prev = v; }
      }
    });
    it('onBoard: total IOB never goes up as time passes', function () {
      const trs = [{ t: NOON, insulin: 4, carbs: 40 }, { t: NOON + 30 * MIN, insulin: 1.5, carbs: 0 }];
      let prev = Infinity;
      for (let m = 30; m <= 6 * 60; m += 1) { const v = B.onBoard(trs, mmolS(), NOON + m * MIN).iob; assert.ok(v <= prev + 1e-12, 'at ' + m); prev = v; }
      assert.strictEqual(B.onBoard(trs, mmolS(), NOON + 5 * HOUR).iob, 0);
    });
    it('future-dated insulin is ignored', function () {
      assert.strictEqual(B.iobOne(3, -5, 4), 0);
      const ob = B.onBoard([{ t: NOON + 5 * MIN, insulin: 3, carbs: 0 }], mmolS(), NOON);
      assert.strictEqual(ob.iob, 0); assert.strictEqual(ob.items.length, 0);
    });
    it('long-acting (basal) insulin is never counted, by every keyword', function () {
      const basal = [
        { eventType: 'Basal' }, { eventType: 'Temp Basal' }, { eventType: 'basal injection' }, { eventType: 'Long-acting' }, { eventType: 'LONG' },
        { eventType: 'Correction Bolus', notes: 'lantus' }, { eventType: '', notes: 'Basaglar 16u' }, { notes: 'LEVEMIR' },
        { notes: 'tresiba' }, { notes: 'Toujeo' }, { notes: 'my basal' },
      ];
      for (const b of basal) {
        const t = Object.assign({ t: NOON - 30 * MIN, insulin: 16, carbs: 0 }, b);
        assert.strictEqual(B.isBasal(t), true, JSON.stringify(b));
        assert.strictEqual(B.onBoard([t], mmolS(), NOON).iob, 0, JSON.stringify(b));
      }
      // KNOWN ISSUE: "long" is only recognised in the event type, not in the notes. A Correction Bolus with the
      // note "long acting 16u" is counted as insulin on board today, which would lower the suggested dose.
      assert.strictEqual(B.isBasal({ t: 0, insulin: 16, eventType: 'Correction Bolus', notes: 'long acting 16u' }), false);
      for (const b of [{ eventType: 'Meal Bolus' }, { eventType: 'Correction Bolus', notes: 'pizza' }, { notes: 'humalog' }, {}]) {
        assert.strictEqual(B.isBasal(Object.assign({ t: 0, insulin: 1 }, b)), false, JSON.stringify(b));
      }
    });
    it('a bolus with carbs is food IOB; insulin alone is correction IOB', function () {
      const ob = B.onBoard([{ t: NOON - 30 * MIN, insulin: 4, carbs: 40 }, { t: NOON - 30 * MIN, insulin: 2, carbs: 0 }], mmolS(), NOON);
      const four = B.iobOne(4, 30, 4), two = B.iobOne(2, 30, 4);
      assert.ok(near(ob.iobCarb, four)); assert.ok(near(ob.iobCorr, two)); assert.ok(near(ob.iob, four + two));
    });
    it('anything older than 24 h is ignored; exactly 24 h is still read', function () {
      // 1000 g at 30 g/h: 24 h later 1000 - (1440 - 20) * 0.5 = 290 g are left (an extreme on purpose, so it shows)
      const S = mmolS();
      assert.ok(near(B.onBoard([{ t: NOON - 24 * HOUR, insulin: 0, carbs: 1000 }], S, NOON).cob, 290));
      assert.strictEqual(B.onBoard([{ t: NOON - 24 * HOUR - MIN, insulin: 0, carbs: 1000 }], S, NOON).cob, 0);
    });
    it('a missing DIA means 4 h', function () {
      const tr = [{ t: NOON - 60 * MIN, insulin: 2, carbs: 0 }];
      assert.ok(near(B.onBoard(tr, mmolS({ dia: '' }), NOON).iob, B.iobOne(2, 60, 4)));
      assert.ok(near(B.onBoard(tr, mmolS({ dia: 6 }), NOON).iob, B.iobOne(2, 60, 6)));
    });
  });

  describe('carbs on board (COB)', function () {
    it('absorbs in a straight line after a 20 minute delay', function () {
      assert.strictEqual(B.cobOne(30, 0, 30), 30);
      assert.strictEqual(B.cobOne(30, 20, 30), 30);
      assert.strictEqual(B.cobOne(30, 80, 30), 0); // 60 min * 0.5 g/min = 30 g
      assert.strictEqual(B.cobOne(30, 50, 30), 15);
      assert.strictEqual(B.cobOne(30, -10, 30), 30);
    });
    it('carbs logged up to (but not exactly) 60 minutes ahead count as COB', function () {
      // documented current behavior: the check is "more than -60 minutes", so 59 counts, 60 and 61 do not
      const S = mmolS();
      assert.strictEqual(B.onBoard([{ t: NOON + 59 * MIN, carbs: 40, insulin: 0 }], S, NOON).cob, 40);
      assert.strictEqual(B.onBoard([{ t: NOON + 60 * MIN, carbs: 40, insulin: 0 }], S, NOON).cob, 0);
      assert.strictEqual(B.onBoard([{ t: NOON + 61 * MIN, carbs: 40, insulin: 0 }], S, NOON).cob, 0);
      // a future meal bolus: the carbs count, the insulin does not yet
      const ob = B.onBoard([{ t: NOON + 15 * MIN, carbs: 40, insulin: 4 }], S, NOON);
      assert.strictEqual(ob.cob, 40); assert.strictEqual(ob.iob, 0);
    });
  });

  describe('the real module matches the reference', function () {
    this.timeout(60000);
    it('agrees on 10,000 random cases (rules, totals, rounding)', function () {
      const r = rng(20261213);
      const pick = (a) => a[Math.floor(r() * a.length)];
      for (let k = 0; k < 10000; k++) {
        const ratio = 3 + Math.round(r() * 34) / 2, isf = 0.5 + Math.round(r() * 40) / 10, target = 4.5 + Math.round(r() * 30) / 10;
        const step = pick([0.5, 1, 0.1]);
        const S = mmolS({ round: step, sched: { ratio: [{ t: '00:00', v: ratio }], isf: [{ t: '00:00', v: isf }], target: [{ t: '00:00', v: target }] } });
        const iobCarb = r() < 0.5 ? 0 : Math.round(r() * 80) / 10, iobCorr = r() < 0.5 ? 0 : Math.round(r() * 40) / 10;
        const ob = { iob: iobCarb + iobCorr, iobCarb, iobCorr };
        const bg = r() < 0.1 ? null : Math.round((2 + r() * 25) * 10) / 10;
        const carbs = r() < 0.3 ? 0 : Math.round(r() * 150);
        const got = B.bolusCalc(bg, carbs, ob, S, NOON), want = reference(bg, carbs, ob, ratio, isf, target, step);
        assert.ok(near(got.total, want.total, 1e-9), JSON.stringify({ bg, carbs, ob, ratio, isf, target }));
        assert.ok(near(got.shown, want.units, 1e-9), JSON.stringify({ bg, carbs, ob, ratio, isf, target, step, got: got.shown, want: want.units }));
        if (want.rule) assert.ok(got.steps.some((s) => s.why && s.why.startsWith('Diabetes:M rule ' + want.rule)));
      }
    });
  });

  describe('properties (10,000 seeded random cases each)', function () {
    this.timeout(120000); // tens of thousands of cases; still offline and deterministic
    const r = rng(42);
    const pick = (a) => a[Math.floor(r() * a.length)];
    function randomCase () {
      const units = r() < 0.5 ? 'mmol' : 'mgdl', f = units === 'mmol' ? 1 : 18;
      const sched = (lo, hi) => [{ t: '00:00', v: Math.round((lo + r() * (hi - lo)) * 10) / 10 }, { t: '08:00', v: Math.round((lo + r() * (hi - lo)) * 10) / 10 }, { t: '18:00', v: Math.round((lo + r() * (hi - lo)) * 10) / 10 }];
      const S = { units, round: pick([0.5, 1, 0.1, '']), low: 4 * f, dia: pick([3, 4, 5, 6]), carbsHr: 30, confirmed: true,
        sched: { ratio: sched(4, 20), isf: sched(0.8 * f, 5 * f), target: sched(5 * f, 7.5 * f) } };
      const now = at(Math.floor(r() * 24), Math.floor(r() * 60));
      const trs = [];
      for (let i = 0; i < Math.floor(r() * 5); i++) trs.push({ t: now - Math.floor(r() * 300 - 30) * MIN, insulin: Math.round(r() * 60) / 10, carbs: r() < 0.5 ? Math.round(r() * 90) : 0, eventType: pick(['Meal Bolus', 'Correction Bolus', 'Basal']), notes: '' });
      const bg = r() < 0.1 ? null : Math.round((2 + r() * 25) * f * 10) / 10;
      const carbs = r() < 0.3 ? 0 : Math.round(r() * 150);
      return { S, now, trs, bg, carbs };
    }
    const run = (c, o) => B.calcFor(Object.assign({ carbs: c.carbs, bgUser: c.bg, S: c.S, treatments: c.trs, entries: [], now: c.now }, o));

    it('the shown dose is never negative, NaN or Infinity, is a whole number of steps, and never above the math', function () {
      for (let k = 0; k < 10000; k++) {
        const c = randomCase(), x = run(c);
        const step = Number(c.S.round) || 0.5;
        assert.ok(Number.isFinite(x.shown) && x.shown >= 0, JSON.stringify(c));
        assert.ok(Math.abs(x.shown / step - Math.round(x.shown / step)) < 1e-6, 'multiple of ' + step + ': ' + x.shown);
        if (x.shown > 0) assert.ok(x.shown <= x.total + 1e-9, 'never rounds up: ' + x.shown + ' > ' + x.total);
        assert.ok(Number.isFinite(x.total));
      }
    });
    it('more carbs never lowers the dose', function () {
      for (let k = 0; k < 10000; k++) {
        const c = randomCase(), a = run(c), b = run(c, { carbs: c.carbs + 1 + Math.floor(r() * 40) });
        assert.ok(b.shown >= a.shown && b.total >= a.total - 1e-9, JSON.stringify(c));
      }
    });
    it('higher glucose never lowers the dose', function () {
      for (let k = 0; k < 10000; k++) {
        const c = randomCase(); if (c.bg == null) continue;
        const up = c.bg + (c.S.units === 'mmol' ? 0.1 + r() * 5 : 2 + r() * 90);
        const a = run(c), b = run(c, { bgUser: up });
        assert.ok(b.shown >= a.shown && b.total >= a.total - 1e-9, JSON.stringify({ c, up }));
      }
    });
    it('more insulin on board never raises the dose (food or correction IOB)', function () {
      for (let k = 0; k < 10000; k++) {
        const c = randomCase();
        const ob = B.onBoard(c.trs, c.S, c.now);
        const d = 0.1 + r() * 4;
        const more = r() < 0.5 ? { iob: ob.iob + d, iobCarb: ob.iobCarb + d, iobCorr: ob.iobCorr } : { iob: ob.iob + d, iobCarb: ob.iobCarb, iobCorr: ob.iobCorr + d };
        const a = B.bolusCalc(c.bg, c.carbs, ob, c.S, c.now), b = B.bolusCalc(c.bg, c.carbs, more, c.S, c.now);
        assert.ok(b.shown <= a.shown && b.total <= a.total + 1e-9, JSON.stringify({ c, more }));
      }
    });
  });
});
