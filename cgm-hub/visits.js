/* CGM Hub: 🩺 Care team visits. Log an appointment (who, A1c, what was said, what changed,
 * what to watch), then track it: "watch" items stay pinned on Home with a check-in date until you
 * mark them done, the next appointment counts down, and questions for next time collect in one list.
 * A visit is a Nightscout treatment { eventType: 'CGMHub Visit', ... } so it syncs between phones.
 * Setting changes (ICR / ISF / basal / target) can also be logged as a normal Setting Change, which
 * updates the calculator and gives Insights a before-vs-after point. */
(function () {
  'use strict';
  const C = window.CGMHubCore;
  if (!C) return;
  const { $, el, DAY } = C;
  const TYPE = 'CGMHub Visit';
  const WHO = ['Endocrinologist', 'Diabetes nurse / educator', 'Dietitian', 'Family doctor', 'Other'];
  const CHANGE_HINTS = [['🍞 Carb ratio', 'Carb ratio: '], ['💧 Correction (ISF)', 'Correction factor: '], ['🌙 Long-acting', 'Long-acting dose: '], ['🎯 Target', 'Target: '], ['💊 Med', 'Medication: '], ['📟 Device', 'Device / sensor: ']];
  const CHECK = [[3, '3 days'], [7, '1 week'], [14, '2 weeks'], [0, 'Next visit']];
  const uid = () => 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const fmtDay = (t) => new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const dayInput = (t) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const toast = (m) => { if (window.CGMHubHomeSheets && window.CGMHubHomeSheets.toast) window.CGMHubHomeSheets.toast(m); };

  // ---------- data ----------
  let cache = null;
  async function list (force) {
    if (C.S.demo || !C.S.url || !C.S.token) return [];
    if (cache && !force && Date.now() - cache.at < 5 * 60e3) return cache.list;
    const raw = await C.apiGet('/api/v1/treatments.json', { 'find[eventType]': TYPE, count: '100' });
    const out = raw.map((d) => ({ _id: d._id, t: Date.parse(d.created_at), raw: d, who: Array.isArray(d.who) ? d.who : [], a1c: d.a1c || '', summary: d.summary || '',
      changes: Array.isArray(d.changes) ? d.changes : [], watch: Array.isArray(d.watch) ? d.watch : [], nextVisit: d.nextVisit || '' }))
      .filter((v) => isFinite(v.t)).sort((a, b) => b.t - a.t);
    cache = { at: Date.now(), list: out };
    return out;
  }
  async function saveVisit (v) { // write back after a watch item changes
    const doc = Object.assign({}, v.raw, { watch: v.watch });
    await C.apiPutTreatment(doc);
    v.raw = doc;
  }
  const questions = () => (Array.isArray(C.S.careQs) ? C.S.careQs : []);
  function setQuestions (q) { C.S.careQs = q; C.saveSettings(); }
  function nextVisitOf (visits) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const v = visits.find((x) => x.nextVisit);
    if (!v) return null;
    const t = new Date(v.nextVisit + 'T12:00').getTime();
    return t >= today.getTime() ? t : null;
  }
  // every watch item still open, newest visit first
  function openItems (visits) {
    const out = [];
    for (const v of visits) for (const w of v.watch) if (w.status !== 'done') out.push({ v, w, due: dueAt(v, w) });
    return out;
  }
  function dueAt (v, w) {
    if (w.snooze) return w.snooze;
    if (!w.checkDays) return null; // "until next visit"
    return v.t + w.checkDays * DAY;
  }

  // ---------- the log form (＋ → 🩺 Care team visit) ----------
  const f = { who: [], changes: [], watch: [] };
  function openForm () {
    f.who = []; f.changes = []; f.watch = [{ id: uid(), text: '', checkDays: 7 }];
    const p = $('visit-panel');
    p.textContent = '';
    const when = field('Date of the visit', 'date', 'vf-when'); when.querySelector('input').value = dayInput(Date.now());
    p.appendChild(when);
    p.appendChild(el('div', 'slot-name', 'WHO DID YOU SEE?'));
    const who = el('div', 'chips');
    for (const w of WHO) {
      const c = el('button', 'chip', w); c.type = 'button';
      c.addEventListener('click', () => { f.who = f.who.includes(w) ? f.who.filter((x) => x !== w) : f.who.concat([w]); c.classList.toggle('on', f.who.includes(w)); c.setAttribute('aria-pressed', String(f.who.includes(w))); });
      who.appendChild(c);
    }
    p.appendChild(who);
    const a1c = field('A1c (%), if they told you', 'text', 'vf-a1c'); a1c.querySelector('input').inputMode = 'decimal'; a1c.querySelector('input').placeholder = 'e.g. 7.2';
    p.appendChild(a1c);
    const sum = el('label', 'field'); sum.appendChild(el('span', null, 'What did you talk about?'));
    const ta = el('textarea'); ta.id = 'vf-sum'; ta.rows = 3; ta.maxLength = 1000; ta.placeholder = 'Quick notes: what went well, what they noticed…'; sum.appendChild(ta);
    p.appendChild(sum);

    p.appendChild(el('div', 'slot-name', 'CHANGES MADE'));
    const chHints = el('div', 'chips vf-hints');
    for (const [label, pre] of CHANGE_HINTS) { const c = el('button', 'chip', label); c.type = 'button'; c.addEventListener('click', () => { f.changes.push(pre); paintChanges(true); }); chHints.appendChild(c); }
    p.appendChild(chHints);
    const ch = el('div', 'vf-list'); ch.id = 'vf-changes'; p.appendChild(ch);
    const addCh = el('button', 'link small', '＋ Add a change'); addCh.type = 'button'; addCh.addEventListener('click', () => { f.changes.push(''); paintChanges(true); });
    p.appendChild(addCh);

    p.appendChild(el('div', 'slot-name', 'UPDATE MY SETTINGS'));
    p.appendChild(el('p', 'muted small', 'Type in your new numbers. The calculator switches over on the day they start.'));
    const sBox = el('div', 'vf-set'); sBox.id = 'vf-set'; p.appendChild(sBox);
    resetSettings(); paintSettings();
    const ap = el('label', 'check vf-apply-l'); const apI = el('input'); apI.type = 'checkbox'; apI.id = 'vf-apply'; apI.checked = true;
    ap.append(apI, el('span', null, 'Apply changes to bolus calculator now (or on the day they start)'));
    p.appendChild(ap);

    p.appendChild(el('div', 'slot-name', 'THINGS TO WATCH'));
    p.appendChild(el('p', 'muted small', 'These stay pinned on Home with a check-in, until you mark them done.'));
    const wl = el('div', 'vf-list'); wl.id = 'vf-watch'; p.appendChild(wl);
    const addW = el('button', 'link small', '＋ Add something to watch'); addW.type = 'button'; addW.addEventListener('click', () => { f.watch.push({ id: uid(), text: '', checkDays: 7 }); paintWatch(true); });
    p.appendChild(addW);

    const nx = field('Next appointment (optional)', 'date', 'vf-next'); p.appendChild(nx);
    const q = el('label', 'field'); q.appendChild(el('span', null, 'Questions for next time (one per line)'));
    const qa = el('textarea'); qa.id = 'vf-qs'; qa.rows = 2; qa.maxLength = 600; qa.placeholder = 'e.g. Should I change my ratio for pizza?'; q.appendChild(qa);
    p.appendChild(q);
    const save = el('button', 'btn primary', 'Save visit'); save.type = 'button'; save.id = 'vf-save';
    save.addEventListener('click', submit);
    p.appendChild(save);
    const msg = el('div', 'notice'); msg.id = 'vf-msg'; msg.hidden = true; p.appendChild(msg);
    paintChanges(); paintWatch();
  }
  function field (label, type, id) { const l = el('label', 'field'); l.appendChild(el('span', null, label)); const i = el('input'); i.type = type; i.id = id; l.appendChild(i); return l; }
  function paintChanges (focusLast) {
    const box = $('vf-changes'); box.textContent = '';
    f.changes.forEach((txt, i) => {
      const row = el('div', 'vf-row');
      const inp = el('input'); inp.type = 'text'; inp.maxLength = 140; inp.value = txt; inp.placeholder = 'e.g. Carb ratio 1:10 → 1:9 at breakfast';
      inp.addEventListener('input', () => { f.changes[i] = inp.value; });
      const x = el('button', 'vf-x', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Remove this change'); x.addEventListener('click', () => { f.changes.splice(i, 1); paintChanges(); });
      row.append(inp, x); box.appendChild(row);
      if (focusLast && i === f.changes.length - 1) setTimeout(() => { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }, 0);
    });
  }
  function paintWatch (focusLast) {
    const box = $('vf-watch'); box.textContent = '';
    f.watch.forEach((w, i) => {
      const wrap = el('div', 'vf-watch');
      const row = el('div', 'vf-row');
      const inp = el('input'); inp.type = 'text'; inp.maxLength = 140; inp.value = w.text; inp.placeholder = 'e.g. Lows 2–3 h after lunch';
      inp.addEventListener('input', () => { w.text = inp.value; });
      const x = el('button', 'vf-x', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Remove this item'); x.addEventListener('click', () => { f.watch.splice(i, 1); paintWatch(); });
      row.append(inp, x); wrap.appendChild(row);
      const chips = el('div', 'chips vf-check'); chips.appendChild(el('span', 'muted small', 'Check in:'));
      for (const [d, t] of CHECK) {
        const c = el('button', 'chip' + (w.checkDays === d ? ' on' : ''), t); c.type = 'button'; c.setAttribute('aria-pressed', String(w.checkDays === d));
        c.addEventListener('click', () => { w.checkDays = d; paintWatch(); });
        chips.appendChild(c);
      }
      wrap.appendChild(chips); box.appendChild(wrap);
      if (focusLast && i === f.watch.length - 1) setTimeout(() => inp.focus(), 0);
    });
  }
  // ---------- settings editor: carb ratios, correction factors, long-acting ----------
  const KS = {
    ratio: { label: '🍞 Carb ratios (ICR)', unit: () => 'grams per unit (1:__)', step: '0.5', ph: 'e.g. 10' },
    isf: { label: '💧 Correction factors (ISF)', unit: () => C.unitLabel() + ' per unit', step: '0.1', ph: C.S.units === 'mmol' ? 'e.g. 2.5' : 'e.g. 45' },
    basal: { label: '🌙 Long-acting insulin' },
  };
  const ST_OPT = [['now', 'Now'], ['tomorrow', 'Tomorrow'], ['date', 'Pick a day']];
  const st = { open: {}, start: {}, day: {}, rows: {}, basal: {}, aim: {} };
  const curSched = (k) => (window.CGMHubChanges && window.CGMHubChanges.sched ? window.CGMHubChanges.sched(k) : []);
  const fmtTime = (t) => (t ? new Date('2000-01-01T' + t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
  const describe = (k, v) => {
    if (k === 'basal') return !v.u && !v.time ? 'not set' : (v.u ? r1(v.u) + ' u' : '') + (v.time ? (v.u ? ' at ' : 'at ') + fmtTime(v.time) : '');
    return window.CGMHubChanges ? window.CGMHubChanges.describe(k, v) : JSON.stringify(v);
  };
  const r1 = (v) => Math.round(Number(v) * 10) / 10;
  function resetSettings () {
    st.open = {}; st.start = { ratio: 'now', isf: 'now', basal: 'tomorrow' }; st.day = {}; st.aim = {};
    st.rows = { ratio: curSched('ratio').map((x) => ({ t: x.t, v: String(r1(x.v)) })), isf: curSched('isf').map((x) => ({ t: x.t, v: String(r1(x.v)) })) };
    for (const k of ['ratio', 'isf']) if (!st.rows[k].length) st.rows[k] = [{ t: '00:00', v: '' }];
    st.basal = { u: C.S.basalUnits ? String(r1(C.S.basalUnits)) : '', time: C.S.basalTime || '' };
  }
  const nowBasal = () => ({ u: Number(C.S.basalUnits) || 0, time: C.S.basalTime || '' });
  function nowText (k) {
    if (k === 'basal') { const b = nowBasal(); return b.u || b.time ? describe('basal', b) : 'not set'; }
    return describe(k, curSched(k));
  }
  function paintSettings () {
    const box = $('vf-set'); if (!box) return;
    box.textContent = '';
    for (const k of ['ratio', 'isf', 'basal']) {
      const sec = el('div', 'vf-set-sec' + (st.open[k] ? ' open' : ''));
      const head = el('button', 'vf-set-head'); head.type = 'button'; head.setAttribute('aria-expanded', String(!!st.open[k]));
      const mid = el('span', 'grow'); mid.appendChild(el('b', null, KS[k].label)); mid.appendChild(el('span', 'muted small vf-now', 'Now: ' + nowText(k)));
      head.append(mid, el('span', 'nl-chev', st.open[k] ? '⌄' : '›'));
      head.addEventListener('click', () => { st.open[k] = !st.open[k]; paintSettings(); });
      sec.appendChild(head);
      if (st.open[k]) sec.appendChild(k === 'basal' ? basalEditor() : schedEditor(k));
      box.appendChild(sec);
    }
  }
  function schedEditor (k) {
    const wrap = el('div', 'vf-set-body');
    wrap.appendChild(el('div', 'muted small', 'One row per time of day, in ' + KS[k].unit() + '. Each one lasts until the next row starts.'));
    st.rows[k].forEach((row, i) => {
      const r = el('div', 'sched-row');
      r.appendChild(el('span', 'from', 'From'));
      const ti = el('input'); ti.type = 'time'; ti.value = i === 0 ? '00:00' : row.t; ti.disabled = i === 0; ti.setAttribute('aria-label', 'Start time');
      ti.addEventListener('change', () => { row.t = ti.value; });
      const vi = el('input'); vi.type = 'number'; vi.step = KS[k].step; vi.inputMode = 'decimal'; vi.min = '0'; vi.value = row.v; vi.placeholder = KS[k].ph; vi.setAttribute('aria-label', (k === 'ratio' ? 'Grams per unit' : 'Drop per unit') + ' from ' + (row.t || 'this time'));
      vi.addEventListener('input', () => { row.v = vi.value; });
      const del = el('button', 'del', '✕'); del.type = 'button'; del.disabled = i === 0; del.setAttribute('aria-label', 'Remove this time');
      del.addEventListener('click', () => { st.rows[k].splice(i, 1); paintSettings(); });
      r.append(ti, vi, del); wrap.appendChild(r);
    });
    const add = el('button', 'link small', '＋ Add a time'); add.type = 'button';
    add.addEventListener('click', () => {
      const last = st.rows[k][st.rows[k].length - 1];
      const h = Math.min(23, Number((last.t || '00:00').slice(0, 2)) + 3);
      st.rows[k].push({ t: String(h).padStart(2, '0') + ':00', v: '' }); paintSettings();
      const ins = $('vf-set').querySelectorAll('.vf-set-sec.open .sched-row:last-of-type input[type=number]'); if (ins.length) ins[ins.length - 1].focus();
    });
    wrap.appendChild(add);
    wrap.appendChild(aimChips(k));
    wrap.appendChild(startChips(k));
    return wrap;
  }
  function basalEditor () {
    const wrap = el('div', 'vf-set-body');
    const row = el('div', 'vf-basal');
    const u = field('New dose (units)', 'number', 'vf-basal-u'); const ui = u.querySelector('input'); ui.step = '0.5'; ui.min = '0'; ui.inputMode = 'decimal'; ui.value = st.basal.u; ui.addEventListener('input', () => { st.basal.u = ui.value; });
    const t = field('New time', 'time', 'vf-basal-t'); const tiI = t.querySelector('input'); tiI.value = st.basal.time; tiI.addEventListener('change', () => { st.basal.time = tiI.value; });
    row.append(u, t); wrap.appendChild(row);
    wrap.appendChild(aimChips('basal'));
    wrap.appendChild(startChips('basal'));
    return wrap;
  }
  // what the change is for: taming Dip (lows), Spike (highs) or both. Left empty, Insights guesses from the direction.
  const AIMS = [['dip', '🐰 Fewer lows (Dip)'], ['spike', '⚡ Fewer highs (Spike)'], ['both', '✨ Both']];
  function aimChips (k) {
    const box = el('div', 'chips vf-start'); box.appendChild(el('span', 'muted small', 'For:'));
    for (const [v, t] of AIMS) {
      const c = el('button', 'chip' + (st.aim[k] === v ? ' on' : ''), t); c.type = 'button'; c.setAttribute('aria-pressed', String(st.aim[k] === v));
      c.addEventListener('click', () => { st.aim[k] = st.aim[k] === v ? undefined : v; paintSettings(); });
      box.appendChild(c);
    }
    return box;
  }
  function startChips (k) {
    const box = el('div', 'chips vf-start'); box.appendChild(el('span', 'muted small', 'Starts:'));
    for (const [v, t] of ST_OPT) {
      const c = el('button', 'chip' + (st.start[k] === v ? ' on' : ''), t); c.type = 'button'; c.setAttribute('aria-pressed', String(st.start[k] === v));
      c.addEventListener('click', () => { st.start[k] = v; paintSettings(); });
      box.appendChild(c);
    }
    if (st.start[k] === 'date') {
      const d = el('input'); d.type = 'date'; d.className = 'vf-start-day'; d.min = dayInput(Date.now()); d.value = st.day[k] || dayInput(Date.now() + DAY); st.day[k] = d.value;
      d.setAttribute('aria-label', 'Day it starts'); d.addEventListener('change', () => { st.day[k] = d.value; });
      box.appendChild(d);
    }
    return box;
  }
  const startDay = (k) => (st.start[k] === 'tomorrow' ? dayInput(Date.now() + DAY) : st.start[k] === 'date' ? (st.day[k] || dayInput(Date.now() + DAY)) : dayInput(Date.now()));
  // what changed, checked: { list of {kind, val, from, start} } or an error message
  function collectSettings () {
    const out = [];
    for (const k of ['ratio', 'isf']) {
      if (!st.open[k]) continue;
      const rows = st.rows[k].map((r, i) => ({ t: i === 0 ? '00:00' : r.t, v: Number(String(r.v).replace(',', '.')), raw: String(r.v).trim() })).filter((r) => r.raw !== '');
      if (!rows.length) continue;
      if (rows.some((r) => !(r.v > 0) || !r.t)) return KS[k].label + ': every row needs a time and a number above 0.';
      rows.sort((a, b) => a.t.localeCompare(b.t));
      if (rows.some((r, i) => i && r.t === rows[i - 1].t)) return KS[k].label + ': two rows start at the same time.';
      if (rows[0].t !== '00:00') return KS[k].label + ': the first row has to start at midnight.';
      const val = rows.map((r) => ({ t: r.t, v: r.v })).filter((x, i, a) => i === 0 || x.v !== a[i - 1].v);
      const before = curSched(k);
      if (JSON.stringify(before.map((x) => [x.t, Number(x.v)])) === JSON.stringify(val.map((x) => [x.t, x.v]))) continue;
      out.push({ kind: k, val, from: before, start: startDay(k), aim: st.aim[k] || '' });
    }
    if (st.open.basal) {
      const raw = String(st.basal.u).trim().replace(',', '.'); const u = raw === '' ? null : Number(raw);
      if (u != null && !(u > 0)) return 'Long-acting: the dose should be a number above 0.';
      const b = nowBasal();
      const val = { u: u != null ? u : b.u, time: st.basal.time || b.time };
      if (val.u !== b.u || val.time !== b.time) out.push({ kind: 'basal', val, from: b, start: startDay('basal'), aim: st.aim.basal || '' });
    }
    return out;
  }
  // ---------- what changed, in a few words: "Breakfast ICR 1:9 → 1:10" ----------
  const SLOT_OF_H = (h) => (h < 4 ? 'Overnight' : h < 11 ? 'Breakfast' : h < 16 ? 'Lunch' : h < 22 ? 'Dinner' : 'Evening');
  const valAt = (list, t) => { let v = list.length ? Number(list[0].v) : null; for (const x of list) if (x.t <= t) v = Number(x.v); return v; };
  const fmtV = (k, v) => (v == null ? '?' : k === 'ratio' ? '1:' + r1(v) : String(r1(v)));
  // -> { text, slots: ['Breakfast', …] }
  function diffOf (kind, from, to) {
    if (kind === 'basal') {
      const parts = [];
      if (from.u !== to.u) parts.push(r1(from.u || 0) + 'u → ' + r1(to.u) + 'u');
      if ((from.time || '') !== (to.time || '')) parts.push(from.time ? fmtTime(from.time) + ' → ' + fmtTime(to.time) : 'at ' + fmtTime(to.time));
      return { text: 'Long-acting ' + (parts.join(', ') || describe('basal', to)), slots: ['Overnight'] };
    }
    const name = kind === 'ratio' ? 'ICR' : kind === 'isf' ? 'ISF' : kind;
    from = Array.isArray(from) ? from : []; to = Array.isArray(to) ? to : [];
    if (from.length <= 1 && to.length <= 1) return { text: name + ' ' + fmtV(kind, from.length ? from[0].v : null) + ' → ' + fmtV(kind, to.length ? to[0].v : null), slots: [] };
    // compare at the middle of each part of the day, so a 00:00–11:00 block counts as breakfast
    const REP = [['Overnight', '03:00'], ['Breakfast', '08:00'], ['Lunch', '12:30'], ['Dinner', '18:00'], ['Evening', '22:30']];
    const out = REP.map(([slot, t]) => ({ slot, a: valAt(from, t), b: valAt(to, t) })).filter((x) => x.a !== x.b);
    if (!out.length) return { text: name + ' (same values, new times)', slots: [] };
    const slots = out.map((x) => x.slot);
    if (out.length >= 4 && out.every((x) => x.a === out[0].a && x.b === out[0].b)) return { text: name + ' ' + fmtV(kind, out[0].a) + ' → ' + fmtV(kind, out[0].b), slots: [] };
    // merge neighbours with the same change: "Overnight–Breakfast ICR 1:10 → 1:12"
    const merged = [];
    for (const x of out) { const l = merged[merged.length - 1]; if (l && l.a === x.a && l.b === x.b && REP.findIndex((r) => r[0] === x.slot) === l.end + 1) { l.to = x.slot; l.end++; } else merged.push(Object.assign({ to: null, end: REP.findIndex((r) => r[0] === x.slot) }, x)); }
    const txt = merged.slice(0, 2).map((x) => x.slot + (x.to ? '–' + x.to : '') + ' ' + name + ' ' + fmtV(kind, x.a) + ' → ' + fmtV(kind, x.b)).join(', ') + (merged.length > 2 ? ' +' + (merged.length - 2) + ' more' : '');
    return { text: txt, slots };
  }
  const changeLine = (x) => {
    const when = x.start === dayInput(Date.now()) ? '' : ' (from ' + fmtDay(new Date(x.start + 'T12:00')) + ')';
    return diffOf(x.kind, x.from, x.val).text + when;
  };
  // put a change into the calculator / daily insulin
  function applyOne (x) {
    if (x.kind === 'basal') { if (x.val.u) C.S.basalUnits = x.val.u; if (x.val.time) C.S.basalTime = x.val.time; else delete C.S.basalTime; }
    else C.S.sched = Object.assign({}, C.S.sched || {}, { [x.kind]: x.val });
  }
  const pending = () => (Array.isArray(C.S.pendingSet) ? C.S.pendingSet : []);
  // 📜 Settings history gets one entry per change, linked to the visit (visitId), timed when it took effect,
  // so Compare / Explore / "did it help?" all see the exact moment. The automatic logger is told it's done.
  async function logChanges (list, opts) {
    const Ch = window.CGMHubChanges;
    if (!Ch || !list.length) return;
    // tell the automatic logger first, so it doesn't log the same change a second time while these post
    if (opts.applied) { C.S.changeSnap = Ch.snapshot(); delete C.S.changeNote; C.saveSettings(); }
    for (const x of list) {
      const timeOnly = x.kind === 'basal' && x.from.u === x.val.u;
      const what = timeOnly ? 'other' : x.kind;
      const from = x.kind === 'basal' ? (timeOnly ? 'Long-acting at ' + (x.from.time ? fmtTime(x.from.time) : '?') : String(r1(x.from.u || 0))) : Ch.describe(x.kind, x.from);
      const to = x.kind === 'basal' ? (timeOnly ? 'Long-acting at ' + fmtTime(x.val.time) : String(r1(x.val.u))) : Ch.describe(x.kind, x.val);
      const at = opts.at || Date.now();
      const rec = { eventType: Ch.TYPE, created_at: new Date(at).toISOString(), enteredBy: 'CGM Hub', what, from, to,
        fromVal: x.kind === 'basal' ? (timeOnly ? x.from.time || '' : x.from.u) : x.from, toVal: x.kind === 'basal' ? (timeOnly ? x.val.time : x.val.u) : x.val,
        window: '', reasons: ['Care team visit'], note: (x.who || 'Care team') + ' visit' + (x.kind === 'basal' && !timeOnly && x.val.time ? ' · new time ' + fmtTime(x.val.time) : ''),
        auto: false, applied: !!opts.applied, visitId: x.visitId || '', checkAt: at + 3 * DAY };
      if (x.aim) { rec.aim = x.aim; rec.reasons.push(x.aim === 'dip' ? 'Fewer lows' : x.aim === 'spike' ? 'Fewer highs' : 'Fewer lows and highs'); }
      rec.notes = diffOf(x.kind, x.from, x.val).text + ' · from ' + rec.note;
      try { await C.apiPostTreatment(rec); } catch (e) { /* offline: the automatic logger catches it next time */ }
    }
    if (Ch.refresh) Ch.refresh();
  }
  // changes that start on a later day switch over once that day comes
  let applyingDue = false;
  async function applyDue () {
    if (applyingDue) return;
    const today = dayInput(Date.now());
    const due = pending().filter((x) => x.start <= today);
    if (!due.length) return;
    applyingDue = true;
    due.forEach(applyOne);
    C.S.pendingSet = pending().filter((x) => x.start > today);
    C.saveSettings();
    toast('⚙️ New settings from your care team start today');
    try { await logChanges(due, { applied: true, at: Math.min(Date.now(), new Date(due[0].start + 'T00:00').getTime()) }); } finally { applyingDue = false; }
    renderHome();
  }
  function pendingBasal () { return pending().find((x) => x.kind === 'basal') || null; }

  async function submit () {
    const day = $('vf-when').value;
    const t = day ? new Date(day + 'T12:00') : new Date();
    if (day === dayInput(Date.now())) t.setTime(Date.now()); // today: keep the real time
    const summary = $('vf-sum').value.trim(), a1c = $('vf-a1c').value.trim().replace(',', '.');
    const changes = f.changes.map((s) => s.trim()).filter((s) => s && !/:\s*$/.test(s));
    const watch = f.watch.filter((w) => w.text.trim()).map((w) => ({ id: w.id, text: w.text.trim(), checkDays: w.checkDays, status: 'watching', pin: true, log: [] }));
    const qs = $('vf-qs').value.split('\n').map((s) => s.trim()).filter(Boolean);
    const sets = collectSettings();
    if (typeof sets === 'string') { C.showMsg('vf-msg', sets, 'warn'); return; }
    const apply = !$('vf-apply') || $('vf-apply').checked;
    const visitId = 'visit-' + uid();
    const who = f.who.length ? f.who.join(', ') : 'Care team';
    sets.forEach((x) => { x.visitId = visitId; x.who = shortWho(f.who); changes.push(changeLine(x)); });
    if (!summary && !changes.length && !watch.length && !a1c && !f.who.length) { C.showMsg('vf-msg', 'Add at least a note, a change or something to watch.', 'warn'); return; }
    const doc = { eventType: TYPE, created_at: t.toISOString(), enteredBy: 'CGM Hub', visitId, who: f.who, a1c, summary, changes, watch, nextVisit: $('vf-next').value || '',
      settings: sets.map((x) => ({ kind: x.kind, from: x.from, to: x.val, start: x.start, text: diffOf(x.kind, x.from, x.val).text, applied: apply })),
      notes: '🩺 ' + who + ' visit' + (a1c ? ' · A1c ' + a1c + '%' : '') + (changes.length ? ' · changed: ' + changes.join('; ') : '') + (summary ? ' · ' + summary : '') };
    $('vf-save').disabled = true;
    try {
      await C.apiPostTreatment(doc);
      if (qs.length) setQuestions(questions().concat(qs.map((text) => ({ id: uid(), text, done: false }))));
      cache = null; outCache.clear();
      try { localStorage.removeItem(DISMISS_KEY + visitId); } catch (e) { /* private mode */ }
      const today = dayInput(Date.now());
      const nowSets = apply ? sets.filter((x) => x.start <= today) : [], later = apply ? sets.filter((x) => x.start > today) : [];
      if (later.length) C.S.pendingSet = pending().filter((p) => !later.some((x) => x.kind === p.kind)).concat(later);
      if (nowSets.length) { C.S.pendingSet = pending().filter((p) => !nowSets.some((x) => x.kind === p.kind)); nowSets.forEach(applyOne); }
      C.saveSettings();
      // history entries: applied now → now; not applied → at the visit (so before/after still works)
      if (nowSets.length) await logChanges(nowSets, { applied: true, at: Math.max(t.getTime(), Date.now() - 60e3) });
      if (!apply && sets.length) await logChanges(sets, { applied: false, at: t.getTime() });
      const settingish = !sets.length && changes.some((s) => /carb ratio|icr|correction|isf|sensitiv|long-acting|basal|target/i.test(s));
      const p = $('visit-panel'); p.textContent = '';
      p.appendChild(el('div', 'vf-done', '✅ Visit saved' + (watch.length ? '. ' + watch.length + ' thing' + (watch.length === 1 ? '' : 's') + ' to watch are pinned on Home.' : '.')));
      if (sets.length) {
        const ul = el('ul', 'small vf-applied');
        sets.forEach((x) => ul.appendChild(el('li', null, (!apply ? '📜 Noted (calculator unchanged): ' : x.start <= today ? '✅ Using now: ' : '⏭️ Starts ' + fmtDay(new Date(x.start + 'T12:00')) + ': ') + changeLine(x).replace(/ \(from .*\)$/, ''))));
        p.appendChild(ul);
        p.appendChild(el('p', 'muted small', 'Home will show how it’s going since this visit for the next 14 days.'));
      }
      if (settingish) {
        p.appendChild(el('p', 'small', 'You changed a setting. Add the new numbers under “Update my settings” next time, or log it as a setting change, so the calculator and Insights know.'));
        const go = el('button', 'btn primary', '⚙️ Log the setting change'); go.type = 'button';
        go.addEventListener('click', () => { if (window.CGMHubLogHub) window.CGMHubLogHub.openSheet('setting'); });
        p.appendChild(go);
      }
      const see = el('button', 'btn', '🩺 Open care team'); see.type = 'button';
      see.addEventListener('click', () => { if (window.CGMHubLogHub) window.CGMHubLogHub.closeSheet(); openCare(); });
      p.appendChild(see);
      renderHome(); renderSince();
    } catch (e) { C.showMsg('vf-msg', e.message, 'danger'); $('vf-save').disabled = false; }
  }

  // ---------- the visit as a milestone: how it's going since ----------
  const SHORT = { Endocrinologist: 'Endo', 'Diabetes nurse / educator': 'DNE', Dietitian: 'Dietitian', 'Family doctor': 'Doctor', Other: 'Care team' };
  function shortWho (who) { const w = (who || []).map((x) => SHORT[x] || x); return w.length ? w.slice(0, 2).join(' + ') : 'Care team'; }
  const idOf = (v) => v.raw.visitId || v._id;
  const DISMISS_KEY = 'cgmhub.sinceVisit.x.';
  const dismissed = (v) => { try { return !!localStorage.getItem(DISMISS_KEY + idOf(v)); } catch (e) { return false; } };
  const settingsOf = (v) => (Array.isArray(v.raw.settings) ? v.raw.settings : []);
  // the change line for a visit: structured settings first, else the first typed change
  function changeText (v) {
    const s = settingsOf(v);
    if (s.length) return s.map((x) => x.text || diffOf(x.kind, x.from, x.to).text).join('; ');
    return v.changes[0] || '';
  }
  // what to watch for this visit: { what: Explore question, label, plural }
  function targetOf (v) {
    const s = settingsOf(v);
    const r = s.find((x) => x.kind === 'ratio');
    if (r) { const sl = diffOf('ratio', r.from, r.to).slots.filter((x) => /Breakfast|Lunch|Dinner/.test(x)); if (sl.length === 1) return { what: sl[0].toLowerCase(), label: sl[0], plural: sl[0] + 's', kind: 'meal' }; return { what: 'meals', label: 'Meal', plural: 'Meals', kind: 'meal' }; }
    if (s.some((x) => x.kind === 'isf')) return { what: 'corr', label: 'Correction', plural: 'Corrections', kind: 'corr' };
    if (s.some((x) => x.kind === 'basal')) return { what: 'night', label: 'Overnight', plural: 'Overnights', kind: 'night' };
    const txt = (v.changes.join(' ') + ' ' + v.summary).toLowerCase();
    const m = /breakfast|lunch|dinner/.exec(txt);
    if (m && /ratio|icr|carb/.test(txt)) { const L = m[0][0].toUpperCase() + m[0].slice(1); return { what: m[0], label: L, plural: L + 's', kind: 'meal' }; }
    if (/isf|correction|sensitiv/.test(txt)) return { what: 'corr', label: 'Correction', plural: 'Corrections', kind: 'corr' };
    if (/basal|long.?acting|overnight|lantus|tresiba|levemir|toujeo|basaglar/.test(txt)) return { what: 'night', label: 'Overnight', plural: 'Overnights', kind: 'night' };
    return { what: 'lows', label: 'Low', plural: 'Lows', kind: 'lows' };
  }
  // the latest visit in the last 14 days that wasn't dismissed
  async function milestone () {
    let visits = [];
    try { visits = await list(); } catch (e) { return null; }
    const v = visits.find((x) => x.t <= Date.now() + HOUR_MS && Date.now() - x.t <= 14 * DAY);
    return v && !dismissed(v) ? v : null;
  }
  const HOUR_MS = 36e5;
  function visitAt (t) { return cache && cache.list.find((v) => Math.abs(v.t - t) < 60e3) || null; }
  // before (the same number of days just before the visit) vs since the visit
  const outCache = new Map();
  async function outcome (v, until) {
    const end = until || Date.now();
    const key = idOf(v) + '|' + Math.round(end / (10 * 60e3));
    if (outCache.has(key)) return outCache.get(key);
    const I = window.CGMHubInsights, X = window.CGMHubExplore;
    if (!I) return null;
    const span = Math.min(14 * DAY, Math.max(DAY, end - v.t));
    const d = await I.loadData(v.t - span, end);
    const L = C.toMg(C.S.low), H = C.toMg(C.S.high);
    const before = d.series.filter((p) => p.t < v.t), after = d.series.filter((p) => p.t >= v.t);
    const tir = (s) => (s.length >= 12 ? (s.filter((p) => p.mg >= L && p.mg <= H).length / s.length) * 100 : null);
    const tg = targetOf(v);
    const out = { v, span, afterH: after.length * 5 / 60, tirB: tir(before), tirA: tir(after), tg, a: null, b: null };
    const rate = (n, of) => ({ n, of, pct: of ? (n / of) * 100 : null });
    if (tg.kind === 'meal' || tg.kind === 'corr') {
      if (X) {
        const ev = X.events(d.series, d.trs);
        const F = Object.assign({ kind: [], slot: [], tod: [], start: [], after: [] }, tg.kind === 'corr' ? { kind: ['corr'] } : { kind: ['meal', 'mealcorr'], slot: /^(breakfast|lunch|dinner)$/.test(tg.what) ? [tg.what] : [] });
        const l = X.filter(ev, F);
        const lb = l.filter((e) => e.t < v.t), la = l.filter((e) => e.t >= v.t);
        out.b = rate(lb.filter((e) => e.lowIn).length, lb.length); out.a = rate(la.filter((e) => e.lowIn).length, la.length);
        out.metric = tg.label + ' lows';
      }
    } else if (tg.kind === 'night') {
      const night = (s) => s.filter((p) => new Date(p.t).getHours() < 6);
      const nb = night(before), na = night(after);
      out.b = { pct: tir(nb) }; out.a = { pct: tir(na) }; out.metric = 'Overnight in range'; out.up = true;
    } else {
      const lows = (s) => { let n = 0, inLow = false; for (const p of s) { if (p.mg < L && !inLow) { n++; inLow = true; } else if (p.mg >= L + 9) inLow = false; } return n; };
      const db = Math.max(1, before.length * 5 / 1440), da = Math.max(1, after.length * 5 / 1440);
      out.b = { pct: before.length ? lows(before) / db : null, per: true }; out.a = { pct: after.length ? lows(after) / da : null, per: true }; out.metric = 'Lows / day';
    }
    outCache.set(key, out);
    return out;
  }
  const arrow = (d, up) => (d == null || Math.abs(d) < 0.05 ? '' : d > 0 ? '↑' : '↓');
  // { tir: 'TIR: 76.2% (↑ 6.2%)', target: 'Breakfast lows: 0/4 (↓ from 100%)', good: true|false|null, early }
  function outcomeText (o) {
    if (!o) return null;
    if (o.afterH < 6) return { early: true, tir: 'Too early to tell — the first numbers show up after a few hours of readings.' };
    const r = {};
    if (o.tirA != null) { const d = o.tirB != null ? o.tirA - o.tirB : null; r.tir = 'TIR: ' + o.tirA.toFixed(1) + '%' + (d != null ? ' (' + (arrow(d) || '→') + ' ' + Math.abs(d).toFixed(1) + '%)' : ''); r.tirD = d; }
    if (o.a && o.a.pct != null) {
      if (o.a.of != null) r.target = o.metric + ': ' + o.a.n + '/' + o.a.of + (o.b && o.b.of ? ' (' + (arrow(o.a.pct - o.b.pct) || '→') + ' from ' + Math.round(o.b.pct) + '%)' : '');
      else if (o.a.per) r.target = o.metric + ': ' + o.a.pct.toFixed(1) + (o.b && o.b.pct != null ? ' (' + (arrow(o.a.pct - o.b.pct) || '→') + ' from ' + o.b.pct.toFixed(1) + ')' : '');
      else r.target = o.metric + ': ' + Math.round(o.a.pct) + '%' + (o.b && o.b.pct != null ? ' (' + (arrow(o.a.pct - o.b.pct) || '→') + ' from ' + Math.round(o.b.pct) + '%)' : '');
      if (o.a.of === 0) r.target = 'No ' + o.tg.plural.toLowerCase() + ' logged since the visit yet';
    }
    // good = TIR up and the target didn't get worse
    let score = 0;
    if (r.tirD != null) score += r.tirD > 1 ? 1 : r.tirD < -1 ? -1 : 0;
    if (o.a && o.b && o.a.pct != null && o.b.pct != null && (o.a.of == null || o.a.of > 0)) { const dd = o.a.pct - o.b.pct; const better = o.up ? dd > 0 : dd < 0; if (Math.abs(dd) > (o.a.per ? 0.1 : 2)) score += better ? 1 : -1; }
    r.good = score > 0 ? true : score < 0 ? false : null;
    // one line for the report: "Since Dec 9: Breakfast lows 100% → 0% • TIR +6.2%"
    const bits = [];
    if (o.a && o.b && o.a.pct != null && o.b.pct != null && (o.a.of == null || o.a.of > 0)) bits.push(o.metric + ' ' + (o.a.per ? o.b.pct.toFixed(1) + ' → ' + o.a.pct.toFixed(1) : Math.round(o.b.pct) + '% → ' + Math.round(o.a.pct) + '%'));
    if (r.tirD != null) bits.push('TIR ' + (r.tirD >= 0 ? '+' : '−') + Math.abs(r.tirD).toFixed(1) + '%');
    else if (o.tirA != null) bits.push('TIR ' + o.tirA.toFixed(1) + '%');
    r.line = 'Since ' + fmtShort(o.v.t) + ': ' + (bits.join(' • ') || 'collecting data');
    return r;
  }
  const fmtShort = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const titleOf = (v) => fmtShort(v.t) + ' ' + shortWho(v.who) + ' Visit';
  const tomorrowStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime() + DAY; };
  function compare (v) { C.go('trends'); const Hh = window.CGMHubHistory; if (Hh) { Hh.setTab('stats'); if (Hh.setCustom) Hh.setCustom(v.t, tomorrowStart(), 'change:' + v.t); } }
  function check (v) { const X = window.CGMHubExplore; if (X && X.focusVisit) X.focusVisit(v.t, targetOf(v).what); }

  // ---------- Home: "Since Dec 9 DNE Visit • Day 4" ----------
  const since = el('div', 'card since-card'); since.hidden = true; since.setAttribute('aria-live', 'polite');
  let sinceBusy = false;
  async function renderSince () {
    if (!since.parentNode) { const hero = $('bg-status'); if (!hero) return; hero.parentNode.insertBefore(since, hero.nextSibling); }
    if (sinceBusy) return; sinceBusy = true;
    try {
      const v = await milestone();
      if (!v) { since.hidden = true; return; }
      const dayN = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(v.t).setHours(0, 0, 0, 0)) / DAY) + 1;
      since.textContent = ''; since.hidden = false;
      const hd = el('div', 'since-head');
      hd.appendChild(el('b', 'grow', '🩺 Since ' + titleOf(v) + ' • Day ' + dayN));
      const x = el('button', 'since-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Hide this card');
      x.addEventListener('click', () => { try { localStorage.setItem(DISMISS_KEY + idOf(v), '1'); } catch (e) { /* private mode */ } since.hidden = true; });
      hd.appendChild(x); since.appendChild(hd);
      const ch = changeText(v);
      if (ch) { const p = el('div', 'since-change'); p.appendChild(el('b', null, 'Change: ')); p.appendChild(document.createTextNode(ch)); since.appendChild(p); }
      const strip = el('div', 'since-strip'); strip.appendChild(el('div', 'muted small', 'Working it out…')); since.appendChild(strip);
      const tg = targetOf(v);
      const btns = el('div', 'since-btns');
      const b1 = el('button', 'since-pill', '📊 Compare Before/After ›'); b1.type = 'button'; b1.addEventListener('click', () => compare(v));
      const b2 = el('button', 'since-pill', '🔍 Check ' + tg.plural + ' ›'); b2.type = 'button'; b2.addEventListener('click', () => check(v));
      btns.append(b1, b2); since.appendChild(btns);
      let o = null; try { o = outcomeText(await outcome(v)); } catch (e) { /* offline */ }
      strip.textContent = '';
      if (!o) { strip.appendChild(el('div', 'muted small', 'Couldn’t load your numbers (offline?).')); return; }
      strip.classList.toggle('good', o.good === true); strip.classList.toggle('bad', o.good === false);
      if (o.tir) strip.appendChild(el('div', null, o.tir));
      if (o.target) strip.appendChild(el('div', null, o.target));
    } finally { sinceBusy = false; }
  }

  // ---------- Home: what to watch + next visit ----------
  const card = el('div', 'card care-card'); card.hidden = true;
  async function renderHome () {
    if (!card.parentNode) { const a = $('brief-open'); if (a) a.parentNode.insertBefore(card, a); else return; }
    let visits = [];
    try { visits = await list(); } catch (e) { card.hidden = true; return; }
    const items = openItems(visits).filter((x) => x.w.pin !== false);
    const next = nextVisitOf(visits);
    const qn = questions().filter((q) => !q.done).length;
    const pend = pending();
    card.hidden = !items.length && !next && !qn && !pend.length;
    if (card.hidden) return;
    card.textContent = '';
    const head = el('button', 'care-head'); head.type = 'button';
    head.appendChild(el('b', 'grow', '🩺 From your care team'));
    head.appendChild(el('span', 'nl-chev', '›'));
    head.addEventListener('click', openCare);
    card.appendChild(head);
    const meta = [];
    if (next) { const d = Math.round((next - new Date().setHours(12, 0, 0, 0)) / DAY); meta.push('📅 Next visit ' + fmtDay(next) + (d === 0 ? ' (today)' : d === 1 ? ' (tomorrow)' : ' (in ' + d + ' days)')); }
    if (qn) meta.push('❓ ' + qn + ' question' + (qn === 1 ? '' : 's') + ' to ask');
    if (meta.length) card.appendChild(el('div', 'muted small care-meta', meta.join(' · ')));
    for (const x of pend) card.appendChild(el('div', 'small care-pend', '⏭️ ' + startWord(x.start) + ': ' + changeLine(x).replace(/ \(from .*\)$/, '')));
    for (const x of items.slice(0, 4)) card.appendChild(itemRow(x, true));
    if (items.length > 4) card.appendChild(el('div', 'muted small', '+ ' + (items.length - 4) + ' more in Care team'));
  }
  function itemRow ({ v, w, due }, compact) {
    const row = el('div', 'care-item');
    const isDue = due && Date.now() >= due;
    const mid = el('div', 'grow');
    mid.appendChild(el('div', 'care-t', '👀 ' + w.text));
    const last = w.log && w.log.length ? w.log[w.log.length - 1] : null;
    const sub = isDue ? '🔔 Check-in due · how is it going?' : due ? 'Check in ' + fmtDay(due) : 'Until your next visit';
    mid.appendChild(el('div', 'muted small' + (isDue ? ' care-due' : ''), sub + ' · from ' + fmtDay(v.t) + (last ? ' · last note: “' + last.text + '”' : '')));
    row.appendChild(mid);
    const acts = el('div', 'care-acts');
    const note = el('button', 'btn slim', '📝'); note.type = 'button'; note.setAttribute('aria-label', 'Add a note about ' + w.text);
    note.addEventListener('click', async () => {
      const text = window.prompt('How is “' + w.text + '” going?');
      if (!text || !text.trim()) return;
      w.log = (w.log || []).concat([{ t: Date.now(), text: text.trim() }]);
      if (w.checkDays) w.snooze = Date.now() + w.checkDays * DAY; // next check-in
      await update(v, '📝 Noted');
    });
    const done = el('button', 'btn slim', '✓ Done'); done.type = 'button'; done.setAttribute('aria-label', 'Mark ' + w.text + ' as done');
    done.addEventListener('click', async () => { w.status = 'done'; w.doneAt = Date.now(); await update(v, '✓ Marked done'); });
    acts.append(note, done);
    if (!compact) {
      const pin = el('button', 'btn slim', w.pin === false ? '📌 Pin' : 'Unpin'); pin.type = 'button';
      pin.addEventListener('click', async () => { w.pin = w.pin === false; await update(v, w.pin ? '📌 Pinned to Home' : 'Unpinned'); });
      acts.appendChild(pin);
    }
    row.appendChild(acts);
    return row;
  }
  const startWord = (day) => { const d = Math.round((new Date(day + 'T12:00') - new Date().setHours(12, 0, 0, 0)) / DAY); return d <= 0 ? 'Today' : d === 1 ? 'Tomorrow' : fmtDay(new Date(day + 'T12:00')); };
  async function update (v, msg) {
    try { await saveVisit(v); toast(msg); } catch (e) { toast('⚠️ ' + e.message); }
    renderHome(); if (careOpen) fillCare(careOpen);
  }

  // ---------- the Care team sheet ----------
  let careOpen = null;
  function openCare () {
    const HS = window.CGMHubHomeSheets;
    if (!HS) return;
    HS.sheet('🩺 Care team', (c) => { careOpen = c; fillCare(c); }, 'care-sheet');
  }
  async function fillCare (c) {
    while (c.children.length > 2) c.removeChild(c.lastChild); // keep the grab handle + header
    let visits = [];
    try { visits = await list(); } catch (e) { c.appendChild(el('p', 'muted', 'Couldn’t load your visits (offline?).')); return; }
    const logBtn = el('button', 'btn primary', '＋ Log a visit'); logBtn.type = 'button';
    logBtn.addEventListener('click', () => { if (window.CGMHubHomeSheets) window.CGMHubHomeSheets.close(); C.go('log'); if (window.CGMHubLogHub) window.CGMHubLogHub.openSheet('visit'); });
    c.appendChild(logBtn);
    const next = nextVisitOf(visits);
    if (next) c.appendChild(el('p', 'small', '📅 Next visit: ' + fmtDay(next)));

    if (pending().length) {
      c.appendChild(el('div', 'hs-sub', '⏭️ Settings coming up'));
      for (const x of pending()) {
        const r = el('div', 'care-item');
        const mid = el('div', 'grow'); mid.appendChild(el('div', 'care-t', changeLine(x).replace(/ \(from .*\)$/, ''))); mid.appendChild(el('div', 'muted small', 'Switches over ' + startWord(x.start).toLowerCase() + ' · ' + (x.kind === 'basal' ? 'until then: ' + describe('basal', nowBasal()) : 'until then: ' + describe(x.kind, curSched(x.kind)))));
        const acts = el('div', 'care-acts');
        const now = el('button', 'btn slim', 'Start now'); now.type = 'button';
        now.addEventListener('click', () => { C.S.pendingSet = pending().filter((y) => y !== x); applyOne(x); C.saveSettings(); logChanges([x], { applied: true }); renderHome(); toast('✅ Using the new ' + (x.kind === 'basal' ? 'long-acting dose' : 'settings') + ' now'); fillCare(c); });
        const cancel = el('button', 'btn slim', 'Cancel'); cancel.type = 'button';
        cancel.addEventListener('click', () => { if (!window.confirm('Cancel this upcoming change?')) return; C.S.pendingSet = pending().filter((y) => y !== x); C.saveSettings(); renderHome(); fillCare(c); });
        acts.append(now, cancel); r.append(mid, acts); c.appendChild(r);
      }
    }

    c.appendChild(el('div', 'hs-sub', '👀 Watching'));
    const open = openItems(visits);
    if (!open.length) c.appendChild(el('p', 'muted small', 'Nothing to watch right now.'));
    for (const x of open) c.appendChild(itemRow(x, false));

    c.appendChild(el('div', 'hs-sub', '❓ Questions for next time'));
    const qs = questions();
    const qBox = el('div', 'care-qs');
    for (const q of qs) {
      const r = el('label', 'check care-q' + (q.done ? ' done' : ''));
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!q.done;
      cb.addEventListener('change', () => { q.done = cb.checked; setQuestions(qs); fillCare(c); renderHome(); });
      r.append(cb, el('span', 'grow', q.text));
      const x = el('button', 'vf-x', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Delete this question');
      x.addEventListener('click', (e) => { e.preventDefault(); setQuestions(qs.filter((y) => y !== q)); fillCare(c); renderHome(); });
      r.appendChild(x); qBox.appendChild(r);
    }
    c.appendChild(qBox);
    const addRow = el('div', 'vf-row');
    const qi = el('input'); qi.type = 'text'; qi.maxLength = 200; qi.placeholder = 'Add a question…';
    const qb = el('button', 'btn slim', 'Add'); qb.type = 'button';
    const addQ = () => { const tx = qi.value.trim(); if (!tx) return; setQuestions(qs.concat([{ id: uid(), text: tx, done: false }])); fillCare(c); renderHome(); };
    qb.addEventListener('click', addQ); qi.addEventListener('keydown', (e) => { if (e.key === 'Enter') addQ(); });
    addRow.append(qi, qb); c.appendChild(addRow);
    if (qs.some((q) => q.done)) {
      const clr = el('button', 'link small', 'Clear answered questions'); clr.type = 'button';
      clr.addEventListener('click', () => { setQuestions(qs.filter((q) => !q.done)); fillCare(c); renderHome(); });
      c.appendChild(clr);
    }

    c.appendChild(el('div', 'hs-sub', '📋 Past visits'));
    if (!visits.length) c.appendChild(el('p', 'muted small', 'No visits logged yet.'));
    for (const v of visits) {
      const d = el('details', 'care-visit');
      d.appendChild(el('summary', null, fmtDay(v.t) + ' · ' + (v.who.length ? v.who.join(', ') : 'Care team') + (v.a1c ? ' · A1c ' + v.a1c + '%' : '')));
      if (v.summary) d.appendChild(el('p', 'small', v.summary));
      if (v.changes.length) { d.appendChild(el('div', 'slot-name', 'CHANGES')); const ul = el('ul', 'small'); v.changes.forEach((s) => ul.appendChild(el('li', null, s))); d.appendChild(ul); }
      if (v.watch.length) {
        d.appendChild(el('div', 'slot-name', 'WATCH'));
        const ul = el('ul', 'small');
        v.watch.forEach((w) => { const li = el('li', null, (w.status === 'done' ? '✅ ' : '👀 ') + w.text); (w.log || []).forEach((n) => li.appendChild(el('div', 'muted', fmtDay(n.t) + ': ' + n.text))); ul.appendChild(li); });
        d.appendChild(ul);
      }
      const del = el('button', 'link small', 'Delete visit'); del.type = 'button';
      del.addEventListener('click', async () => {
        if (!window.confirm('Delete this visit?')) return;
        try { await C.apiDeleteTreatment(v._id); cache = null; toast('🗑️ Deleted'); fillCare(c); renderHome(); } catch (e) { toast('⚠️ ' + e.message); }
      });
      d.appendChild(del);
      c.appendChild(d);
    }
  }

  let lastSince = 0;
  C.hooks.render.push(() => {
    applyDue();
    if (!$('view-home').hidden) { renderHome(); if (Date.now() - lastSince > 5 * 60e3 || since.hidden) { lastSince = Date.now(); renderSince(); } }
  });
  setTimeout(applyDue, 0);
  window.CGMHubVisits = { list, openForm, openCare, renderHome, renderSince, questions, pendingBasal, fmtTime, outcome, outcomeText, changeText, targetOf, titleOf, shortWho, compare, check, visitAt, diffOf };
})();
