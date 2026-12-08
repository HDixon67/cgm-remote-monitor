/* CGM Hub: 📈 Insights → Patterns. One ranked feed of collapsible cards that merges
 *  - 🔬 Why it happens (spikes / dips grouped by time of day, with what showed up with them and your lab tags),
 *  - 💡 the pattern finder (insights.js) and
 *  - 🥴 lows (lows.js: when, what came before, rebound highs after treats).
 * Each card: title + count + one key number; open it for possible clues and one small
 * experiment you can pin to Goals. Follows the period in the Insights header. */
(function () {
  'use strict';
  const C = window.CGMHubCore;
  if (!C) return;
  const { $, el, HOUR, DAY } = C;
  const TODN = { night: 'Overnight', morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', late: 'Late-night' };
  const TODH = { night: 3, morning: 8, afternoon: 14, evening: 19, late: 23 };
  const MIN_DAYS = 7;
  let tok = 0;
  const pct = (k, n) => Math.round((k / Math.max(1, n)) * 100);
  const r1 = (v) => Math.round(v * 10) / 10;
  const ask = () => (C.S.selfAdjust ? '' : ' Check with your care team first.');

  // the setting in effect at that time of day today
  function setAt (kind, tod) { const d = new Date(); d.setHours(TODH[tod] || 12, 0, 0, 0); const v = C.valueNow ? C.valueNow(kind, d) : null; return v ? v.v : null; }

  // one small, low-friction thing to try for a group of swings
  function experimentFor (g, W) {
    const when = TODN[g.tod].toLowerCase();
    const hyp = (g.hyp || [])[0];
    const icr = setAt('ratio', g.tod), isf = setAt('isf', g.tod);
    const stepIsf = C.mmol() ? 0.5 : 10;
    if (hyp) {
      if (hyp.key === 'icr_strong' && icr) return { text: `Soften ${when} ICR from 1:${r1(icr)} to 1:${r1(icr + 1)} for 3 days.` + ask(), why: 'Dips after meals with nothing else going on' };
      if (hyp.key === 'icr_weak' && icr && icr > 2) return { text: `Strengthen ${when} ICR from 1:${r1(icr)} to 1:${r1(icr - 1)} for 3 days.` + ask(), why: 'Spikes after meals that started in range' };
      if (hyp.key === 'isf_strong' && isf) return { text: `Soften ${when} ISF from ${r1(isf)} to ${r1(isf + stepIsf)} for 3 days.` + ask(), why: 'Corrections dropping you further than expected' };
      if (hyp.key === 'isf_weak' && isf && isf > stepIsf) return { text: `Strengthen ${when} ISF from ${r1(isf)} to ${r1(isf - stepIsf)} for 3 days.` + ask(), why: 'Corrections not bringing you down enough' };
      if (/^basal/.test(hyp.key)) return { text: 'Run the 🌙 Basal check (Explore) for 3 quiet nights: no food or rapid insulin 4 h before bed.', why: 'Nothing logged explains these' };
      if (hyp.key === 'unlogged') return { text: `Log every snack and drink in the ${when} for 3 days, even small ones.`, why: 'Nothing logged before these' };
    }
    const top = (g.contrib || [])[0];
    const k = top && top.key;
    const T = {
      latebolus: `Bolus 15 min before ${when} meals for 3 days.`, nobolus: `Keep your pen where you eat and log the ${when} dose with the meal for 3 days.`,
      highfat: `Try splitting the bolus for high-fat ${when} meals for 3 days (part now, part 1–2 h later).` + ask(),
      exercise: g.kind === 'dip' ? 'Have a carb + protein snack after workouts for 3 days.' : 'Note how hard each workout was for 3 days (hard sessions can push you up).',
      sleep: 'Aim for bed 30 min earlier for 3 nights, then compare.', stacked: 'Check insulin on board on Home before any correction for 3 days.',
      rebound: 'Treat lows with 15 g, wait 15 min, then re-check for 3 days.', stress: `Take 3 slow breaths before ${when} meals and note stress in the lab for 3 days.`,
      ateless: `Bolus for what’s on the plate after the first few bites at ${when} meals for 3 days.`, atemore: 'Scan or search the carbs for 3 days to double-check counts.',
    };
    if (k && T[k]) return { text: T[k], why: W.labelOf(k)[1] + ' showed up with ' + top.k + ' of ' + g.n };
    return { text: `Tag the next 3 ${when} ${g.kind === 'dip' ? 'dips' : 'spikes'} in the 🔬 Scientist lab.`, why: 'More tags = clearer clues' };
  }
  function pinButton (id, title, icon, text) {
    const G = window.CGMHubGame;
    const cur = G && G.experiment;
    const running = cur && !cur.finished && cur.id === id;
    const b = el('button', 'btn slim ix-pin' + (running ? '' : ' primary'), running ? '📌 Pinned: open Goals' : '📌 Pin to Goals'); b.type = 'button';
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (G) G.startExperiment({ id, title, icon, experiment: text }); });
    if (!G) b.hidden = true;
    return b;
  }
  function expBox (exp, id, title, icon) {
    const box = el('div', 'ix-exp');
    box.appendChild(el('div', 'ix-exp-k', '🧪 Experiment to try'));
    box.appendChild(el('p', null, exp.text));
    if (exp.why) box.appendChild(el('div', 'muted small', 'Why: ' + exp.why));
    box.appendChild(pinButton(id, title, icon, exp.text));
    return box;
  }
  // collapsible card
  function card (o) {
    const d = el('details', 'card ix-card ix-pat-card sev-' + (o.sev || 1));
    const s = el('summary');
    const t = el('div', 'ix-pat-t');
    t.appendChild(el('b', null, o.icon + ' ' + o.title + (o.count ? ' · ' + o.count : '')));
    if (o.stat) t.appendChild(el('span', 'muted small', o.stat));
    s.appendChild(t);
    s.appendChild(el('span', 'ix-chev', '⌄'));
    d.appendChild(s);
    const body = el('div', 'ix-pat-body');
    o.fill(body);
    d.appendChild(body);
    return d;
  }
  const clueList = (body, items) => {
    if (!items.length) return;
    body.appendChild(el('div', 'ix-pat-h', 'Possible clues'));
    const ul = el('ul', 'ix-clues');
    items.forEach((x) => ul.appendChild(el('li', null, x)));
    body.appendChild(ul);
  };

  // ---------- 🔬 swings grouped by time of day ----------
  function swingCards (list, W) {
    const a = W.analyze(list);
    const out = [];
    const L54 = 54, H250 = 250;
    for (const g of a.groups) {
      const dip = g.kind === 'dip';
      const all = dip ? a.dips : a.spikes;
      const extreme = g.swings.filter((s) => (dip ? s.mg < L54 : s.mg > H250)).length;
      const id = 'why_' + g.kind + '_' + g.tod;
      const title = TODN[g.tod] + (dip ? ' Dips' : ' Spikes');
      const exp = experimentFor(g, W);
      out.push({ score: g.n * (dip ? 1.6 : 1) + extreme, icon: dip ? '📉' : '📈', title, count: g.n + ' events', sev: dip ? 3 : 2,
        stat: pct(g.n, all) + '% of ' + (dip ? 'dips' : 'spikes') + (extreme ? ' · ' + extreme + (dip ? ' under ' : ' over ') + C.fmtBG(dip ? L54 : H250) + ' ' + C.unitLabel() : '') + ' · ' + W.CONF[g.conf],
        fill: (body) => {
          const clues = [];
          const meal = g.swings.filter((s) => s.meal && s.meal.units > 0 && s.meal.mins <= 240).length;
          const icr = setAt('ratio', g.tod);
          const hypK = (g.hyp || []).map((h) => h.key);
          if (meal >= 2) clues.push('🍽️ Meal bolus within 4 h (' + meal + '/' + g.n + ')' + (hypK.includes('icr_strong') && icr ? ': ICR 1:' + r1(icr) + ' may be strong' : hypK.includes('icr_weak') && icr ? ': ICR 1:' + r1(icr) + ' may be weak' : ''));
          for (const c of g.contrib.slice(0, 4)) { if (c.key === 'unknown') continue; const l = W.labelOf(c.key); clues.push(l[0] + ' ' + l[1] + ' (' + c.k + '/' + g.n + ')'); }
          // your Scientist lab tags, incl. "not sure" (often a sign a setting has drifted for that time)
          const tags = {};
          g.swings.forEach((s) => (s.tags || []).forEach((t) => { tags[t] = (tags[t] || 0) + 1; }));
          const tagTxt = Object.entries(tags).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([k, n]) => (k === 'unknown' ? '🤷 Not sure' : W.labelOf(k)[0] + ' ' + W.labelOf(k)[1]) + ' (' + n + ')');
          if (tagTxt.length) clues.push('🏷️ Your tags: ' + tagTxt.join(', '));
          if ((tags.unknown || 0) >= 2) clues.push('🤷 You weren’t sure ' + tags.unknown + '× at this time. When nothing explains it, the ' + (dip ? 'dose' : 'dose') + ' settings for the ' + TODN[g.tod].toLowerCase() + ' may have drifted.');
          for (const h of g.hyp || []) clues.push('💡 ' + h.text + ' (' + h.k + ' of ' + h.n + ' with nothing else going on). ' + h.alt);
          if (g.unexplained) clues.push('❔ ' + g.unexplained + ' of ' + g.n + ' had nothing the app could point to.');
          clueList(body, clues);
          body.appendChild(expBox(exp, id, title, dip ? '📉' : '📈'));
          const ex = el('details', 'why-more'); ex.appendChild(el('summary', null, 'See them (' + Math.min(8, g.swings.length) + ')'));
          g.swings.slice(0, 8).forEach((s) => {
            const r = el('button', 'ix-ex-row small'); r.type = 'button';
            r.textContent = (dip ? '📉 ' : '📈 ') + C.fmtBG(s.mg) + ' · ' + new Date(s.start).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' ' + C.clockTime(s.start);
            r.addEventListener('click', () => window.CGMHubMini && window.CGMHubMini.open(title, s.start - 3 * HOUR, Math.min(Date.now(), s.end + 2 * HOUR), { mark: s.t }));
            ex.appendChild(r);
          });
          body.appendChild(ex);
        } });
    }
    return out;
  }

  // ---------- 🥴 lows + rebound highs ----------
  function lowCards (r) {
    const out = [];
    if (r.lows.length >= 2) {
      const top = r.causes[0];
      const T = window.CGMHubLows.TOD;
      const peak = r.tod.slice().sort((x, y) => y[2] - x[2])[0];
      out.push({ score: r.lows.length * 1.2 + r.severe * 2, icon: '🥴', title: 'Lows overview', count: r.lows.length + ' lows', sev: r.severe ? 3 : 2,
        stat: r1(r.perWeek) + '/week · ' + (r.minutes >= 90 ? r1(r.minutes / 60) + ' h' : r.minutes + ' min') + ' low' + (r.severe ? ' · ' + r.severe + ' under ' + C.fmtBG(54) : ''),
        fill: (body) => {
          const clues = [];
          if (peak && peak[2]) clues.push('🕐 Most in the ' + peak[1].replace(/^\S+\s/, '').toLowerCase() + ' (' + peak[2] + '/' + r.lows.length + ')');
          for (const c of r.causes.slice(0, 3)) clues.push(c[1] + ': ' + c[2]);
          if (r.symptoms.length) clues.push('🩺 Symptoms you logged: ' + r.symptoms.slice(0, 3).map(([n, k]) => n + ' ×' + k).join(', '));
          clueList(body, clues);
          window.CGMHubLows.tips(r).slice(0, 2).forEach((t) => body.appendChild(el('p', 'ex-verdict warn small', t)));
          const txt = top && top[0] === 'night' ? 'Keep fast sugar by your bed and check before sleep for 3 nights.' : top && top[0] === 'corr' ? 'Before any correction for 3 days, check insulin on board on Home.' : top && top[0] === 'exercise' ? 'Have a carb + protein snack after workouts for 3 days.' : 'Keep a small snack ready 2–3 h after meals for 3 days.';
          body.appendChild(expBox({ text: txt }, 'lows_' + (top ? top[0] : 'any'), 'Fewer lows', '🥴'));
          const go = el('button', 'link small', '🔎 Explore: when do I go low? →'); go.type = 'button';
          go.addEventListener('click', () => window.CGMHubExplore && window.CGMHubExplore.ask('When do I go low?'));
          body.appendChild(go);
          void T;
        } });
    }
    if (r.bounce >= 2) {
      const worst = r.treats.filter((t) => t.bounce).sort((x, y) => y.bounce - x.bounce)[0];
      out.push({ score: r.bounce * 1.1, icon: '📈', title: 'Rebound Highs After Treats', count: r.bounce + ' of ' + r.used.length + ' treats', sev: 2,
        stat: worst ? worst.name + (worst.r30 != null ? ' avg ' + (worst.r30 >= 0 ? '+' : '−') + C.fmtBG(Math.abs(worst.r30)) + ' at 30m' : '') + ' · ' + worst.bounce + '/' + worst.bounceOf + ' went high' : '',
        fill: (body) => {
          clueList(body, r.treats.slice(0, 4).map((t) => '🍬 ' + t.name + ' (' + t.n + '×, ' + (t.carbs != null ? Math.round(t.carbs) + ' g' : '?') + '): ' + (t.bounceOf ? t.bounce + '/' + t.bounceOf + ' went high' : 'no rebound data')));
          body.appendChild(expBox({ text: 'Treat with 15 g, wait the full 15 min, then re-check before having more, for 3 days.', why: 'Rebounds usually mean a bit too much, or too soon' }, 'rebound', 'Gentler low treatments', '🍬'));
          const go = el('button', 'link small', '🔎 Explore: which low treats work best? →'); go.type = 'button';
          go.addEventListener('click', () => window.CGMHubExplore && window.CGMHubExplore.ask('Which low treats work best?'));
          body.appendChild(go);
        } });
    }
    return out;
  }

  // ---------- 💡 pattern finder ----------
  function insightCards (res, skip) {
    return (res.insights || []).filter((i) => i.sev > 0 && i.id !== 'goal' && i.id !== 'progress' && !skip.has(i.id)).map((ins) => ({
      score: ins.sev * 4 + (ins.hits || 0), icon: ins.icon, title: ins.title, count: ins.dots ? ins.hits + '/' + ins.dots.filter((x) => x.hit !== null).length + ' days' : '', sev: ins.sev,
      stat: (ins.what || '').length > 90 ? ins.what.slice(0, 88).replace(/\s\S*$/, '') + '…' : ins.what,
      fill: (body) => {
        body.appendChild(el('p', 'small', ins.what));
        clueList(body, ins.causes || []);
        if (ins.levers && window.CGMHubTune) { const ex = el('div', 'ix-exp'); window.CGMHubTune.renderLevers(ex, ins); body.appendChild(ex); }
        else if (ins.experiment) body.appendChild(expBox({ text: ins.experiment }, ins.id, ins.title, ins.icon));
        if (ins.tries && ins.tries.length) { const d = el('details', 'why-more'); d.appendChild(el('summary', null, '💡 Other ideas')); const ul = el('ul'); ins.tries.forEach((t) => ul.appendChild(el('li', 'small', t))); d.appendChild(ul); body.appendChild(d); }
      },
    }));
  }

  async function render (p) {
    const box = $('ix-pat');
    if (!box) return;
    p = p || (window.CGMHubHistory && window.CGMHubHistory.period());
    if (!p || p.tab !== 'patterns') return;
    const my = ++tok;
    const b = p.b, a = Math.min(p.a, b - MIN_DAYS * DAY);
    $('ix-pat-status').textContent = 'Looking for patterns…';
    box.textContent = '';
    const W = window.CGMHubWhy, I = window.CGMHubInsights, Lw = window.CGMHubLows;
    let swings = [], res = { insights: [] }, lows = null;
    try {
      const d = await I.loadData(a, b);
      let health = [];
      try { health = window.CGMHubHealth ? await window.CGMHubHealth.load(a, b) : []; } catch (e) { /* none */ }
      if (W) swings = await W.scanRange(a, b);
      res = I.analyze(d.series, d.trs, { a, b, health });
      if (Lw) lows = Lw.compute(d.series, d.trs);
    } catch (e) { if (my === tok) $('ix-pat-status').textContent = 'Couldn’t load your data (offline?).'; return; }
    if (my !== tok) return;
    const cards = [];
    const sw = W ? swingCards(swings, W) : [];
    cards.push(...sw);
    if (lows) cards.push(...lowCards(lows));
    // the pattern finder repeats some of these by time block: keep the richer swing card
    const skip = new Set(sw.length ? ['lowblock', 'toughhigh'] : []);
    if (lows && lows.bounce >= 2) skip.add('rebound');
    cards.push(...insightCards(res, skip));
    cards.sort((x, y) => y.score - x.score);
    const days = Math.round((b - a) / DAY);
    $('ix-pat-status').textContent = (p.days < MIN_DAYS ? 'Patterns need a week, so this looks at the last ' + days + ' days. ' : '') +
      (cards.length ? cards.length + ' pattern' + (cards.length === 1 ? '' : 's') + ', most important first. Tap one to see clues and a small experiment.' : '');
    if (!cards.length) { box.appendChild(el('p', 'ok-note', '🎉 No repeating patterns in ' + days + ' days. Keep logging meals and doses and tagging swings in the 🔬 Scientist lab.')); return; }
    cards.forEach((c, i) => { const n = card(c); if (i === 0) n.open = true; box.appendChild(n); });
  }

  if (window.CGMHubHistory) window.CGMHubHistory.onChange((p) => { if (p.tab === 'patterns' && !$('view-trends').hidden) render(p); });
  C.hooks.logSaved.push(() => { if (!$('view-trends').hidden) render(); });
  window.CGMHubPatterns = { render };
})();
