'use strict';
/* CGM Hub 🧾 nutrition label reader: turning OCR text into numbers, including common OCR misreads. */
const assert = require('assert');
const L = require('../cgm-hub/label.js');

describe('cgm-hub label: parse', function () {
  it('reads a restaurant nutrition page and the food name', function () {
    const p = L.parse('ELECT A LOCATION\nSWISS CHALET ORDER ONLINE\nThird Rack BBQ Back Ribs ^\nALLERGENS: Contains Egg, Milk,\nMustard, Sulphites, Wheat.\nServing Size 301 g\nCalories 630 Cals\nCholesterol 125 mg\nFat 36 g\nTrans Fat 0.4 g\nSaturated Fat 13 g\nSodium 1210 mg\nCarbohydrates 41 g\nFiber 3 g\nSugars 10 g\nProtein 37 g');
    assert.strictEqual(p.name, 'Third Rack BBQ Back Ribs');
    assert.deepStrictEqual([p.servingG, p.kcal, p.carbs, p.fiber, p.sugars, p.fat, p.protein, p.sodium], [301, 630, 41, 3, 10, 36, 37, 1210]);
    assert.deepStrictEqual(p.unsure, {});
  });
  it('reads a bilingual Canadian label (skips saturated / trans fat)', function () {
    const p = L.parse('Nutrition Facts\nValeur nutritive\nPer 1 cup (250 mL) / pour 1 tasse (250 mL)\nCalories 110 % Daily Value*\nFat / Lipides 2.5 g 3 %\nSaturated / saturés 1.5 g\n+ Trans / trans 0 g\nCarbohydrate / Glucides 12 g\nFibre / Fibres 0 g 0 %\nSugars / Sucres 12 g\nProtein / Protéines 9 g\nSodium 120 mg 5 %');
    assert.deepStrictEqual([p.servingG, p.kcal, p.fat, p.carbs, p.fiber, p.sugars, p.protein, p.sodium], [250, 110, 2.5, 12, 0, 12, 9, 120]);
  });
  it('reads a US label: value on the next line, O for 0, added sugars ignored', function () {
    const p = L.parse('Serving size 2/3 cup (55g)\nCalories 23O\nTotal Fat 8g 10%\nTotal Carbohydrate 37g 13%\nDietary Fiber 4g\nTotal Sugars 12g\nIncludes 10g Added Sugars\nProtein\n3g');
    assert.deepStrictEqual([p.servingG, p.kcal, p.fat, p.carbs, p.fiber, p.sugars, p.protein], [55, 230, 8, 37, 4, 12, 3]);
  });
  it('fixes "36 g" misread as "369" and marks it for checking', function () {
    const p = L.parse('Serving Size 301g\nCalories 630 Cals\nFat 369\nTrans Fat 049\nSodium 1210 mg\nCarbohydrates 419\nFiber 39\nSugars 10g\nProtein 379');
    assert.deepStrictEqual([p.fat, p.carbs, p.fiber, p.protein], [36, 41, 3, 37]);
    assert.ok(p.unsure.fat && p.unsure.carbs && p.unsure.protein);
  });
  it('restores a lost decimal point using the calories', function () {
    const p = L.parse('Per 1 cup (250 mL)\nCalories 110\nFat / Lipides 25g\nCarbohydrate / Glucides 12 g\nProtein 9 g');
    assert.strictEqual(p.fat, 2.5);
    assert.ok(p.unsure.fat);
  });
  it('sodium in grams becomes mg; nothing found gives an empty result', function () {
    assert.strictEqual(L.parse('Carbohydrate 18 g\nSodium 0.2 g').sodium, 200);
    const e = L.parse('a blurry photo of a cat');
    assert.deepStrictEqual(e.found, {});
  });
  it('merges two readings, keeping the sure value and flagging disagreements', function () {
    const a = L.parse('Serving size 100 g\nCalories 200\nCarbohydrate 419\nFat 5 g\nProtein 5 g');
    const b = L.parse('Serving size 100 g\nCalories 200\nCarbohydrate 41 g\nFat 6 g\nProtein 5 g');
    const m = L.merge(a, b);
    assert.strictEqual(m.carbs, 41);
    assert.ok(!m.unsure.carbs);
    assert.ok(m.unsure.fat);
  });
});
