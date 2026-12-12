'use strict';
/* CGM Hub 💬 coach: the data summary sent to Claude, and safe rendering of replies. */
const assert = require('assert');
const Co = require('../cgm-hub/coach.js');

const MIN = 60000;
const now = new Date(2026, 11, 11, 18, 0).getTime();
const fmt = (mg) => (mg / 18.0182).toFixed(1);

describe('CGM Hub coach', function () {
  const entries = [];
  for (let m = 0; m <= 26 * 60; m += 5) entries.push({ t: now - m * MIN, mg: 120 + (m % 60), dir: 'Flat' });
  entries[0].rate = -2; entries[0].dir = 'SingleDown';
  const ctx = Co.buildContext({
    now, units: 'mmol/L', fmt, entries, ob: { iob: 1.234, cob: 22.4 },
    settings: { low: 3.9, high: 10, ratio: 10, isf: 3, target: 6, dia: 4 },
    stats14: { pIn: 71.6, pLow: 2.1, pHigh: 26.3, mean: 150, lows: { count: 4 } },
    treatments: [
      { t: now - 90 * MIN, carbs: 45, insulin: 4.5, label: 'Pizza' },
      { t: now - 3 * 24 * 60 * MIN, carbs: 30, label: 'too old' },
    ],
  });

  it('includes the current reading, trend and change per 5 min', function () {
    assert.ok(/Current reading: 6\.7 mmol\/L, trend SingleDown \(-0\.6 per 5 min\), 0 min old/.test(ctx), ctx.split('\n')[1]);
  });
  it('includes on-board, settings and 14-day stats', function () {
    assert.ok(ctx.includes('insulin 1.2 u, carbs 22 g'));
    assert.ok(ctx.includes('carb ratio 1u:10g'));
    assert.ok(ctx.includes('72% in range') && ctx.includes('4 lows'));
  });
  it('samples 24 h of readings every 15 minutes, not every reading', function () {
    const n = (ctx.match(/\d\d:\d\d \d+\.\d/g) || []).length;
    assert.ok(n >= 95 && n <= 98, 'readings ' + n);
  });
  it('lists only the last 48 h of logs', function () {
    assert.ok(ctx.includes('Pizza — 45 g carbs, 4.5 u insulin'));
    assert.ok(!ctx.includes('too old'));
  });
  it('the system prompt forbids insulin doses and puts lows first', function () {
    assert.ok(/Never tell them a number of insulin units/.test(Co.SYSTEM));
    assert.ok(/treat the low first/.test(Co.SYSTEM));
  });
  it('renders replies safely: no HTML gets through, bold and bullets work', function () {
    const h = Co.renderMd('Hi <img src=x onerror=alert(1)> **there**\n- one\n- two\nDone');
    assert.ok(!h.includes('<img'));
    assert.ok(h.includes('&lt;img') && h.includes('<b>there</b>'));
    assert.ok(h.includes('<ul><li>one</li><li>two</li></ul><p>Done</p>'));
  });
});
