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

describe('CGM Hub coach: food photo → food log', function () {
  const foods = [
    { name: 'Couscous', brand: 'Great Value', n100: { carbs: 72, protein: 12 }, units: [{ label: '1/4 cup dry', g: 45 }], unit: 0, qty: 1 },
    { name: 'couscous', brand: 'great value', n100: { carbs: 70 } }, // duplicate, skipped
    { name: 'Grandma soup', fixed: true, totalCarbs: 30 },
    { name: 'No numbers' },
  ];
  const sv = Co.savedFoodList(foods);

  it('lists saved foods once each, with ids and carbs', function () {
    assert.strictEqual(sv.text, 'F1: Couscous (Great Value), 72 g carbs/100 g\nF2: Grandma soup, fixed portion, 30 g carbs');
    assert.strictEqual(sv.byId.F1.brand, 'Great Value');
  });

  it('uses the saved food (brand + label numbers) when Claude matches it', function () {
    const { add, rows } = Co.toBasketItems({ items: [{ name: 'Couscous', saved_id: 'F1', grams: 150, carbs: 40, fiber: 2, protein: 5, fat: 1, kcal: 170 }] }, sv.byId);
    assert.strictEqual(add[0].brand, 'Great Value');
    assert.strictEqual(add[0].units[add[0].unit].g, 1);
    assert.strictEqual(add[0].qty, 150);
    assert.strictEqual(Math.round(rows[0].carbs), 108); // from the saved label, not Claude's guess
    assert.ok(rows[0].mine);
  });

  it('makes an estimate item per 100 g when nothing matches, and drops junk', function () {
    const { add, rows } = Co.toBasketItems({ items: [
      { name: 'Grilled chicken', saved_id: null, grams: 120, carbs: 0, fiber: 0, protein: 36, fat: 4, kcal: 190 },
      { name: '', saved_id: null, grams: 50, carbs: 5, fiber: 0, protein: 0, fat: 0, kcal: 20 },
      { name: 'Bad', saved_id: 'F9', grams: -3, carbs: 5, fiber: 0, protein: 0, fat: 0, kcal: 20 },
    ] }, sv.byId);
    assert.strictEqual(add.length, 1);
    assert.strictEqual(add[0].name, 'Grilled chicken (photo est.)');
    assert.strictEqual(add[0].n100.protein, 30);
    assert.strictEqual(rows[0].mine, false);
  });

  it('a fixed saved portion is added as is', function () {
    const { add } = Co.toBasketItems({ items: [{ name: 'Soup', saved_id: 'F2', grams: 300, carbs: 25, fiber: 0, protein: 0, fat: 0, kcal: 0 }] }, sv.byId);
    assert.strictEqual(add[0].fixed, true);
    assert.strictEqual(add[0].totalCarbs, 30);
  });

  it('tells Claude to match saved foods and never claim it logged anything', function () {
    assert.ok(/Match their saved foods first/.test(Co.SYSTEM));
    assert.ok(/Never say the food is logged unless they tapped Add/.test(Co.SYSTEM));
    assert.strictEqual(Co.FOOD_TOOL.strict, true);
  });
});
