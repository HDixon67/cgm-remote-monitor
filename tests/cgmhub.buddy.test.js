'use strict';
/* Glyco Quest buddy: who talks (Spike / Dip / Lumi) and what they say. */
const assert = require('assert');
const B = require('../cgm-hub/buddy.js');

const MIN = 60000, HOUR = 60 * MIN, now = Date.UTC(2026, 11, 12, 15);
const base = (o) => Object.assign({ mg: 110, dir: 'Flat', stale: false, ageMin: 2, low: 70, high: 180, alert: null, hour: 15, recent: [], now }, o);
const steady = (hours, mg) => Array.from({ length: hours * 12 }, (_, i) => ({ t: now - i * 5 * MIN, mg: mg || 110 }));

describe('Glyco Quest buddy', function () {
  it('Dip shows up for lows, urgent below 3.0', function () {
    assert.strictEqual(B.pick(base({ mg: 65 })).img, 'dip-face');
    const u = B.pick(base({ mg: 50 }));
    assert.strictEqual(u.img, 'dip-urgent'); assert.ok(u.urgent); assert.ok(/15 g fast carbs/.test(u.text));
    assert.strictEqual(B.pick(base({ alert: { kind: 'low', mins: 20 } })).img, 'dip-wave');
  });
  it('Spike shows up for highs, panics above 13.9, and never gives units', function () {
    const h = B.pick(base({ mg: 200 }));
    assert.strictEqual(h.who, 'Spike'); assert.strictEqual(h.img, 'spike-face');
    const u = B.pick(base({ mg: 300 }));
    assert.strictEqual(u.img, 'spike-panic'); assert.ok(/ketones/.test(u.text));
    for (const p of [h, u]) assert.ok(/calculator/.test(p.text) && !/\d+(\.\d+)?\s*u(nits)?\b/i.test(p.text));
    assert.strictEqual(B.pick(base({ alert: { kind: 'high', mins: 15 } })).img, 'spike-wave');
  });
  it('lows win over everything, even a stale-looking high forecast', function () {
    assert.strictEqual(B.pick(base({ mg: 60, alert: { kind: 'high', mins: 5 } })).who, 'Dip');
  });
  it('a stale reading gets Lumi asking you to check the sensor', function () {
    const s = B.pick(base({ stale: true, ageMin: 25 }));
    assert.strictEqual(s.who, 'Lumi'); assert.ok(/25 min/.test(s.text));
  });
  it('back in range after a high or low: the villain waves bye', function () {
    const afterHigh = [{ t: now, mg: 150 }, { t: now - 20 * MIN, mg: 200 }];
    assert.strictEqual(B.pick(base({ recent: afterHigh })).img, 'spike-tamed');
    const afterLow = [{ t: now, mg: 90 }, { t: now - 30 * MIN, mg: 60 }];
    assert.strictEqual(B.pick(base({ recent: afterLow })).img, 'dip-tamed');
  });
  it('Lumi cheers a 3 h+ streak, sleeps at night, warns on fast drops', function () {
    const c = B.pick(base({ recent: steady(5) }));
    assert.strictEqual(c.img, 'lumi-cheer'); assert.ok(/^\d+ h in range/.test(c.text));
    assert.strictEqual(B.pick(base({ recent: steady(1), hour: 23 })).img, 'lumi-sleepy');
    assert.strictEqual(B.pick(base({ recent: steady(1) })).img, 'lumi');
    assert.strictEqual(B.pick(base({ dir: 'DoubleDown', recent: steady(5) })).img, 'lumi-alert');
  });
  it('every picture it can choose exists', function () {
    const fs = require('fs'), path = require('path');
    const imgs = ['dip-face', 'dip-urgent', 'dip-wave', 'dip-tamed', 'spike-face', 'spike-panic', 'spike-wave', 'spike-tamed', 'lumi', 'lumi-face', 'lumi-cheer', 'lumi-sleepy', 'lumi-alert'];
    for (const i of imgs) assert.ok(fs.existsSync(path.join(__dirname, '../cgm-hub/img', i + '.webp')), i);
  });
});
