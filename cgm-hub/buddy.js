/* Glyco Quest: Spike (highs), Dip (lows) and Lumi (your buddy) "talk" about your number on Home.
 * - pick(): pure. Given the current reading and recent history it decides who shows up and what they say.
 *   Spike and Dip speak in their own cheeky voice; the line after "→" is always the safe, plain next step.
 *   Nobody ever gives insulin units: corrections point at the calculator.
 * - The browser part renders it after each refresh, pops the picture when the character changes, and
 *   handles Settings → Look (Light / Dark / Match phone) and the "Show Spike, Dip & Lumi" toggle. */
(function () {
  'use strict';
  const MIN = 60000, HOUR = 60 * MIN;
  const URGENT_LOW = 54;   // mg/dL (3.0 mmol/L)
  const URGENT_HIGH = 250; // mg/dL (13.9 mmol/L)

  const ago = (m) => m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
  const r1 = (x) => Math.round(x * 10) / 10;

  // d: { mg, dir, stale, ageMin, low, high (mg/dL), alert: {kind, mins} | null, hour, recent: [{t, mg}] newest first, now, fmt,
  //      delta5 (mg/dL per 5 min, optional), iob (u), dose: {mins, u} last rapid insulin (optional), treat: {mins, g} last low treat (optional) }
  function pick (d) {
    const p = pickRaw(d);
    if (!p) return p;
    const i = p.text.indexOf(' → ');
    p.say = i < 0 ? p.text : p.text.slice(0, i);
    p.next = i < 0 ? '' : p.text.slice(i + 3);
    if (/-dosed$/.test(p.state)) p.badge = '💉 Already corrected';
    if (/-treated$/.test(p.state)) p.badge = '🧃 Already treated';
    return p;
  }
  function pickRaw (d) {
    if (!d || d.mg == null) return null;
    const fmt = d.fmt || ((mg) => String(Math.round(mg)));
    const v = fmt(d.mg);
    const s5 = d.delta5 == null ? 0 : d.delta5;
    const fast = d.dir === 'DoubleDown' || d.dir === 'SingleDown';
    const rising = s5 >= 2 || /Up$/.test(d.dir || '');
    const falling = s5 <= -2 || /Down$/.test(d.dir || '');
    const dosed = !!(d.dose && d.dose.mins <= 180 && (d.iob == null || d.iob > 0.2));
    const zap = dosed ? `${r1(d.dose.u)}u ${ago(d.dose.mins)}` : '';
    const treated = !!(d.treat && d.treat.mins <= 20);
    const munch = treated ? `${Math.round(d.treat.g)} g ${ago(d.treat.mins)}` : '';
    const L = (state, img, text, x) => Object.assign({ state, who: 'Lumi', mood: 'lumi', img, text }, x);
    const S = (state, img, text, x) => Object.assign({ state, who: 'Spike', mood: 'spike', img, text }, x);
    const D = (state, img, text, x) => Object.assign({ state, who: 'Dip', mood: 'dip', img, text }, x);

    if (d.stale) return L('stale', 'lumi-face', `I can’t see a new reading for ${d.ageMin} min. → Check your sensor and phone are close together.`);
    if (d.mg < URGENT_LOW) {
      return treated
        ? D('urgentlow-treated', 'dip-urgent', `Still really low (${v}), but help is on the way. → You had ${munch}. Give it 15 min. Still under 3.0 then? Have another 15 g.`, { urgent: true })
        : D('urgentlow', 'dip-urgent', `Zzz… you’re really low (${v}). → 15 g fast carbs NOW, recheck in 15 min. Get help if you need it.`, { urgent: true });
    }
    if (d.mg < d.low) {
      return treated
        ? D('low-treated', 'dip-dizzy', `Nom… thanks for the juice 🧃 → You had ${munch}. Give it 15 min before eating more, then recheck.`)
        : D('low', 'dip-face', `Feeling sleepy? You’re low (${v}). → 15 g fast carbs 🧃, recheck in 15 min.`);
    }
    if (d.alert && d.alert.kind === 'low') return D('soonlow', 'dip-wave', `I’m on my way… could be low in ~${d.alert.mins} min. → A small snack now can stop me.`);
    if (d.mg > URGENT_HIGH) {
      return dosed
        ? S('urgenthigh-dosed', 'spike-panic', `Still way up at ${v}… but you already zapped me 😤 → You gave ${zap}. Don’t stack. Water, and check ketones if you feel sick.`, { urgent: true })
        : S('urgenthigh', 'spike-panic', `WHOA, I’m way up at ${v}! → Drink water, check ketones if you feel sick. Correction: use the calculator.`, { urgent: true });
    }
    if (d.mg > d.high) {
      if (dosed && falling) return S('high-dosed', 'spike-tamed', `Ugh, that ${r1(d.dose.u)}u is working… I’m sliding down from ${v} 😤 → You’ve already done this. Give it time.`);
      if (dosed) return S('high-dosed', 'spike-face', `Hehe, I snuck in at ${v}… but you zapped me. I should come down soon 😤 → You gave ${zap}. Don’t stack: recheck in ~1 h.`);
      if (falling) return S('high-falling', 'spike-tamed', `I snuck in at ${v}, but I’m slipping back down… → Keep an eye on it. Water helps.`);
      return S('high', 'spike-face', `Hehe, I snuck in at ${v}! 😜 → A walk or water helps. Correction: use the calculator.`);
    }
    if (d.alert && d.alert.kind === 'high') {
      return dosed
        ? S('soonhigh-dosed', 'spike-wave', `I’m trying to sneak up, but your insulin’s on me 😤 → You gave ${zap}. Probably nothing to do. Just watch.`)
        : S('soonhigh', 'spike-wave', `Hi! I’ll be here in ~${d.alert.mins} min 👋 → Did that food get a bolus?`);
    }
    // getting close to a line (and heading for it)
    if (d.mg >= d.high - 18 && rising) {
      return dosed
        ? S('nearhigh-dosed', 'spike-wave', `Psst… I’m creeping up (${v} ↗), but your insulin’s on me. → You gave ${zap}. Just watch for now.`)
        : S('nearhigh', 'spike-shock', `Psst… I’m sneaking up (${v} ↗) 👀 → Did that food get a bolus? A short walk can stop me.`);
    }
    if (d.mg <= d.low + 14 && falling) return D('nearlow', 'dip-wave', `Yawn… I’m creeping closer (${v} ↘). → A few grams of fast carbs now can stop me.`);

    // in range: who did you just beat, and for how long have you been steady?
    const recent = d.recent || [];
    const out = recent.find((e) => e.mg < d.low || e.mg > d.high);
    const sinceOut = out ? d.now - out.t : (recent.length ? d.now - recent[recent.length - 1].t : 0);
    if (fast) return L('fastdrop', 'lumi-alert', `Dropping fast at ${v}! → Keep fast carbs handy in case Dip shows up.`);
    if (out && sinceOut <= 45 * MIN) {
      return out.mg > d.high
        ? S('tamed-high', 'spike-calm', 'Okay, okay, I’m going! 👋 → Back in range. Nice work 💚')
        : D('tamed-low', 'dip-cozy', 'Bye… thanks for the juice 🧃 → Back in range 💚');
    }
    if (sinceOut >= 3 * HOUR) {
      const h = Math.floor(sinceOut / HOUR);
      return L('streak', 'lumi-cheer', `${h >= 24 ? '24+' : h} h in range! 🎉 Spike and Dip can’t catch you.`);
    }
    if (d.hour >= 22 || d.hour < 6) return L('night', 'lumi-sleepy', `Steady at ${v}. Sleep well, I’ll keep watch 🌙`);
    return L('steady', 'lumi', `Steady at ${v}. I’ve got your back ✨`);
  }

  // "What now?": the sheet behind the buddy. Plain tips + action keys. Never insulin units.
  // ctx: { iob, cob, dose: {mins, u}, treat: {mins, g} }. Returns null for calm Lumi states (tap opens the chat instead).
  function recs (p, ctx) {
    if (!p) return null;
    ctx = ctx || {};
    const st = p.state || '';
    const iobTxt = ctx.iob > 0.05 ? `${r1(ctx.iob)}u of insulin still working` : null;
    const cobTxt = ctx.cob > 0.5 ? `${Math.round(ctx.cob)} g of food still absorbing` : null;
    const doseTxt = ctx.dose ? `You already gave ${r1(ctx.dose.u)}u ${ago(ctx.dose.mins)}` : null;
    const treatTxt = ctx.treat ? `You had ${Math.round(ctx.treat.g)} g ${ago(ctx.treat.mins)}` : null;
    const why = [];
    const tips = [];
    let title, actions;
    if (/^(urgentlow|low)/.test(st)) {
      title = st.startsWith('urgent') ? 'Dip’s here: treat now' : 'Dip’s here: let’s treat it';
      if (/-treated$/.test(st)) {
        if (treatTxt) why.push('🧃 ' + treatTxt);
        tips.push('Give it 15 min before eating more: fast sugar needs a bit to work');
        tips.push('Still low after 15 min? Have another 15 g');
        actions = ['remind', 'treat', 'chat'];
      } else {
        tips.push('15 g fast carbs: juice, glucose tabs or candy');
        tips.push('Recheck in 15 min, and repeat if you’re still low');
        actions = ['treat', 'remind', 'chat'];
      }
      if (iobTxt) why.push('💉 ' + iobTxt + ' (it can keep pulling you down)');
      if (st.startsWith('urgent')) tips.push('If you can’t treat it yourself safely, get help');
    } else if (st === 'soonlow' || st === 'nearlow') {
      title = st === 'soonlow' ? 'Dip’s on the way' : 'Dip’s creeping closer';
      if (iobTxt) why.push('💉 ' + iobTxt + ', so it may keep dropping');
      if (cobTxt) why.push('🍽️ ' + cobTxt + ' (that helps)');
      tips.push('A small snack (5–15 g) can stop the drift');
      tips.push('Pause hard exercise for a bit');
      actions = ['treat', 'remind', 'chat'];
    } else if (/-dosed$/.test(st)) {
      title = st.startsWith('urgent') ? 'Spike’s up, but you’re on it' : 'You’ve already done this 💪';
      if (doseTxt) why.push('💉 ' + doseTxt);
      if (iobTxt) why.push('⏳ ' + iobTxt);
      if (cobTxt) why.push('🍽️ ' + cobTxt);
      tips.push('Don’t stack doses: give the insulin time to work');
      tips.push('Rapid insulin does most of its work in 1–2 h. Set a 1-hour recheck');
      tips.push('A short walk or a glass of water can help it along');
      if (st.startsWith('urgent')) tips.push('Check ketones if you feel sick, or if it stays this high');
      actions = ['remind60', 'walk', 'water', 'chat'];
    } else if (st === 'high' || st === 'urgenthigh' || st === 'high-falling') {
      title = st === 'high-falling' ? 'Spike’s already leaving' : st === 'urgenthigh' ? 'Spike’s way up' : 'Spike snuck in';
      if (iobTxt) why.push('💉 ' + iobTxt); else why.push('💉 No rapid insulin on board');
      if (cobTxt) why.push('🍽️ ' + cobTxt);
      if (st === 'high-falling') tips.push('You’re already heading down. Keep an eye on it');
      else tips.push('Check if you need a correction: the calculator counts insulin on board, so you don’t stack');
      tips.push('A 10–15 min walk helps bring it down');
      tips.push('Drink some water');
      if (st === 'urgenthigh') tips.push('Check ketones if you feel sick, or if it stays this high');
      actions = st === 'high-falling' ? ['remind60', 'water', 'walk', 'chat'] : ['calc', 'remind60', 'walk', 'water', 'chat'];
    } else if (st === 'soonhigh' || st === 'nearhigh') {
      title = 'Spike’s sneaking up';
      if (iobTxt) why.push('💉 ' + iobTxt); else why.push('💉 No rapid insulin on board');
      if (cobTxt) why.push('🍽️ ' + cobTxt);
      tips.push('Did that food get a bolus? If not, check the calculator');
      tips.push('A short walk now can flatten the rise');
      actions = ['calc', 'walk', 'chat'];
    } else if (st === 'fastdrop') {
      title = 'Dropping fast';
      if (iobTxt) why.push('💉 ' + iobTxt);
      tips.push('Keep fast carbs nearby');
      tips.push('If you feel low, check with a finger-stick and treat');
      actions = ['treat', 'chat'];
    } else if (st === 'tamed-high' || st === 'tamed-low') {
      title = st === 'tamed-high' ? 'Spike’s gone 👋' : 'Dip’s gone 👋';
      tips.push('Back in range. Nice work 💚');
      actions = ['chat'];
    } else return null;
    return { title, why, tips, actions };
  }

  // chat starter for the "What now?" sheet: Spike / Dip talk first, then Lumi sums up and offers tags for Insights
  function chatPrompts (p, v) {
    if (!p) return [];
    const hi = p.mood === 'spike' || /high/.test(p.state || '');
    const what = hi ? 'spike' : 'dip';
    if (p.who === 'Lumi') return [{ label: '💬 Ask Lumi', shown: 'What’s going on right now?', text: `I’m at ${v}. What’s going on, and what should I watch for? Look at my recent food, insulin and activity.` }];
    return [{
      label: p.who === 'Spike' ? '😜 Chat with Spike & Lumi' : '🐰 Chat with Dip & Lumi',
      shown: p.who === 'Spike' ? 'Spike, how did you sneak in?' : 'Dip, why are you here?',
      text: `${p.who} showed up (I’m at ${v}). Let ${p.who} talk first (in a @${p.who}: block, one or two lines). Then, as Lumi: a short overview of my day or evening so far, the most likely reasons for this ${what} from my data, and what to watch for. Then offer tags for this ${what} with suggest_tags so it counts in my Insights. No insulin doses.`,
    }];
  }

  const api = { pick, recs, chatPrompts, URGENT_LOW, URGENT_HIGH };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ---------- browser ----------
  const store = { get (k, dflt) { try { const v = localStorage.getItem(k); return v == null ? dflt : v; } catch (e) { return dflt; } }, set (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } } };

  // Look: light (default), dark, or match the phone
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme () {
    const m = store.get('gq.theme', 'light');
    const t = m === 'auto' ? (mq && mq.matches ? 'dark' : 'light') : m;
    document.documentElement.setAttribute('data-theme', t);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#121211' : '#f7fbf9');
    document.querySelectorAll('[data-theme-pick]').forEach((b) => { b.classList.toggle('on', b.dataset.themePick === m); b.setAttribute('aria-pressed', String(b.dataset.themePick === m)); });
  }
  if (mq && mq.addEventListener) mq.addEventListener('change', () => { if (store.get('gq.theme', 'light') === 'auto') applyTheme(); });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-theme-pick]');
    if (!b) return;
    store.set('gq.theme', b.dataset.themePick); applyTheme();
    const C = window.CGMHubCore; if (C && C.refresh) try { C.refresh(); } catch (er) { /* chart redraws on next tick */ }
  });
  applyTheme();

  const C = window.CGMHubCore;
  if (!C) return;
  const box = C.$('buddy');
  if (!box) return;
  let lastKey = '';

  let lastP = null, lastCtx = null;
  function context (now) {
    const cur = C.entries[0];
    const past = C.entries.find((e) => cur.t - e.t >= 4 * C.MIN && cur.t - e.t <= 16 * C.MIN);
    const delta5 = cur.rate != null ? cur.rate * 5 : past ? ((cur.mg - past.mg) * 5) / ((cur.t - past.t) / C.MIN) : null;
    let ob = { iob: 0, cob: 0 };
    try { ob = C.onBoard(now) || ob; } catch (e) { /* no settings yet */ }
    const rapid = C.treatments.find((t) => t.insulin > 0 && !C.isBasal(t) && t.t <= now && now - t.t <= 3 * C.HOUR);
    const tr = C.treatments.find((t) => t.t <= now && now - t.t <= 30 * C.MIN && C.badgesFor(t).some((x) => x[0] === 'treat'));
    return {
      delta5, iob: ob.iob, cob: ob.cob,
      dose: rapid ? { mins: Math.round((now - rapid.t) / C.MIN), u: rapid.insulin } : null,
      treat: tr ? { mins: Math.round((now - tr.t) / C.MIN), g: tr.carbs } : null,
    };
  }

  function render () {
    const on = store.get('gq.buddy', '1') !== '0';
    const cur = C.entries[0];
    if (!on || !cur) { box.hidden = true; return; }
    const ageMs = Date.now() - cur.t;
    const a = C.lastAlert;
    const alert = a && (a.kind === 'low' || a.kind === 'high') && a.hit ? { kind: a.kind, mins: Math.max(1, Math.round((a.hit.t - Date.now()) / C.MIN)) } : null;
    const now = Date.now();
    const ctx = context(now);
    const p = pick(Object.assign({
      mg: cur.mg, dir: cur.dir, stale: ageMs > 12 * C.MIN, ageMin: Math.round(ageMs / C.MIN),
      low: C.toMg(C.S.low), high: C.toMg(C.S.high), alert, hour: new Date().getHours(),
      recent: C.entries.filter((e) => now - e.t <= 26 * C.HOUR), now, fmt: (mg) => C.fmtBG(mg),
    }, ctx));
    if (!p) { box.hidden = true; return; }
    lastP = p; lastCtx = ctx;
    const r = recs(p, ctx);
    box.hidden = false;
    box.className = 'buddy ' + p.mood + (p.urgent ? ' urgent' : '');
    const img = C.$('buddy-img');
    if (img.getAttribute('src') !== 'img/' + p.img + '.webp') img.src = 'img/' + p.img + '.webp';
    C.$('buddy-who').textContent = p.who;
    C.$('buddy-text').textContent = p.mood === 'lumi' ? p.text : p.say; // Spike / Dip: just the heads-up; the steps live in the sheet
    const bd = C.$('buddy-badge'); if (bd) { bd.hidden = !p.badge; bd.textContent = p.badge || ''; }
    const q = r ? questState(p, r) : null;
    const tag = C.$('buddy-quest');
    if (tag) { tag.hidden = !q; if (q) tag.textContent = q.done.length >= r.tips.length ? '✅ Quest done' : '🗺️ What now?' + (q.done.length ? ' ' + q.done.length + '/' + r.tips.length : ''); }
    box.setAttribute('aria-label', p.who + ' says: ' + p.text + '. Tap to ' + (r ? 'see what to do' : 'chat with Lumi'));
    if (p.img !== lastKey) { box.classList.remove('pop'); void box.offsetWidth; box.classList.add('pop'); lastKey = p.img; }
  }

  // each Spike / Dip visit is a mini quest: tick the tips off; ticks last for that visit (3 h window)
  function questState (p, r) {
    let q = null;
    try { q = JSON.parse(store.get('gq.quest', 'null')); } catch (e) { q = null; }
    const key = (p.mood === 'lumi' ? p.state : p.mood) + '|' + Math.floor(Date.now() / (3 * C.HOUR)) + '|' + r.title;
    if (!q || q.key !== key || !Array.isArray(q.done)) q = { key, done: [] };
    return q;
  }

  function openWhatNow () {
    const p = lastP, ctx = lastCtx;
    const r = recs(p, ctx);
    const HS = window.CGMHubHomeSheets;
    if (!r || !HS) { if (window.CGMHubCoach) window.CGMHubCoach.open(); return; }
    const el = C.el;
    const btn = (label, cls, fn) => { const b = el('button', 'btn ' + (cls || ''), label); b.type = 'button'; b.addEventListener('click', fn); return b; };
    const log = (name) => () => { HS.close(); C.go('log'); if (window.CGMHubLogHub) window.CGMHubLogHub.openSheet(name); };
    const ACT = {
      treat: () => btn('🍬 Log a treat', 'primary', log('lowtreat')),
      remind: () => btn('⏳ Remind me (15 min)', '', async () => {
        const native = window.CGMHubLowTreat ? await window.CGMHubLowTreat.recheck() : false;
        HS.toast(native ? '⏳ 15-minute timer started in your Clock app' : '⏳ I’ll remind you in 15 minutes (keep Glyco Quest open)'); HS.close();
      }),
      remind60: () => btn('⏰ Recheck in 1 h', '', async () => {
        const native = window.CGMHubLowTreat ? await window.CGMHubLowTreat.recheck(60, 'An hour since Spike showed up: how’s your number?') : false;
        HS.toast(native ? '⏰ 1-hour timer started in your Clock app' : '⏰ I’ll remind you in 1 h (keep Glyco Quest open)'); HS.close();
      }),
      calc: () => btn('🧮 Calculator', 'primary', () => { HS.close(); C.go('calc'); }),
      walk: () => btn('🚶 Log a walk', '', log('activity')),
      water: () => btn('💧 Log water', '', log('water')),
    };
    const v = C.fmtBG(C.entries[0].mg) + ' ' + C.unitLabel();
    HS.sheet(r.title, (c) => {
      const head = el('div', 'wn-head ' + p.mood);
      const im = el('img'); im.src = 'img/' + p.img + '.webp'; im.alt = p.who; head.appendChild(im);
      const say = el('div', 'wn-say'); say.appendChild(el('div', null, p.say));
      if (p.next) say.appendChild(el('b', 'wn-next', '→ ' + p.next));
      head.appendChild(say);
      c.appendChild(head);
      if (r.why.length) { const ul = el('ul', 'hs-why'); r.why.forEach((w) => ul.appendChild(el('li', null, w))); c.appendChild(ul); }
      // the mini quest
      const q = questState(p, r);
      const qb = el('div', 'wn-quest');
      const hd = el('div', 'wn-qhead');
      const qi = el('img', 'wn-qimg'); qi.src = 'img/lumi-quest.webp'; qi.alt = ''; hd.appendChild(qi);
      hd.appendChild(el('b', 'grow', 'Mini quest'));
      const cnt = el('span', 'muted small'); hd.appendChild(cnt);
      qb.appendChild(hd);
      const upd = () => { cnt.textContent = q.done.length + '/' + r.tips.length; };
      r.tips.forEach((t, i) => {
        const lab = el('label', 'wn-item');
        const cb = el('input'); cb.type = 'checkbox'; cb.checked = q.done.includes(i);
        lab.classList.toggle('done', cb.checked);
        cb.addEventListener('change', () => {
          q.done = q.done.filter((x) => x !== i); if (cb.checked) q.done.push(i);
          lab.classList.toggle('done', cb.checked);
          store.set('gq.quest', JSON.stringify(q)); upd(); render();
          if (cb.checked && q.done.length === r.tips.length) {
            const G = window.CGMHubGame;
            if (G) { G.toast(p.who + ' quest done! 🎉'); G.confetti(); } else HS.toast('Quest done! 🎉');
          }
        });
        lab.appendChild(cb); lab.appendChild(el('span', null, t));
        qb.appendChild(lab);
      });
      upd();
      c.appendChild(qb);
      const acts = r.actions.filter((k) => ACT[k]).map((k) => ACT[k]());
      if (acts.length) { const row = el('div', 'hs-actions'); acts.forEach((b) => row.appendChild(b)); c.appendChild(row); }
      // talk it through with Lumi (or let Spike / Dip have a go first)
      const chat = el('div', 'wn-chat');
      chat.appendChild(el('div', 'muted small', 'Want to talk it through?'));
      const crow = el('div', 'hs-actions');
      chatPrompts(p, v).forEach((cp) => crow.appendChild(btn(cp.label, '', () => {
        HS.close();
        if (!window.CGMHubCoach) return;
        window.CGMHubCoach.open(); window.CGMHubCoach.send(cp.text, cp.shown);
      })));
      chat.appendChild(crow);
      c.appendChild(chat);
      c.appendChild(el('p', 'muted small', 'Tips only. For doses, use the calculator and your care team’s plan.'));
    }, 'wn-sheet ' + (p.mood === 'dip' ? 'hs-low' : p.mood === 'spike' ? 'hs-high' : ''));
  }
  box.addEventListener('click', openWhatNow);
  C.hooks.render.push(render);

  const tog = C.$('gq-buddy-toggle');
  if (tog) {
    tog.checked = store.get('gq.buddy', '1') !== '0';
    tog.addEventListener('change', () => { store.set('gq.buddy', tog.checked ? '1' : '0'); render(); });
  }
  window.GlycoBuddy = Object.assign({ render, applyTheme, openWhatNow }, api);
})();
