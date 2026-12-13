'use strict';
const assert = require('assert');
const B = require('../cgm-hub/backup.js');

// a tiny localStorage stand-in
function store (init) {
  const m = new Map(Object.entries(init || {}));
  return {
    get length () { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    dump: () => Object.fromEntries(m),
  };
}
const NOW = Date.UTC(2026, 11, 13, 14, 0);

describe('Glyco Quest backup and restore', function () {
  const phone = {
    'cgmhub.settings.v1': JSON.stringify({ url: 'https://ns.example', token: 'secret', units: 'mmol' }),
    'cgmhub.game.v1': JSON.stringify({ xp: 420, pets: ['lumi'] }),
    'gq.calMarks': '[1,2]',
    'gq.ents.v1': 'x'.repeat(5000),
    'gq.trs.v1': '[]',
  };

  it('keeps everything except the re-downloadable readings and logs', function () {
    const b = B.makeBackup(store(phone), NOW);
    assert.strictEqual(b.format, 'glyco-quest-backup');
    assert.strictEqual(b.version, 1);
    assert.strictEqual(b.made, '2026-12-13T14:00:00.000Z');
    assert.deepStrictEqual(Object.keys(b.data).sort(), ['cgmhub.game.v1', 'cgmhub.settings.v1', 'gq.calMarks']);
    assert.strictEqual(b.count, 3);
  });

  it('round trip: backup on one phone, restore on an empty one gives the same data', function () {
    const text = B.toText(B.makeBackup(store(phone), NOW));
    const p = B.parseBackup(text);
    assert.ok(p.ok);
    const fresh = store();
    assert.strictEqual(B.applyBackup(fresh, p.backup), 3);
    const got = fresh.dump();
    for (const k of ['cgmhub.settings.v1', 'cgmhub.game.v1', 'gq.calMarks']) assert.strictEqual(got[k], phone[k]);
    assert.ok(!('gq.ents.v1' in got));
  });

  it('restore replaces items in the backup and leaves other items alone', function () {
    const p = B.parseBackup(B.toText(B.makeBackup(store({ 'cgmhub.game.v1': 'old-is-new' }), NOW)));
    const s = store({ 'cgmhub.game.v1': 'current', 'cgmhub.obClosed': '1' });
    B.applyBackup(s, p.backup);
    assert.deepStrictEqual(s.dump(), { 'cgmhub.game.v1': 'old-is-new', 'cgmhub.obClosed': '1' });
  });

  it('never restores the skipped caches, even if a backup contains them', function () {
    const s = store();
    B.applyBackup(s, { data: { 'gq.ents.v1': 'stale', 'cgmhub.settings.v1': '{}' } });
    assert.deepStrictEqual(s.dump(), { 'cgmhub.settings.v1': '{}' });
  });

  it('rejects things that are not a backup, with a plain message', function () {
    for (const bad of ['', 'hello', '{}', '[]', '{"format":"other","version":1,"data":{}}', '{"format":"glyco-quest-backup","data":{}}', '{"format":"glyco-quest-backup","version":1,"data":[]}']) {
      const r = B.parseBackup(bad);
      assert.strictEqual(r.ok, false, bad);
      assert.ok(/backup/i.test(r.error), r.error);
    }
  });

  it('rejects damaged values and backups from a newer app', function () {
    assert.strictEqual(B.parseBackup('{"format":"glyco-quest-backup","version":1,"data":{"a":5}}').ok, false);
    const r = B.parseBackup('{"format":"glyco-quest-backup","version":2,"data":{}}');
    assert.ok(!r.ok && /newer/.test(r.error));
  });

  it('accepts a backup with spaces or line breaks around it (pasted from a note)', function () {
    const text = '\n  ' + B.toText(B.makeBackup(store(phone), NOW)) + '  \n';
    assert.ok(B.parseBackup(text).ok);
  });

  it('describes what is in it', function () {
    const d = B.describe(B.makeBackup(store(phone), NOW));
    assert.ok(/3 items/.test(d) && /settings and pets and progress/.test(d), d);
  });
});
