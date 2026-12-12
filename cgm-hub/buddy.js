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

  // d: { mg, dir, stale, ageMin, low, high (mg/dL), alert: {kind, mins} | null, hour, recent: [{t, mg}] newest first, now, fmt }
  function pick (d) {
    if (!d || d.mg == null) return null;
    const fmt = d.fmt || ((mg) => String(Math.round(mg)));
    const v = fmt(d.mg);
    const fast = d.dir === 'DoubleDown' || d.dir === 'SingleDown';
    if (d.stale) return { who: 'Lumi', mood: 'lumi', img: 'lumi-face', text: `I can’t see a new reading for ${d.ageMin} min. → Check your sensor and phone are close together.` };
    if (d.mg < URGENT_LOW) return { who: 'Dip', mood: 'dip', urgent: true, img: 'dip-urgent', text: `Zzz… you’re really low (${v}). → 15 g fast carbs NOW, recheck in 15 min. Get help if you need it.` };
    if (d.mg < d.low) return { who: 'Dip', mood: 'dip', img: 'dip-face', text: `Feeling sleepy? You’re low (${v}). → 15 g fast carbs 🧃, recheck in 15 min.` };
    if (d.alert && d.alert.kind === 'low') return { who: 'Dip', mood: 'dip', img: 'dip-wave', text: `I’m on my way… could be low in ~${d.alert.mins} min. → A small snack now can stop me.` };
    if (d.mg > URGENT_HIGH) return { who: 'Spike', mood: 'spike', urgent: true, img: 'spike-panic', text: `WHOA, I’m way up at ${v}! → Drink water, check ketones if you feel sick. Correction: use the calculator.` };
    if (d.mg > d.high) return { who: 'Spike', mood: 'spike', img: 'spike-face', text: `Hehe, I snuck in at ${v}! 😜 → A walk or water helps. Correction: use the calculator.` };
    if (d.alert && d.alert.kind === 'high') return { who: 'Spike', mood: 'spike', img: 'spike-wave', text: `Hi! I’ll be here in ~${d.alert.mins} min 👋 → Did that food get a bolus?` };

    // in range: who did you just beat, and for how long have you been steady?
    const recent = d.recent || [];
    const out = recent.find((e) => e.mg < d.low || e.mg > d.high);
    const sinceOut = out ? d.now - out.t : (recent.length ? d.now - recent[recent.length - 1].t : 0);
    if (fast) return { who: 'Lumi', mood: 'lumi', img: 'lumi-alert', text: `Dropping fast at ${v}! → Keep fast carbs handy in case Dip shows up.` };
    if (out && sinceOut <= 45 * MIN) {
      return out.mg > d.high
        ? { who: 'Spike', mood: 'spike', img: 'spike-tamed', text: 'Okay, okay, I’m going! 👋 → Back in range. Nice work 💚' }
        : { who: 'Dip', mood: 'dip', img: 'dip-tamed', text: 'Bye… thanks for the juice 🧃 → Back in range 💚' };
    }
    if (sinceOut >= 3 * HOUR) {
      const h = Math.floor(sinceOut / HOUR);
      return { who: 'Lumi', mood: 'lumi', img: 'lumi-cheer', text: `${h >= 24 ? '24+' : h} h in range! 🎉 Spike and Dip can’t catch you.` };
    }
    if (d.hour >= 22 || d.hour < 6) return { who: 'Lumi', mood: 'lumi', img: 'lumi-sleepy', text: `Steady at ${v}. Sleep well, I’ll keep watch 🌙` };
    return { who: 'Lumi', mood: 'lumi', img: 'lumi-face', text: `Steady at ${v}. I’ve got your back ✨` };
  }

  const api = { pick, URGENT_LOW, URGENT_HIGH };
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

  function render () {
    const on = store.get('gq.buddy', '1') !== '0';
    const cur = C.entries[0];
    if (!on || !cur) { box.hidden = true; return; }
    const ageMs = Date.now() - cur.t;
    const a = C.lastAlert;
    const alert = a && (a.kind === 'low' || a.kind === 'high') && a.hit ? { kind: a.kind, mins: Math.max(1, Math.round((a.hit.t - Date.now()) / C.MIN)) } : null;
    const now = Date.now();
    const p = pick({
      mg: cur.mg, dir: cur.dir, stale: ageMs > 12 * C.MIN, ageMin: Math.round(ageMs / C.MIN),
      low: C.toMg(C.S.low), high: C.toMg(C.S.high), alert, hour: new Date().getHours(),
      recent: C.entries.filter((e) => now - e.t <= 26 * C.HOUR), now, fmt: (mg) => C.fmtBG(mg),
    });
    if (!p) { box.hidden = true; return; }
    box.hidden = false;
    box.className = 'buddy ' + p.mood + (p.urgent ? ' urgent' : '');
    const img = C.$('buddy-img');
    if (img.getAttribute('src') !== 'img/' + p.img + '.webp') img.src = 'img/' + p.img + '.webp';
    C.$('buddy-who').textContent = p.who;
    C.$('buddy-text').textContent = p.text;
    box.setAttribute('aria-label', p.who + ' says: ' + p.text + '. Tap to ' + (p.mood === 'lumi' ? 'chat with Lumi' : 'see what to do'));
    if (p.img !== lastKey) { box.classList.remove('pop'); void box.offsetWidth; box.classList.add('pop'); lastKey = p.img; }
  }
  box.addEventListener('click', () => {
    const banner = C.$('forecast-banner');
    if (box.classList.contains('lumi') || !banner || banner.hidden) { if (window.CGMHubCoach) window.CGMHubCoach.open(); return; }
    banner.click(); // low / high: the same "what to do" sheet as the banner
  });
  C.hooks.render.push(render);

  const tog = C.$('gq-buddy-toggle');
  if (tog) {
    tog.checked = store.get('gq.buddy', '1') !== '0';
    tog.addEventListener('change', () => { store.set('gq.buddy', tog.checked ? '1' : '0'); render(); });
  }
  window.GlycoBuddy = Object.assign({ render, applyTheme }, api);
})();
