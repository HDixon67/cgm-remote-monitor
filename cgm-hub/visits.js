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
  async function submit () {
    const day = $('vf-when').value;
    const t = day ? new Date(day + 'T12:00') : new Date();
    if (day === dayInput(Date.now())) t.setTime(Date.now()); // today: keep the real time
    const summary = $('vf-sum').value.trim(), a1c = $('vf-a1c').value.trim().replace(',', '.');
    const changes = f.changes.map((s) => s.trim()).filter((s) => s && !/:\s*$/.test(s));
    const watch = f.watch.filter((w) => w.text.trim()).map((w) => ({ id: w.id, text: w.text.trim(), checkDays: w.checkDays, status: 'watching', pin: true, log: [] }));
    const qs = $('vf-qs').value.split('\n').map((s) => s.trim()).filter(Boolean);
    if (!summary && !changes.length && !watch.length && !a1c && !f.who.length) { C.showMsg('vf-msg', 'Add at least a note, a change or something to watch.', 'warn'); return; }
    const who = f.who.length ? f.who.join(', ') : 'Care team';
    const doc = { eventType: TYPE, created_at: t.toISOString(), enteredBy: 'CGM Hub', who: f.who, a1c, summary, changes, watch, nextVisit: $('vf-next').value || '',
      notes: '🩺 ' + who + ' visit' + (a1c ? ' · A1c ' + a1c + '%' : '') + (changes.length ? ' · changed: ' + changes.join('; ') : '') + (summary ? ' · ' + summary : '') };
    $('vf-save').disabled = true;
    try {
      await C.apiPostTreatment(doc);
      if (qs.length) setQuestions(questions().concat(qs.map((text) => ({ id: uid(), text, done: false }))));
      cache = null;
      const settingish = changes.some((s) => /carb ratio|icr|correction|isf|sensitiv|long-acting|basal|target/i.test(s));
      const p = $('visit-panel'); p.textContent = '';
      p.appendChild(el('div', 'vf-done', '✅ Visit saved' + (watch.length ? '. ' + watch.length + ' thing' + (watch.length === 1 ? '' : 's') + ' to watch are pinned on Home.' : '.')));
      if (settingish) {
        p.appendChild(el('p', 'small', 'You changed a setting. Log it as a setting change too, so the calculator uses the new number and Insights can show before vs after.'));
        const go = el('button', 'btn primary', '⚙️ Log the setting change'); go.type = 'button';
        go.addEventListener('click', () => { if (window.CGMHubLogHub) window.CGMHubLogHub.openSheet('setting'); });
        p.appendChild(go);
      }
      const see = el('button', 'btn', '🩺 Open care team'); see.type = 'button';
      see.addEventListener('click', () => { if (window.CGMHubLogHub) window.CGMHubLogHub.closeSheet(); openCare(); });
      p.appendChild(see);
      renderHome();
    } catch (e) { C.showMsg('vf-msg', e.message, 'danger'); $('vf-save').disabled = false; }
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
    card.hidden = !items.length && !next && !qn;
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

  C.hooks.render.push(() => { if (!$('view-home').hidden) renderHome(); });
  window.CGMHubVisits = { list, openForm, openCare, renderHome, questions };
})();
