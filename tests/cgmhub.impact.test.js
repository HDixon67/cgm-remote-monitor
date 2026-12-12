'use strict';
const assert = require('assert');
const I = require('../cgm-hub/impact.js');
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;

const icr = { _id: 'c1', t: Date.parse('2026-12-09T12:00:00'), what: 'ratio', from: '', to: '', reasons: [], raw: {
  fromVal: [{ t: '00:00', v: 12 }, { t: '06:00', v: 9 }, { t: '11:00', v: 13 }, { t: '16:00', v: 12 }],
  toVal: [{ t: '00:00', v: 14 }, { t: '06:00', v: 10 }, { t: '11:00', v: 15 }, { t: '16:00', v: 14 }] } };

describe('Glyco Quest change impact', function () {
  it('splits a carb ratio schedule into one change per time block', function () {
    const a = I.atoms(icr);
    assert.deepStrictEqual(a.map((x) => x.label), ['Overnight carb ratio 1:12 → 1:14', 'Breakfast carb ratio 1:9 → 1:10', 'Lunch carb ratio 1:13 → 1:15', 'Supper carb ratio 1:12 → 1:14']);
    assert.deepStrictEqual(a[1].block, [6, 11]);
    assert.ok(a.every((x) => I.guessAim(x) === 'dip'), 'bigger carb ratio = less insulin = taming Dip');
  });
  it('a schedule that only got tidied is not a change', function () {
    const isf = { _id: 'c2', t: 0, what: 'isf', raw: { fromVal: [{ t: '00:00', v: 4 }, { t: '22:00', v: 4 }, { t: '23:59', v: 3.5 }], toVal: [{ t: '00:00', v: 4 }] } };
    const a = I.atoms(isf);
    assert.strictEqual(a.length, 1); assert.ok(a[0].tidy);
  });
  it('long-acting and aims: less basal tames Dip, your pick wins, reasons beat the guess', function () {
    const b = I.atoms({ _id: 'c3', t: 0, what: 'basal', from: '18', to: '16', raw: { fromVal: 18, toVal: 16 } })[0];
    assert.strictEqual(b.label, 'Long-acting 18 → 16 u'); assert.strictEqual(I.aimOf(b), 'dip');
    b.change.raw.aims = { 0: 'spike' }; assert.strictEqual(I.aimOf(b), 'spike');
    const r = I.atoms({ _id: 'c4', t: 0, what: 'ratio', from: '1:10', to: '1:12', reasons: ['📈 High after meals'], raw: {} })[0];
    assert.strictEqual(I.aimOf(r), 'spike');
  });
  it('judges a breakfast carb ratio by breakfasts only', function () {
    const t0 = Date.parse('2026-12-09T00:00:00');
    const series = [], trs = [];
    for (let m = t0 - 15 * DAY; m < t0 + 10 * DAY; m += 5 * MIN) {
      const day = Math.floor((m - (t0 - 15 * DAY)) / DAY); const h = new Date(m).getHours() + new Date(m).getMinutes() / 60;
      const after = m >= t0;
      let mg = 120;
      if (h >= 8 && h < 12) { const x = h - 8; mg = after ? 120 + 40 * Math.sin(x) : 120 + 70 * Math.sin(x * 1.2) - (x > 2.5 ? 70 : 0); }
      series.push({ t: m, mg }); void day;
    }
    for (let d = -15; d < 10; d++) { trs.push({ t: t0 + d * DAY + 8 * HOUR, carbs: 45, insulin: 4, notes: 'Oatmeal' }); trs.push({ t: t0 + d * DAY + 18 * HOUR, carbs: 60, insulin: 5, notes: 'Supper' }); }
    const a = I.atoms(Object.assign({}, icr, { t: t0 }))[1];
    const o = I.outcome(a, { series, trs, low: 70, high: 180, now: t0 + 10 * DAY, isBasal: () => false, isTreat: () => false });
    assert.strictEqual(o.unit, 'meals');
    assert.strictEqual(o.before.n, 14); assert.strictEqual(o.after.n, 10); // suppers are not counted
    assert.strictEqual(o.before.dip, 1); assert.strictEqual(o.after.dip, 0);
    assert.strictEqual(o.verdict.key, 'worked');
  });
  it('says too few yet instead of guessing', function () {
    const o = { unit: 'meals', before: { n: 10, dip: 0.5, spike: 40 }, after: { n: 2, dip: 0, spike: 30 } };
    assert.strictEqual(I.judge(o, 'dip').key, 'few');
    const p = { unit: 'meals', before: { n: 10, dip: 0.5, spike: 40 }, after: { n: 8, dip: 0.2, spike: 80 } };
    const v = I.judge(p, 'dip'); assert.strictEqual(v.key, 'partly'); assert.ok(/Spike got stronger/.test(v.text));
  });
  it('a tidy-up or the same value saved again does not cut the "since" window short', function () {
    const a = { t: 0, kind: 'ratio', block: [22, 24], to: 12 };
    const tidy = { t: 7 * HOUR, kind: 'ratio', block: null, tidy: true };
    const again = { t: 8 * HOUR, kind: 'ratio', block: [20, 24], to: 12 };
    const other = { t: 9 * HOUR, kind: 'ratio', block: [11, 14], to: 8 };
    assert.strictEqual(I.untilOf(a, [a, tidy, again, other]), null);
    const real = { t: 3 * DAY, kind: 'ratio', block: [21, 24], to: 13 };
    assert.strictEqual(I.untilOf(a, [a, tidy, real]), 3 * DAY);
  });
});
