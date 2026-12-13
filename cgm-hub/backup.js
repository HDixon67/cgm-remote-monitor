/* Glyco Quest: back up and restore what the app keeps on this phone
   (settings, your numbers, pets and progress, favourites, reminders...).
   Logs and readings are not in it: they're already safe in Nightscout. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CGMHubBackup = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const FORMAT = 'glyco-quest-backup';
  const VERSION = 1;
  // downloaded again from Nightscout, so not worth the space
  const SKIP = new Set(['gq.ents.v1', 'gq.trs.v1']);

  function keysOf (store) {
    const out = [];
    for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k != null) out.push(k); }
    return out.sort();
  }
  // store: anything shaped like localStorage
  function makeBackup (store, now) {
    const data = {};
    for (const k of keysOf(store)) if (!SKIP.has(k)) data[k] = store.getItem(k);
    return { format: FORMAT, version: VERSION, made: new Date(now).toISOString(), count: Object.keys(data).length, data };
  }
  function toText (backup) { return JSON.stringify(backup); }

  // returns { ok: true, backup } or { ok: false, error }
  function parseBackup (text) {
    let x;
    try { x = JSON.parse(String(text || '').trim()); } catch (e) { return { ok: false, error: 'That isn’t a Glyco Quest backup (it couldn’t be read). Paste the whole thing, from { to }.' }; }
    if (!x || x.format !== FORMAT || !x.data || typeof x.data !== 'object' || Array.isArray(x.data)) return { ok: false, error: 'That isn’t a Glyco Quest backup.' };
    if (!(x.version >= 1)) return { ok: false, error: 'That backup is missing its version.' };
    if (x.version > VERSION) return { ok: false, error: 'That backup is from a newer version of Glyco Quest. Update the app first.' };
    for (const [k, v] of Object.entries(x.data)) if (typeof k !== 'string' || typeof v !== 'string') return { ok: false, error: 'That backup is damaged.' };
    return { ok: true, backup: x };
  }

  // writes every saved item back; items the backup doesn't have are left alone
  function applyBackup (store, backup) {
    let n = 0;
    for (const [k, v] of Object.entries(backup.data)) { if (SKIP.has(k)) continue; store.setItem(k, v); n++; }
    return n;
  }

  // a short human summary: "Made 13 Dec 2026, 10:42 · 24 items · includes your settings and pets"
  function describe (backup) {
    const d = new Date(backup.made);
    const when = isNaN(d) ? 'unknown date' : d.toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    const has = [];
    if (backup.data['cgmhub.settings.v1']) has.push('settings');
    if (backup.data['cgmhub.game.v1']) has.push('pets and progress');
    return 'Made ' + when + ' · ' + Object.keys(backup.data).length + ' items' + (has.length ? ' · includes your ' + has.join(' and ') : '');
  }

  // ---------- Settings screen (browser only) ----------
  function wire () {
    if (typeof document === 'undefined') return;
    const $ = (id) => document.getElementById(id);
    const make = $('bk-make');
    if (!make) return;
    const msg = (id, text, kind) => { const el = $(id); el.textContent = text; el.className = 'notice ' + (kind || ''); el.hidden = !text; };
    let text = '';
    make.addEventListener('click', () => {
      const b = makeBackup(localStorage, Date.now());
      text = toText(b);
      $('bk-out').value = text;
      $('bk-made').hidden = false;
      msg('bk-msg', '✅ Backup ready. ' + describe(b) + '. Copy it or save it as a file, then keep it somewhere private (it has your Nightscout token).', 'ok');
    });
    $('bk-copy').addEventListener('click', async () => {
      const box = $('bk-out');
      try { await navigator.clipboard.writeText(box.value); msg('bk-msg', '📋 Copied. Paste it somewhere private, like a note only you can see.', 'ok'); } catch (e) {
        box.focus(); box.select();
        msg('bk-msg', 'Couldn’t copy by itself. The backup is selected: long-press it and tap Copy.', 'warn');
      }
    });
    $('bk-file').addEventListener('click', () => {
      const day = new Date().toISOString().slice(0, 10);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([$('bk-out').value], { type: 'application/json' }));
      a.download = 'glyco-quest-backup-' + day + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      msg('bk-msg', 'If no file appeared (the Android app can’t always save files), use 📋 Copy instead.', '');
    });
    $('bk-pick').addEventListener('change', async (ev) => {
      const f = ev.target.files && ev.target.files[0];
      if (!f) return;
      $('bk-in').value = await f.text();
      ev.target.value = '';
      check();
    });
    let parsed = null;
    function check () {
      const v = $('bk-in').value;
      parsed = v.trim() ? parseBackup(v) : null;
      $('bk-restore').disabled = !(parsed && parsed.ok);
      if (!parsed) msg('bk-rmsg', '', '');
      else if (!parsed.ok) msg('bk-rmsg', '⛔ ' + parsed.error, 'danger');
      else msg('bk-rmsg', describe(parsed.backup) + '.', 'ok');
    }
    $('bk-in').addEventListener('input', check);
    $('bk-restore').addEventListener('click', () => {
      if (!parsed || !parsed.ok) return;
      if (!window.confirm('Restore this backup? It replaces the settings, pets and progress on this phone with the ones in the backup. Your logs in Nightscout are not changed.')) return;
      try { applyBackup(localStorage, parsed.backup); } catch (e) { msg('bk-rmsg', '⛔ Couldn’t save it on this phone: ' + (e.message || e), 'danger'); return; }
      msg('bk-rmsg', '✅ Restored. Reloading…', 'ok');
      setTimeout(() => location.reload(), 800);
    });
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
  }

  return { FORMAT, VERSION, SKIP, makeBackup, toText, parseBackup, applyBackup, describe };
});
