'use strict';
/* CGM Hub trend arrows worked out from the readings (ignores re-saved copies). */
const assert = require('assert');
const T = require('../cgm-hub/trend.js');

const MIN = 60000;
// newest first, like the app keeps them
const series = (pts) => pts.map(([m, mg]) => ({ t: 1e12 + m * MIN, mg })).sort((a, b) => b.t - a.t);

describe('CGM Hub trend arrows', function () {
  it('maps rates to Dexcom-style arrows', function () {
    assert.strictEqual(T.dirFor(0.5), 'Flat');
    assert.strictEqual(T.dirFor(-1.5), 'FortyFiveDown');
    assert.strictEqual(T.dirFor(2.5), 'SingleUp');
    assert.strictEqual(T.dirFor(-4), 'DoubleDown');
    assert.strictEqual(T.dirFor(null), null);
  });

  it('ignores re-saved copies that make arrows flip (xDrip+ companion mode)', function () {
    // real readings every 5 min rising 5 mg/dL (1/min) plus a stale copy 4.4 min after each
    const pts = [];
    for (let k = 0; k < 6; k++) { pts.push([k * 5, 100 + k * 5]); pts.push([k * 5 + 4.4, 100 + k * 5]); }
    const e = T.recompute(series(pts).map((x) => Object.assign(x, { dir: 'Flat' })));
    // the newest reading is a stale copy, but glucose is still rising ~1/min
    assert.ok(Math.abs(e[0].rate - 1) < 0.25, 'rate ' + e[0].rate);
    assert.notStrictEqual(e[1].dir, 'DoubleUp');
  });

  it('shows a real fast drop', function () {
    const e = T.recompute(series([[0, 200], [5, 185], [10, 170], [15, 155]]));
    assert.strictEqual(e[0].dir, 'DoubleDown');
  });

  it('keeps the uploader arrow when there is too little data', function () {
    const e = T.recompute(series([[0, 120], [2, 140]]).map((x) => Object.assign(x, { dir: 'SingleUp' })));
    assert.strictEqual(e[0].dir, 'SingleUp');
    assert.strictEqual(e[0].rate, null);
  });

  it('a truly flat line stays flat', function () {
    const e = T.recompute(series([[0, 110], [5, 110], [10, 111], [15, 110], [20, 110]]).map((x) => Object.assign(x, { dir: 'NONE' })));
    assert.strictEqual(e[0].dir, 'Flat');
  });
});
