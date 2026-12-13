/* CGM Hub: 🥴 Low. Your usual low treats as one-tap buttons (tap again for more, edit or add your own),
 * symptoms to tap, your current glucose, and a 15-minute re-check timer (the 15-15 rule).
 * Saved as a low treatment (lowTreat: true), not a snack, so meals, patterns and the Food tab
 * keep them apart. Symptoms alone (no carbs) can be logged too. */
(function () {
  'use strict';
  const C = window.CGMHubCore;
  if (!C) return;
  const { $, el, MIN } = C;
  const DEFAULTS = [
    { icon: '🍬', name: 'Jelly beans', carbs: 15, serv: '15 beans' },
    { icon: '🧃', name: 'Juice box', carbs: 15, serv: '1 small box' },
    { icon: '⚪', name: 'Glucose tabs', carbs: 16, serv: '4 tabs' },
    { icon: '🥤', name: 'Regular pop', carbs: 15, serv: '½ cup' },
    { icon: '🍯', name: 'Honey / sugar', carbs: 15, serv: '1 tbsp' },
    { icon: '🍭', name: 'Candy', carbs: 15, serv: '' },
  ];
  const treats = () => (Array.isArray(C.S.lowTreats) && C.S.lowTreats.length ? C.S.lowTreats : DEFAULTS);
  const cap = window.Capacitor;
  const Timer = cap && cap.isNativePlatform && cap.isNativePlatform() && cap.Plugins ? cap.Plugins.Timer : null;
  let pick = {}; // name → servings
  let sym = [];
  let editing = false;

  function latest () { const e = C.entries; return e && e.length && Date.now() - e[0].t < 15 * MIN ? e[0] : null; }
  function renderNow () {
    const box = $('lt-now');
    if (!box) return;
    box.textContent = '';
    const e = latest();
    if (!e) { box.appendChild(el('div', 'muted small', 'No recent CGM reading. Check with a fingerstick if you can.')); return; }
    const st = C.statusOf(e.mg);
    const big = el('div', 'lt-bg bg-' + st, C.fmtBG(e.mg) + ' ' + (C.ARROWS && C.ARROWS[e.dir] ? C.ARROWS[e.dir] : ''));
    box.appendChild(big);
    box.appendChild(el('div', 'muted small', C.unitLabel() + ' · ' + Math.round((Date.now() - e.t) / MIN) + ' min ago' + (st === 'low' ? ' · 15 g fast sugar, then re-check in 15 min' : '')));
  }
  // how each treat usually works for you (last 60 days), cached for 12 h
  const ST_KEY = 'cgmhub.treatStats.v1';
  let stats = (() => { try { return JSON.parse(localStorage.getItem(ST_KEY)) || null; } catch (e) { return null; } })();
  let statsLoading = false;
  async function loadStats () {
    if (statsLoading || (stats && Date.now() - stats.at < 12 * 3600e3)) return;
    const I = window.CGMHubInsights, Lw = window.CGMHubLows;
    if (!I || !I.loadData || !Lw) return;
    statsLoading = true;
    try {
      if (window.CGMHubCore && window.CGMHubCore.historyReady) await window.CGMHubCore.historyReady(); // the current reading first
      const d = await I.loadData(Date.now() - 60 * 864e5, Date.now());
      const r = Lw.compute(d.series, d.trs);
      stats = { at: Date.now(), list: r.treats.map((t) => ({ name: t.name, n: t.n, r30: t.r30, rb: t.bounceOf ? t.bounce / t.bounceOf : null })) };
      try { localStorage.setItem(ST_KEY, JSON.stringify(stats)); } catch (e) { /* ignore */ }
      if (!$('log-sheet').hidden) renderGrid();
    } catch (e) { /* offline: no badges */ } finally { statsLoading = false; }
  }
  function statFor (name) {
    if (!stats || !stats.list) return null;
    const k = name.toLowerCase();
    return stats.list.find((x) => x.n >= 2 && (x.name.toLowerCase() === k || x.name.toLowerCase().includes(k) || k.includes(x.name.toLowerCase())));
  }
  function badge (st) {
    const rise = st.r30 != null ? (C.mmol() ? (st.r30 >= 0 ? '+' : '−') + (Math.abs(st.r30) / C.MGDL_PER_MMOL).toFixed(1) : (st.r30 >= 0 ? '+' : '−') + Math.round(Math.abs(st.r30))) + ' at 30m' : '';
    if (st.rb != null && st.rb >= 0.4) return ['fast', '⚡ Fast · ' + Math.round(st.rb * 100) + '% rebound'];
    if (st.r30 != null && st.r30 < 20) return ['slow', '🐢 Slower · ' + rise];
    if (st.rb != null && st.rb <= 0.15) return ['ok', '● Steady' + (rise ? ' · ' + rise : ' · ' + Math.round(st.rb * 100) + '% rebound')];
    return ['ok', '● ' + (rise || 'OK')];
  }
  function renderGrid () {
    const g = $('lt-grid');
    if (!g) return;
    g.textContent = '';
    for (const t of treats()) {
      const n = pick[t.name] || 0;
      const b = el('div', 'lt-item' + (n ? ' on' : ''));
      const main = el('button', 'lt-main'); main.type = 'button';
      main.appendChild(el('span', 'lt-ic', t.icon || '🍬'));
      const tx = el('span', 'lt-tx');
      tx.appendChild(el('b', null, t.name));
      tx.appendChild(el('small', null, t.carbs + ' g' + (t.serv ? ' · ' + t.serv : '')));
      main.appendChild(tx);
      const st = statFor(t.name);
      if (st && !n) { const [k, txt] = badge(st); main.appendChild(el('span', 'lt-badge ' + k, txt)); }
      if (n) main.appendChild(el('span', 'lt-n', '×' + n));
      main.addEventListener('click', () => { if (editing) return; pick[t.name] = n + 1; render(); });
      b.appendChild(main);
      if (n && !editing) { const minus = el('button', 'lt-minus', '−'); minus.type = 'button'; minus.setAttribute('aria-label', 'One less ' + t.name); minus.addEventListener('click', () => { pick[t.name] = n - 1; if (!pick[t.name]) delete pick[t.name]; render(); }); b.appendChild(minus); }
      if (editing) { const x = el('button', 'lt-minus', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Remove ' + t.name); x.addEventListener('click', () => { C.S.lowTreats = treats().filter((y) => y !== t); C.saveSettings(); delete pick[t.name]; render(); }); b.appendChild(x); }
      g.appendChild(b);
    }
    const ed = el('button', 'link small lt-edit', editing ? 'Done editing' : '✏️ Edit list'); ed.type = 'button';
    ed.addEventListener('click', () => { editing = !editing; render(); });
    g.appendChild(ed);
  }
  function total () { return treats().reduce((s, t) => s + (pick[t.name] || 0) * t.carbs, 0); }
  function renderTotal () {
    const box = $('lt-total');
    if (!box) return;
    const g = total();
    box.textContent = g ? '🍬 ' + g + ' g fast carbs' : '';
    $('lt-save').textContent = g ? 'Log low · ' + g + ' g' : sym.length ? 'Log low (symptoms only)' : 'Log low';
  }
  function paintSym () { document.querySelectorAll('#lt-sym .chip').forEach((c) => { const on = sym.includes(c.textContent); c.classList.toggle('on', on); c.setAttribute('aria-pressed', String(on)); }); }
  function render () { renderNow(); renderGrid(); renderTotal(); paintSym(); }

  function open () {
    pick = {}; sym = []; editing = false;
    $('lt-msg').hidden = true;
    $('lt-time').value = C.toLocalInput(new Date());
    render();
    loadStats();
  }

  // symptoms
  document.querySelectorAll('#lt-sym .chip').forEach((c) => c.addEventListener('click', () => {
    const t = c.textContent;
    if (/No symptoms/.test(t)) sym = sym.includes(t) ? [] : [t];
    else { sym = sym.filter((x) => !/No symptoms/.test(x)); sym = sym.includes(t) ? sym.filter((x) => x !== t) : sym.concat([t]); }
    paintSym(); renderTotal();
  }));

  // scan a barcode: fills the form with the product's per-serving numbers and keeps its nutrients
  let scanned = null; // { code, nutrients (per serving), carbs }
  const NUT = () => window.CGMHubNutrition;
  $('lt-scan').addEventListener('click', () => {
    const F = window.CGMHubFeatures;
    if (!F || !F.openScanner) return;
    F.openScanner((item) => {
      const u = (item.units && item.units[item.unit]) || { label: '100 g', g: 100 };
      const per = NUT().scaled(item.n100 || {}, u.g);
      const carbs = Math.round((per.carbs || 0) * 10) / 10;
      scanned = { code: item.code, nutrients: per, carbs };
      $('lt-name').value = String(item.name || '').slice(0, 40);
      $('lt-carbs').value = carbs || '';
      $('lt-serv').value = u.label.replace(/^1 serving \((.*)\)$/, '$1').slice(0, 30);
      const box = $('lt-scanned');
      box.hidden = false;
      box.textContent = '✅ Scanned' + (item.brand ? ' · ' + item.brand : '') + ' · ' + carbs + ' g carbs per ' + u.label + (per.sugars != null ? ' (' + Math.round(per.sugars) + ' g sugar)' : '') + '. Its nutrients will count toward your food targets. Check the numbers, then save.';
      document.querySelector('.lt-add').open = true;
      if (!(carbs > 0)) $('lt-carbs').focus();
    });
  });

  // add your own
  $('lt-add').addEventListener('click', () => {
    const name = $('lt-name').value.trim(), carbs = Number($('lt-carbs').value), serv = $('lt-serv').value.trim();
    if (!name) { $('lt-name').focus(); return; }
    if (!(carbs > 0)) { $('lt-carbs').focus(); return; }
    const t = { icon: scanned ? '🏷️' : '🍬', name, carbs, serv };
    if (scanned) {
      // if you changed the carbs, scale the rest of the label to match
      const f = scanned.carbs > 0 ? carbs / scanned.carbs : 1;
      t.nutrients = {}; for (const k in scanned.nutrients) if (typeof scanned.nutrients[k] === 'number') t.nutrients[k] = Math.round(scanned.nutrients[k] * f * 100) / 100;
      t.code = scanned.code;
    }
    scanned = null; $('lt-scanned').hidden = true;
    C.S.lowTreats = treats().filter((x) => x.name.toLowerCase() !== name.toLowerCase()).concat([t]);
    C.saveSettings();
    $('lt-name').value = ''; $('lt-carbs').value = ''; $('lt-serv').value = '';
    pick[name] = 1;
    document.querySelector('.lt-add').open = false;
    render();
  });

  // save
  // a re-check timer: 15 min after a low treat by default; the buddy also uses it for "recheck in 1 h" after a correction
  async function recheck (mins, why) {
    mins = Number(mins) || 15;
    const label = '🩸 Re-check your glucose (Glyco Quest)';
    const said = mins >= 60 ? (mins / 60) + ' h' : mins + ' min';
    let native = false;
    if (Timer) { try { await Timer.start({ seconds: mins * 60, label }); native = true; } catch (e) { /* fall back */ } }
    if (!native) setTimeout(() => {
      try { if ('Notification' in window && Notification.permission === 'granted') new Notification('🩸 Re-check your glucose', { body: why || (said + ' since your low treatment.') }); } catch (e) { /* ignore */ }
      try { if (navigator.vibrate) navigator.vibrate([300, 150, 300]); } catch (e) { /* ignore */ }
      const tb = $('toasts'); if (tb) { const t = el('div', 'toast', '🩸 ' + said + ': time to re-check'); tb.appendChild(t); setTimeout(() => t.remove(), 6000); }
    }, mins * 60 * 1000);
    return native;
  }
  $('lt-save').addEventListener('click', async () => {
    const g = total();
    if (!g && !sym.length) { C.showMsg('lt-msg', 'Tap what you had, or at least a symptom.', 'warn'); return; }
    const when = $('lt-time').value ? new Date($('lt-time').value) : new Date();
    const items = treats().filter((t) => pick[t.name]).map((t) => ({ name: t.name, carbs: t.carbs * pick[t.name], n: pick[t.name], serv: t.serv || '' }));
    const e = latest();
    const what = items.map((i) => i.name + (i.n > 1 ? ' ×' + i.n : '')).join(' + ');
    const symTxt = sym.map((x) => x.replace(/^[^A-Za-z]+/, '').toLowerCase()).join(', ');
    const rec = {
      eventType: g ? 'Carb Correction' : 'Note', created_at: when.toISOString(), enteredBy: 'CGM Hub',
      lowTreat: true, treats: items, symptoms: sym.map((x) => x.replace(/^[^A-Za-z]+/, '')), mealGroup: 'Low treat',
      notes: 'Low' + (what ? ' treat: ' + what : '') + (symTxt ? ' · ' + symTxt : ''),
    };
    if (g) {
      rec.carbs = g;
      // nutrients for your daily targets: the scanned label, or just the sugar for the usual treats
      const nut = {};
      for (const t of treats()) {
        const n = pick[t.name]; if (!n) continue;
        const per = t.nutrients && Object.keys(t.nutrients).length ? t.nutrients : { carbs: t.carbs, sugars: t.carbs, kcal: t.carbs * 4 };
        for (const k in per) if (typeof per[k] === 'number') nut[k] = Math.round(((nut[k] || 0) + per[k] * n) * 100) / 100;
      }
      rec.nutrients = nut;
      if (nut.kcal) rec.calories = Math.round(nut.kcal);
    }
    if (e) rec.bgAtTreat = e.mg;
    $('lt-save').disabled = true;
    try {
      await C.apiPostTreatment(rec);
      let msg = '✅ Logged' + (g ? ' ' + g + ' g' : '') + '.';
      if ($('lt-timer').checked && g) msg += (await recheck()) ? ' ⏲️ 15-minute timer set in your Clock app.' : ' ⏲️ I’ll remind you in 15 min (keep Glyco Quest open).';
      C.showMsg('lt-msg', msg, 'ok');
      C.hooks.logSaved.forEach((f) => { try { f(); } catch (err) { /* ignore */ } });
      pick = {}; sym = [];
      render();
      if (C.refresh) C.refresh(false);
    } catch (err) { C.showMsg('lt-msg', err.message, 'danger'); } finally { $('lt-save').disabled = false; }
  });

  C.hooks.render.push(() => { const p = document.querySelector('[data-logpanel="lowtreat"]'); if (p && !p.hidden) renderNow(); });
  window.CGMHubLowTreat = { open, treats, recheck };
})();
