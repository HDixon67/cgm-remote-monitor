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
    assert.strictEqual(B.pick(base({ recent: afterHigh })).img, 'spike-calm');
    const afterLow = [{ t: now, mg: 90 }, { t: now - 30 * MIN, mg: 60 }];
    assert.strictEqual(B.pick(base({ recent: afterLow })).img, 'dip-cozy');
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
    const imgs = ['dip-face', 'dip-urgent', 'dip-wave', 'dip-tamed', 'spike-face', 'spike-panic', 'spike-wave', 'spike-tamed', 'lumi', 'lumi-face', 'lumi-cheer', 'lumi-sleepy', 'lumi-alert', 'dip-dizzy', 'dip-cozy', 'spike-calm', 'spike-shock'];
    for (const i of imgs) assert.ok(fs.existsSync(path.join(__dirname, '../cgm-hub/img', i + '.webp')), i);
  });
  it('Spike knows you already corrected (no stacking)', function () {
    const h = B.pick(base({ mg: 234, dose: { mins: 25, u: 1 }, iob: 0.8 }));
    assert.strictEqual(h.state, 'high-dosed'); assert.strictEqual(h.badge, '💉 Already corrected');
    assert.ok(/zapped me/.test(h.say) && !/1u/.test(h.say), 'heads-up stays short'); assert.ok(/You gave 1u 25 min ago/.test(h.next));
    const r = B.recs(h, { iob: 0.8, dose: { mins: 25, u: 1 } });
    assert.ok(r.tips.some((t) => /Don’t stack/.test(t))); assert.ok(!r.actions.includes('calc'));
    assert.strictEqual(B.pick(base({ mg: 234, dose: { mins: 40, u: 1 }, iob: 0.6, delta5: -5 })).img, 'spike-tamed');
    // insulin used up: back to the normal high
    assert.strictEqual(B.pick(base({ mg: 234, dose: { mins: 200, u: 1 }, iob: 0 })).state, 'high');
  });
  it('shows up when you are getting close to a line', function () {
    assert.strictEqual(B.pick(base({ mg: 170, delta5: 4 })).state, 'nearhigh');
    assert.strictEqual(B.pick(base({ mg: 78, delta5: -3 })).state, 'nearlow');
    assert.notStrictEqual(B.pick(base({ mg: 170, delta5: 0, dir: 'Flat' })).state, 'nearhigh');
  });
  it('Dip knows you already treated', function () {
    const d = B.pick(base({ mg: 65, treat: { mins: 6, g: 15 } }));
    assert.strictEqual(d.state, 'low-treated');
    assert.strictEqual(B.recs(d, { treat: { mins: 6, g: 15 } }).actions[0], 'remind');
  });
  it('What now: checklist tips, never insulin units, chat prompts', function () {
    const states = [base({ mg: 234 }), base({ mg: 300 }), base({ mg: 50 }), base({ mg: 65 }), base({ mg: 170, delta5: 4 }), base({ mg: 300, dose: { mins: 30, u: 2 }, iob: 1.5 })];
    for (const d of states) {
      const p = B.pick(d); const r = B.recs(p, { iob: d.iob, dose: d.dose });
      assert.ok(r && r.tips.length >= 2, p.state);
      assert.ok(!r.tips.some((t) => /\d+(\.\d)?\s?u(nits?)?\b/.test(t)), p.state + ' gives no doses');
      assert.ok(r.actions.includes('chat'));
    }
    assert.strictEqual(B.recs(B.pick(base({ recent: steady(1) })), {}), null); // calm Lumi → tap opens the chat
    const cp = B.chatPrompts(B.pick(base({ mg: 234 })), '13.0 mmol/L');
    assert.strictEqual(cp.length, 1); assert.ok(/@Spike:/.test(cp[0].text) && /suggest_tags/.test(cp[0].text));
    assert.ok(B.recs(B.pick(base({ mg: 234, dose: { mins: 25, u: 1 }, iob: 0.8 })), {}).actions.includes('remind60'));
  });
});
