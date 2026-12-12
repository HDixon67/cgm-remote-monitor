/* CGM Hub 💬 Coach: chat with Claude about your own numbers.
 *
 * - Uses your own Anthropic API key (Settings → Connections → Claude coach). The key stays on
 *   this phone; questions and a summary of your recent data go to Anthropic to get an answer.
 * - Sees: current BG and trend, insulin/carbs on board, the last 24 h of readings (every
 *   15 min), the last 48 h of logs, 14-day stats and your calculator settings.
 * - Never gives insulin doses: the bolus calculator always does that. Lows come first.
 * - 📷 food photos: estimates carbs as a range.
 */
(function () {
  const SDK_URL = 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.14.0/+esm';
  const MODELS = {
    haiku: { id: 'claude-haiku-5-5', name: 'Haiku 5.5', note: 'fastest, about 0.1¢ a message' },
    sonnet: { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', note: 'smarter, about 1–2¢ a message' },
    opus: { id: 'claude-opus-5-5', name: 'Opus 5.5', note: 'smartest, about 3–5¢ a message' },
  };
  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const SNAPSHOT_MAX_AGE = 20 * MIN;

  const SYSTEM = [
    'You are the coach inside CGM Hub, a personal app for someone with type 1 diabetes who uses a Dexcom G7 CGM, Nightscout and injections. They live in Canada and use mmol/L unless the data says otherwise. They have ADHD.',
    '',
    'How to answer:',
    '- Short. Lead with the answer in one sentence, then at most 4 short bullets. End with one suggested next step when useful.',
    '- Plain words, warm and encouraging, no lectures or guilt. No tables, no headings.',
    '- Use their real numbers from the data below. Say when you are guessing or the data is thin.',
    '- Ask one short question back if you need something to answer well.',
    '',
    'Safety rules (always):',
    '- Never tell them a number of insulin units to take, and never suggest changing carb ratio, sensitivity (ISF), basal or targets. For doses say "use the bolus calculator"; for setting changes say "worth checking with your diabetes team". You may explain how insulin on board, carbs or the calculator work.',
    '- If their current reading is low or dropping fast toward low, start with: treat the low first (about 15 g fast carbs, recheck in 15 minutes). Keep everything else brief.',
    '- For very high readings with feeling unwell, nausea or vomiting, mention checking ketones and contacting their diabetes team or emergency care. For anything that sounds urgent, say to get help.',
    '- You are a coach, not a doctor. Do not diagnose.',
    '',
    'Food photos: name what you see, give carbs per item and a total as a range (for example 45–60 g), and say how sure you are. Suggest the label or the app\'s food search when precision matters. They then enter the carbs in the bolus calculator themselves.',
  ].join('\n');

  // ---------- pure helpers (also used by tests) ----------
  function hhmm (t) { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
  function dayTag (t, now) {
    const a = new Date(t); a.setHours(0, 0, 0, 0);
    const b = new Date(now); b.setHours(0, 0, 0, 0);
    const d = Math.round((b - a) / DAY);
    return d === 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago';
  }
  const r1 = (x) => Math.round(x * 10) / 10;

  // d: { now, units, fmt(mg)->string, entries (newest first {t,mg,dir}), treatments [{t,carbs,insulin,label,eventType}],
  //      ob {iob,cob}, settings {low,high,ratio,isf,target,dia}, stats14 }
  function buildContext (d) {
    const now = d.now, fmt = d.fmt;
    const out = [];
    const cur = d.entries[0];
    out.push('Now: ' + new Date(now).toString().slice(0, 21) + ' (their local time).');
    if (cur) {
      const ago = Math.round((now - cur.t) / MIN);
      const ch = cur.rate != null ? ` (${cur.rate < 0 ? '-' : '+'}${fmt(Math.abs(cur.rate * 5))} per 5 min)` : '';
      out.push(`Current reading: ${fmt(cur.mg)} ${d.units}, trend ${cur.dir || 'unknown'}${ch}, ${ago} min old.`);
    } else out.push('Current reading: none.');
    if (d.ob) out.push(`On board now: insulin ${r1(d.ob.iob || 0)} u, carbs ${Math.round(d.ob.cob || 0)} g.`);
    const s = d.settings || {};
    out.push(`Target range: ${s.low}–${s.high} ${d.units}. Calculator settings: carb ratio 1u:${s.ratio}g, sensitivity ${s.isf} ${d.units}/u, target ${s.target}, insulin active ${s.dia} h.`);
    if (d.stats14) {
      const x = d.stats14;
      out.push(`Last 14 days: ${Math.round(x.pIn)}% in range, ${Math.round(x.pLow)}% low, ${Math.round(x.pHigh)}% high, average ${fmt(x.mean)}, ${x.lows ? x.lows.count : 0} lows.`);
    }
    // readings: one per 15 minutes over the last 24 h, oldest first
    const pts = [];
    let slot = -1;
    for (let i = d.entries.length - 1; i >= 0; i--) {
      const e = d.entries[i];
      if (now - e.t > DAY) continue;
      const k = Math.floor(e.t / (15 * MIN));
      if (k === slot) continue;
      slot = k; pts.push(e);
    }
    if (pts.length) {
      out.push('', `Readings, last 24 h (${d.units}, every 15 min, oldest first):`);
      let line = [], tag = '';
      for (const e of pts) {
        const tg = dayTag(e.t, now);
        if (tg !== tag) { if (line.length) out.push(tag + ': ' + line.join(', ')); line = []; tag = tg; }
        line.push(hhmm(e.t) + ' ' + fmt(e.mg));
      }
      if (line.length) out.push(tag + ': ' + line.join(', '));
    }
    const trs = (d.treatments || []).filter((t) => now - t.t <= 2 * DAY && t.t <= now + HOUR).sort((a, b) => a.t - b.t);
    out.push('', 'Logs, last 48 h (oldest first):');
    if (!trs.length) out.push('none logged');
    for (const t of trs) {
      const bits = [];
      if (t.carbs) bits.push(Math.round(t.carbs) + ' g carbs');
      if (t.insulin) bits.push(r1(t.insulin) + ' u insulin' + (t.basal ? ' (basal)' : ''));
      out.push(`- ${dayTag(t.t, now)} ${hhmm(t.t)}: ${t.label || t.eventType || 'entry'}${bits.length ? ' — ' + bits.join(', ') : ''}`);
    }
    return out.join('\n');
  }

  // tiny, safe markdown: escape everything, then **bold** and "- " bullets
  function renderMd (text) {
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const lines = esc(text).split('\n');
    let html = '', inList = false;
    for (const raw of lines) {
      const line = raw.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
      const m = /^\s*(?:[-*•]|\d+\.)\s+(.*)$/.exec(line);
      if (m) { if (!inList) { html += '<ul>'; inList = true; } html += '<li>' + m[1] + '</li>'; continue; }
      if (inList) { html += '</ul>'; inList = false; }
      if (line.trim()) html += '<p>' + line + '</p>';
    }
    if (inList) html += '</ul>';
    return html;
  }

  const api = { buildContext, renderMd, SYSTEM, MODELS };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ---------- browser ----------
  const C = window.CGMHubCore;
  const $ = (id) => document.getElementById(id);
  let Anthropic = null, client = null, clientKey = '';
  let history = []; // Anthropic message params
  let snapshot = '', snapAt = 0, busy = false;
  let pendingImage = null; // {data, media_type, url}

  const modelOf = () => (MODELS[C.S.coachModel] || MODELS.haiku);

  async function getClient () {
    const key = (C.S.claudeKey || '').trim();
    if (!key) throw Object.assign(new Error('nokey'), { nokey: true });
    if (!Anthropic) Anthropic = (await import(SDK_URL)).default;
    if (!client || clientKey !== key) { client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 2 }); clientKey = key; }
    return client;
  }

  function friendlyError (e) {
    if (e && e.nokey) return 'Add your Claude API key first: Settings → Connections → 💬 Claude coach.';
    if (Anthropic && e instanceof Anthropic.AuthenticationError) return 'Claude said the API key didn’t work. Re-paste it in Settings → Connections → 💬 Claude coach.';
    if (Anthropic && e instanceof Anthropic.PermissionDeniedError) return 'That API key isn’t allowed to use this model. Check it in the Claude Console.';
    if (Anthropic && e instanceof Anthropic.RateLimitError) return 'Too many messages at once. Wait a minute and try again.';
    if (Anthropic && e instanceof Anthropic.BadRequestError) return /credit/i.test(e.message || '') ? 'Your Claude credit has run out. Add credit in the Claude Console (Billing).' : 'Claude couldn’t take that request: ' + (e.message || 'bad request');
    if (Anthropic && e instanceof Anthropic.APIConnectionError) return 'Couldn’t reach Claude. Check your internet and try again.';
    if (Anthropic && e instanceof Anthropic.APIError) return 'Claude had a problem (' + (e.status || '?') + '). Try again in a moment.';
    return 'Couldn’t load the coach. Check your internet and try again.';
  }

  function gather () {
    const now = Date.now();
    const S = C.S;
    const entries = C.entries || [];
    const ob = C.onBoard(now);
    const trs = (C.treatments || []).filter((t) => t.kind !== 'period-end').map((t) => ({ t: t.t, carbs: t.carbs, insulin: t.insulin, basal: C.isBasal(t), label: C.treatmentLabel ? C.treatmentLabel(t) : t.notes, eventType: t.eventType }));
    let stats14 = null;
    try { stats14 = C.stats(now - 14 * DAY, now); } catch (e) { /* ignore */ }
    const unitsName = S.units === 'mmol' ? 'mmol/L' : 'mg/dL';
    return {
      now, units: unitsName, fmt: (mg) => C.fmtBG(mg), entries, treatments: trs, ob, stats14,
      settings: { low: S.low, high: S.high, ratio: S.ratio, isf: S.isf, target: S.target, dia: S.dia },
    };
  }

  function lowNow () {
    const e = (C.entries || [])[0];
    if (!e || Date.now() - e.t > 15 * MIN) return false;
    return e.mg < C.toMg(C.S.low) || (e.mg < C.toMg(C.S.low) + 20 && /down/i.test(e.dir || ''));
  }

  // ---------- UI ----------
  function bubble (role, html, cls) {
    const b = document.createElement('div');
    b.className = 'co-msg co-' + role + (cls ? ' ' + cls : '');
    if (html != null) b.innerHTML = html;
    $('co-log').appendChild(b);
    b.scrollIntoView({ block: 'end' });
    return b;
  }

  function showIntro () {
    $('co-log').innerHTML = '';
    const has = !!(C.S.claudeKey || '').trim();
    bubble('ai', has
      ? '<p>Hi! I can see your readings, logs and settings. Ask me anything, or tap a button below.</p><p class="muted small">I never give insulin doses. Your bolus calculator does that.</p>'
      : '<p>To chat, add your Claude API key in <b>Settings → Connections → 💬 Claude coach</b>.</p>');
    if (lowNow()) bubble('ai', '<p><b>⚠️ You’re low or dropping.</b> Treat first: about 15 g fast carbs, then recheck in 15 minutes.</p>', 'co-warn');
  }

  function open () {
    $('coach-modal').hidden = false;
    document.body.classList.add('modal-open');
    if (!history.length) showIntro();
    setTimeout(() => $('co-input').focus(), 50);
  }
  function close () { $('coach-modal').hidden = true; document.body.classList.remove('modal-open'); }
  function reset () { history = []; snapshot = ''; snapAt = 0; clearImage(); showIntro(); }

  function clearImage () { pendingImage = null; $('co-attach').hidden = true; $('co-attach').innerHTML = ''; $('co-input').placeholder = 'Ask anything…'; }

  function readImage (file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const k = Math.min(1, 1568 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const dataUrl = c.toDataURL('image/jpeg', 0.85);
        URL.revokeObjectURL(url);
        resolve({ media_type: 'image/jpeg', data: dataUrl.split(',')[1], url: dataUrl });
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
      img.src = url;
    });
  }

  async function send (text, shown) {
    if (busy) return;
    text = (text || '').trim();
    if (!text && !pendingImage) return;
    if (!text && pendingImage) text = 'What’s in this food, and about how many carbs?';
    if (!(C.S.claudeKey || '').trim()) { bubble('ai', renderMd(friendlyError({ nokey: true })), 'co-err'); return; }
    busy = true; $('co-send').disabled = true;

    const now = Date.now();
    let update = null;
    if (!snapshot || now - snapAt > SNAPSHOT_MAX_AGE) {
      const fresh = buildContext(gather());
      if (history.length) update = 'Updated data from the app (newer than the data at the start of this chat):\n' + fresh;
      else snapshot = fresh;
      snapAt = now;
    }

    const content = [];
    const ub = bubble('me', '');
    if (pendingImage) {
      content.push({ type: 'image', source: { type: 'base64', media_type: pendingImage.media_type, data: pendingImage.data } });
      const im = document.createElement('img'); im.src = pendingImage.url; im.alt = 'Your photo'; ub.appendChild(im);
    }
    content.push({ type: 'text', text });
    const p = document.createElement('p'); p.textContent = shown || text; ub.appendChild(p);
    history.push({ role: 'user', content });
    let added = 1;
    if (update) { history.push({ role: 'system', content: update }); added = 2; }
    clearImage();
    $('co-input').value = '';

    const ab = bubble('ai', '<p class="muted co-typing">Thinking…</p>');
    let got = '';
    try {
      const cl = await getClient();
      const m = modelOf();
      const stream = cl.messages.stream({
        model: m.id,
        max_tokens: 8000,
        output_config: { effort: 'low' },
        cache_control: { type: 'ephemeral' },
        system: [
          { type: 'text', text: SYSTEM },
          { type: 'text', text: 'Their data (from the app, at the start of this chat):\n' + snapshot },
        ],
        messages: history,
      });
      stream.on('text', (delta) => { got += delta; ab.innerHTML = renderMd(got); ab.scrollIntoView({ block: 'end' }); });
      const final = await stream.finalMessage();
      if (final.stop_reason === 'refusal') {
        got = got || 'I can’t help with that one. Try asking another way.';
        ab.innerHTML = renderMd(got);
      } else if (!got) {
        got = '(No answer came back. Try again.)'; ab.innerHTML = renderMd(got);
      }
      if (final.stop_reason === 'max_tokens') ab.insertAdjacentHTML('beforeend', '<p class="muted small">(Cut off. Ask “keep going” for the rest.)</p>');
      history.push({ role: 'assistant', content: final.content }); // unchanged, thinking blocks included
    } catch (e) {
      history.splice(history.length - added, added); // drop the unanswered question so the chat stays valid
      if (update) snapAt = 0;
      ab.classList.add('co-err');
      ab.innerHTML = renderMd(friendlyError(e));
    } finally {
      busy = false; $('co-send').disabled = false;
    }
  }

  async function testKey () {
    const msg = 'coach-msg';
    C.showMsg(msg, 'Checking your key…', 'ok');
    try {
      const cl = await getClient();
      await cl.messages.create({ model: modelOf().id, max_tokens: 1000, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'Reply with just: OK' }] });
      C.showMsg(msg, '✅ Saved and working. Open 💬 Coach on Home.', 'ok');
    } catch (e) { C.showMsg(msg, friendlyError(e), 'warn'); }
  }

  function init () {
    if (!$('coach-modal')) return;
    $('coach-open').addEventListener('click', open);
    $('co-close').addEventListener('click', close);
    $('co-new').addEventListener('click', reset);
    $('co-form').addEventListener('submit', (ev) => { ev.preventDefault(); send($('co-input').value); });
    $('co-input').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); send($('co-input').value); } });
    document.querySelectorAll('#coach-modal [data-ask]').forEach((b) => b.addEventListener('click', () => send(b.dataset.ask, b.textContent)));
    $('co-photo').addEventListener('click', () => $('co-file').click());
    $('co-file').addEventListener('change', async () => {
      const f = $('co-file').files[0]; $('co-file').value = '';
      if (!f) return;
      try {
        pendingImage = await readImage(f);
        $('co-attach').hidden = false;
        $('co-attach').innerHTML = '';
        const im = document.createElement('img'); im.src = pendingImage.url; im.alt = 'Photo to send';
        const x = document.createElement('button'); x.type = 'button'; x.className = 'link'; x.textContent = 'Remove'; x.addEventListener('click', clearImage);
        $('co-attach').append(im, x);
        $('co-input').placeholder = 'Add a note, or just tap Send';
      } catch (e) { bubble('ai', '<p>Couldn’t open that photo. Try another.</p>', 'co-err'); }
    });

    // settings
    $('set-claude').value = C.S.claudeKey || '';
    $('set-coach-model').value = MODELS[C.S.coachModel] ? C.S.coachModel : 'haiku';
    $('set-claude-save').addEventListener('click', () => {
      C.S.claudeKey = $('set-claude').value.trim();
      C.S.coachModel = $('set-coach-model').value;
      C.saveSettings();
      if (C.S.claudeKey) testKey(); else C.showMsg('coach-msg', 'Cleared. The coach is off.', 'ok');
    });
  }

  window.CGMHubCoach = Object.assign({ open, send, reset }, api);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
