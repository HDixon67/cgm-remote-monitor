'use strict';
/* Lumi's look_up tool: every topic turns app data into short, correct text. */
const assert = require('assert');
const Co = require('../cgm-hub/coach.js');

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const now = new Date(2026, 11, 12, 15, 0).getTime();
const base = (o) => Object.assign({ now, days: 7, fmt: (mg) => (mg / 18.016).toFixed(1), units: 'mmol/L', low: 70, high: 180 }, o);
const nuts = [
  { key: 'fiber', label: 'Fibre', unit: 'g', kind: 'min' },
  { key: 'vitD', label: 'Vitamin D', unit: 'µg', kind: 'min' },
  { key: 'sodium', label: 'Sodium', unit: 'mg', kind: 'max' },
  { key: 'carbs', label: 'Carbohydrates', unit: 'g', kind: 'ref' },
];

describe('Lumi look_up', function () {
  it('tool is strict, with every topic in its enum', function () {
    assert.strictEqual(Co.LOOKUP_TOOL.strict, true);
    assert.deepStrictEqual(Co.LOOKUP_TOOL.input_schema.properties.topic.enum, Co.TOPICS);
    assert.ok(/look_up/.test(Co.SYSTEM) && /Before saying you can\\?'t see something, look it up/.test(Co.SYSTEM));
  });
  it('nutrition: averages per day vs targets, lowest first, with food sources and over-limit', function () {
    const trs = [
      { t: now - 2 * HOUR, notes: 'Oatmeal', nutrients: { fiber: 8, vitD: 1, sodium: 1500, carbs: 50 }, raw: { foods: [{ name: 'Oats', n: { fiber: 8, vitD: 1, sodium: 1500, carbs: 50 } }] } },
      { t: now - DAY - 2 * HOUR, notes: 'Toast', nutrients: { fiber: 4, vitD: 0, sodium: 2000, carbs: 40 } },
      { t: now - 3 * HOUR, carbs: 20, notes: 'Hand typed' },
    ];
    const out = Co.lookup('nutrition', base({ trs, nuts, targets: { fiber: 25, vitD: 15, sodium: 2300 } }));
    assert.ok(/2 meals on 2 days/.test(out), out);
    const vd = out.indexOf('Vitamin D'), fb = out.indexOf('Fibre');
    assert.ok(vd > 0 && fb > vd, 'lowest % (vitamin D 3%) comes before fibre (24%)');
    assert.ok(/Fibre: 6 g\/day \(target 25, 24%\) · most from Oats, Toast/.test(out), out);
    assert.ok(/Over a limit:\n- Sodium: 1750 mg\/day \(target 2300, 76%\)/.test(out) === false, 'not over');
    assert.ok(/Carbohydrates: 45 g\/day/.test(out));
  });
  it('nutrition with no nutrient meals explains why', function () {
    assert.ok(/No meals with full nutrition info/.test(Co.lookup('nutrition', base({ trs: [{ t: now, carbs: 30 }], nuts, targets: {} }))));
  });
  it('glucose: overall and by time of day; lows are grouped', function () {
    const ents = [];
    for (let t = now - 2 * DAY; t <= now; t += 5 * MIN) ents.push({ t, mg: new Date(t).getHours() < 6 ? 60 : 120 });
    const g = Co.lookup('glucose', base({ ents, days: 2 }));
    assert.ok(/Overall \(\d+ readings, mmol\/L\)/.test(g) && /Night 00–06: in range 0%, low 100%/.test(g) && /Morning 06–12: in range 100%/.test(g), g);
    const l = Co.lookup('lows', base({ ents, days: 2 }));
    assert.ok(/^lows, last 2 days:\n2 lows below 3\.9/.test(l), l);
  });
  it('health, mood, meds, cycle, settings and visits', function () {
    const health = [{ t: now - 3 * HOUR, steps: 8200, sleepMin: 425, restingHR: 61, exerciseMin: 30, exercise: [{ title: 'Walk' }], activeKcal: 300 }];
    assert.ok(/8200 steps, slept 7h05, resting HR 61, 30 min workouts \(Walk\), 300 active kcal/.test(Co.lookup('health', base({ health }))));
    assert.ok(/No Health Connect data/.test(Co.lookup('health', base({ health: [] }))));
    const trs = [
      { t: now - HOUR, eventType: 'Mood', mood: 4, moodTags: ['tired', 'stressed'] },
      { t: now - 2 * HOUR, kind: 'med', medName: 'Vitamin D', medDose: '1000 IU' },
      { t: now - 3 * HOUR, basal: true, notes: 'Tresiba 14u', insulin: 14 },
    ];
    assert.ok(/1 check-in, average 4\.0 \/ 5/.test(Co.lookup('mood', base({ trs }))) && /tired, stressed/.test(Co.lookup('mood', base({ trs }))));
    const meds = Co.lookup('meds', base({ trs }));
    assert.ok(/Vitamin D 1000 IU/.test(meds) && /Tresiba 14u/.test(meds), meds);
    const periods = [{ t: now - 40 * DAY, kind: 'period-start' }, { t: now - 12 * DAY, kind: 'period-start' }];
    const cy = Co.lookup('cycle', base({ periods }));
    assert.ok(/cycle day 13/.test(cy) && /Cycle lengths: 28 days/.test(cy), cy);
    assert.ok(/Carb ratio: 1:10 → 1:9 \(after visit\)/.test(Co.lookup('settings_history', base({ changes: [{ t: now - DAY, notes: 'Carb ratio: 1:10 → 1:9', note: 'after visit' }] }))));
    assert.ok(/with Dr\. Lee, A1c 6\.9: Going well · changes: Breakfast ratio 1:8/.test(Co.lookup('visits', base({ visits: [{ t: now - 2 * DAY, who: ['Dr. Lee'], a1c: '6.9', summary: 'Going well', changes: ['Breakfast ratio 1:8'] }] }))));
  });
  it('meals list macros and insulin, and old items outside the window are left out', function () {
    const trs = [{ t: now - HOUR, notes: 'Couscous', carbs: 54, nutrients: { protein: 9 }, insulin: 5 }, { t: now - 10 * DAY, notes: 'Old', carbs: 10 }];
    const out = Co.lookup('meals', base({ trs }));
    assert.ok(/Couscous, 54 g carbs, 9\.0? g protein|Couscous, 54 g carbs, 9 g protein/.test(out) && /5 u insulin/.test(out) && !/Old/.test(out), out);
  });
  it('splits Spike / Dip lines into their own bubble', function () {
    const v = Co.splitVoices('@Spike:\n*"Surprise! I came anyway!"*\n@Lumi:\nAt 15.4 it is likely a rebound.');
    assert.deepStrictEqual(v.map((x) => x.who), ['Spike', 'Lumi']);
    assert.strictEqual(v[0].text, 'Surprise! I came anyway!');
    assert.deepStrictEqual(Co.splitVoices('Just Lumi here. Spike: not a block').map((x) => x.who), ['Lumi']);
    assert.ok(Co.TAG_TOOL.input_schema.properties.tags.items.enum.includes('rebound'));
  });
});
