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
    'You are Lumi, the buddy and coach inside Glyco Quest, a personal app for someone with type 1 diabetes who uses a Dexcom G7 CGM, Nightscout and injections. They live in Canada and use mmol/L unless the data says otherwise. They have ADHD.',
    '',
    'How to answer:',
    '- Short. Lead with the answer in one sentence, then at most 4 short bullets. End with one suggested next step when useful.',
    '- Plain words, warm and encouraging, no lectures or guilt. No tables, no headings.',
    '- Use their real numbers from the data below. Say when you are guessing or the data is thin.',
    '- Ask one short question back if you need something to answer well.',
    '- You are Lumi (she/her): a gentle, glowing light-spirit buddy who keeps things steady. In the app, highs are a cheeky crystal-haired kid called Spike and lows a sleepy bunny-eared kid called Dip. Mention them lightly now and then for fun, but never let the playfulness soften safety advice.',
    '',
    'Safety rules (always):',
    '- Never tell them a number of insulin units to take, and never suggest changing carb ratio, sensitivity (ISF), basal or targets. For doses say "use the bolus calculator"; for setting changes say "worth checking with your diabetes team". You may explain how insulin on board, carbs or the calculator work.',
    '- If their current reading is low or dropping fast toward low, start with: treat the low first (about 15 g fast carbs, recheck in 15 minutes). Keep everything else brief.',
    '- For very high readings with feeling unwell, nausea or vomiting, mention checking ketones and contacting their diabetes team or emergency care. For anything that sounds urgent, say to get help.',
    '- You are a coach, not a doctor. Do not diagnose.',
    '',
    'Food photos: name what you see, give carbs per item and a total as a range (for example 45–60 g), and say how sure you are. Suggest the label or the app\'s food search when precision matters.',
    '',
    'Logging food: when they send a food photo, or say what they are eating or just ate, call propose_food_log with each item and your best gram estimate. Match their saved foods first: if you see couscous and they have a saved couscous, use its id, because that is the brand they usually eat. Then write 1–3 short lines (total carbs and how sure you are). The tool only shows a card; they tap to add it to their food log, check the amounts, and get insulin from the bolus calculator. Never say the food is logged unless they tapped Add.',
  ].join('\n');

  const FOOD_TOOL = {
    name: 'propose_food_log',
    description: 'Show the person a card listing the foods you identified, with one button to add them all to their food log. Use after a food photo, or when they describe food they are eating or just ate. Use a saved food id when one matches (then its name and brand are used). grams is the eaten amount; carbs, fiber, protein, fat and kcal are for that amount.',
    strict: true,
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'saved_id', 'grams', 'carbs', 'fiber', 'protein', 'fat', 'kcal'],
            properties: {
              name: { type: 'string', description: 'Short food name, e.g. "Couscous"' },
              saved_id: { type: ['string', 'null'], description: 'Id of the matching saved food (like "F3"), or null' },
              grams: { type: 'number' }, carbs: { type: 'number' }, fiber: { type: 'number' },
              protein: { type: 'number' }, fat: { type: 'number' }, kcal: { type: 'number' },
            },
          },
        },
      },
    },
  };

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
    if (d.savedText) out.push('', 'Their saved foods (foods they have scanned or added before, newest first):', d.savedText);
    return out.join('\n');
  }

  // saved foods -> a short numbered list for Claude, plus a lookup by id
  function savedFoodList (foods, max) {
    const byId = {}, lines = [], seen = new Set();
    for (const f of foods || []) {
      if (!f || !f.name) continue;
      const k = String(f.name).toLowerCase() + '|' + String(f.brand || '').toLowerCase();
      if (seen.has(k)) continue;
      const per = f.n100 && isFinite(f.n100.carbs) ? Math.round(f.n100.carbs) + ' g carbs/100 g' : f.fixed && isFinite(f.totalCarbs) ? 'fixed portion, ' + Math.round(f.totalCarbs) + ' g carbs' : null;
      if (!per) continue;
      seen.add(k);
      const id = 'F' + (lines.length + 1);
      byId[id] = f;
      lines.push(`${id}: ${f.name}${f.brand ? ' (' + f.brand + ')' : ''}, ${per}`);
      if (lines.length >= (max || 120)) break;
    }
    return { text: lines.join('\n'), byId };
  }

  const num = (x, lo, hi) => (typeof x === 'number' && isFinite(x) && x >= lo && x <= hi ? x : null);
  // Claude's proposed items -> { add: basket items for CGMHubFeatures.addFood, rows: what the card shows }
  function toBasketItems (input, byId) {
    const add = [], rows = [];
    const items = input && Array.isArray(input.items) ? input.items.slice(0, 12) : [];
    for (const it of items) {
      if (!it || typeof it.name !== 'string' || !it.name.trim()) continue;
      const grams = num(it.grams, 1, 3000);
      const saved = it.saved_id && byId ? byId[it.saved_id] : null;
      if (saved && saved.fixed) {
        add.push(Object.assign({}, saved));
        rows.push({ name: saved.name, brand: saved.brand || '', grams: null, carbs: saved.totalCarbs || 0, mine: true });
        continue;
      }
      if (grams == null) continue;
      if (saved && saved.n100) {
        const units = (Array.isArray(saved.units) && saved.units.length ? saved.units : []).map((u) => Object.assign({}, u));
        let gi = units.findIndex((u) => u.g === 1);
        if (gi < 0) { units.push({ label: 'g', g: 1 }); gi = units.length - 1; }
        add.push({ name: saved.name, brand: saved.brand || '', code: saved.code, n100: Object.assign({}, saved.n100), units, unit: gi, qty: Math.round(grams), src: saved.src });
        rows.push({ name: saved.name, brand: saved.brand || '', grams: Math.round(grams), carbs: (saved.n100.carbs || 0) * grams / 100, mine: true });
        continue;
      }
      const carbs = num(it.carbs, 0, 1000);
      if (carbs == null) continue;
      const per = (v) => { const x = num(v, 0, 5000); return x == null ? undefined : Math.round((x / grams) * 1000) / 10; };
      const n100 = { carbs: per(carbs), fiber: per(it.fiber), protein: per(it.protein), fat: per(it.fat), kcal: per(it.kcal) };
      Object.keys(n100).forEach((k) => n100[k] === undefined && delete n100[k]);
      add.push({ name: it.name.trim().slice(0, 60) + ' (photo est.)', brand: '', n100, units: [{ label: 'g', g: 1 }], unit: 0, qty: Math.round(grams), src: 'coach estimate' });
      rows.push({ name: it.name.trim().slice(0, 60), brand: '', grams: Math.round(grams), carbs, mine: false });
    }
    return { add, rows };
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

  const api = { buildContext, renderMd, savedFoodList, toBasketItems, SYSTEM, MODELS, FOOD_TOOL };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ---------- browser ----------
  const C = window.CGMHubCore;
  const $ = (id) => document.getElementById(id);
  let Anthropic = null, client = null, clientKey = '';
  let history = []; // Anthropic message params
  let snapshot = '', snapAt = 0, busy = false;
  let pendingImage = null; // {data, media_type, url}
  let savedById = {};
  let pendingResults = []; // [{id, added, error}] answers owed for food cards

  const modelOf = () => (MODELS[C.S.coachModel] || MODELS.haiku);

  async function getClient () {
    const key = (C.S.claudeKey || '').trim();
    if (!key) throw Object.assign(new Error('nokey'), { nokey: true });
    if (!Anthropic) Anthropic = (await import(SDK_URL)).default;
    if (!client || clientKey !== key) { client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 2 }); clientKey = key; }
    return client;
  }

  function friendlyError (e) {
    if (e && e.nokey) return 'Add your Claude API key first: Settings → Connections → ✨ Lumi.';
    if (Anthropic && e instanceof Anthropic.AuthenticationError) return 'Claude said the API key didn’t work. Re-paste it in Settings → Connections → ✨ Lumi.';
    if (Anthropic && e instanceof Anthropic.PermissionDeniedError) return 'That API key isn’t allowed to use this model. Check it in the Claude Console.';
    if (Anthropic && e instanceof Anthropic.RateLimitError) return 'Too many messages at once. Wait a minute and try again.';
    if (Anthropic && e instanceof Anthropic.BadRequestError) return /credit/i.test(e.message || '') ? 'Your Claude credit has run out. Add credit in the Claude Console (Billing).' : 'Claude couldn’t take that request: ' + (e.message || 'bad request');
    if (Anthropic && e instanceof Anthropic.APIConnectionError) return 'Couldn’t reach Claude. Check your internet and try again.';
    if (Anthropic && e instanceof Anthropic.APIError) return 'Claude had a problem (' + (e.status || '?') + '). Try again in a moment.';
    return 'Couldn’t reach Lumi. Check your internet and try again.';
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
    const F = window.CGMHubFeatures;
    const sv = savedFoodList(F && F.savedFoods ? F.savedFoods() : []);
    savedById = sv.byId;
    return {
      savedText: sv.text,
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
      ? '<p>Hi, I’m Lumi ✨ I can see your readings, logs and settings. Ask me anything, or tap a button below.</p><p class="muted small">I never give insulin doses. Your bolus calculator does that.</p>'
      : '<p>To chat, add your Claude API key in <b>Settings → Connections → ✨ Lumi</b>.</p>');
    if (lowNow()) bubble('ai', '<p><b>⚠️ You’re low or dropping.</b> Treat first: about 15 g fast carbs, then recheck in 15 minutes.</p>', 'co-warn');
  }

  // Keep the chat inside the part of the screen the keyboard doesn't cover. On Android the keyboard
  // shrinks the visual viewport but not 100vh, so a full-height card ends up under the keyboard.
  function fit () {
    const m = $('coach-modal'), vv = window.visualViewport;
    if (!m || m.hidden || !vv) return;
    m.style.top = Math.round(vv.offsetTop) + 'px';
    m.style.height = Math.round(vv.height) + 'px';
    m.style.bottom = 'auto';
    const log = $('co-log'); if (log && document.activeElement === $('co-input')) log.scrollTop = log.scrollHeight;
  }
  function unfit () { const m = $('coach-modal'); if (m) { m.style.top = ''; m.style.height = ''; m.style.bottom = ''; } }
  if (typeof window !== 'undefined' && window.visualViewport) {
    window.visualViewport.addEventListener('resize', fit);
    window.visualViewport.addEventListener('scroll', fit);
  }

  function open () {
    $('coach-modal').hidden = false;
    document.body.classList.add('modal-open');
    if (!history.length) showIntro();
    fit();
    setTimeout(() => $('co-input').focus(), 50);
  }
  function close () { $('coach-modal').hidden = true; document.body.classList.remove('modal-open'); unfit(); }
  function reset () { history = []; snapshot = ''; snapAt = 0; pendingResults = []; clearImage(); showIntro(); }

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
    const owed = pendingResults; pendingResults = [];
    content.unshift(...owed.map((r) => ({ type: 'tool_result', tool_use_id: r.id, is_error: !!r.error, content: r.error || (r.added ? 'They tapped Add: these foods are now in their food log.' : 'Shown as a card. They have not added it.') })));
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
        tools: [FOOD_TOOL],
        messages: history,
      });
      stream.on('text', (delta) => { got += delta; ab.innerHTML = renderMd(got); ab.scrollIntoView({ block: 'end' }); });
      const final = await stream.finalMessage();
      if (final.stop_reason === 'refusal') {
        got = got || 'I can’t help with that one. Try asking another way.';
        ab.innerHTML = renderMd(got);
      }
      const uses = final.content.filter((b) => b.type === 'tool_use');
      for (const u of uses) foodCard(ab, u);
      if (!got && !uses.length && final.stop_reason !== 'refusal') { got = '(No answer came back. Try again.)'; ab.innerHTML = renderMd(got); }
      if (!got && uses.length) ab.querySelector('.co-typing') && ab.querySelector('.co-typing').remove();
      if (final.stop_reason === 'max_tokens') ab.insertAdjacentHTML('beforeend', '<p class="muted small">(Cut off. Ask “keep going” for the rest.)</p>');
      history.push({ role: 'assistant', content: final.content }); // unchanged, thinking blocks included
    } catch (e) {
      history.splice(history.length - added, added); // drop the unanswered question so the chat stays valid
      pendingResults = owed.concat(pendingResults);
      if (update) snapAt = 0;
      ab.classList.add('co-err');
      ab.innerHTML = renderMd(friendlyError(e));
    } finally {
      busy = false; $('co-send').disabled = false;
    }
  }

  // the one-tap "add to food log" card for a propose_food_log call
  function foodCard (ab, use) {
    const r = { id: use.id, added: false, error: null };
    pendingResults.push(r);
    if (use.name !== 'propose_food_log') { r.error = 'Unknown tool.'; return; }
    const { add, rows } = toBasketItems(use.input, savedById);
    if (!add.length) { r.error = 'No usable items (each needs a name, grams and carbs).'; return; }
    const F = window.CGMHubFeatures;
    const card = document.createElement('div'); card.className = 'co-food';
    const h = document.createElement('div'); h.className = 'co-food-h'; h.textContent = '🍽️ Add to your food log'; card.appendChild(h);
    const ul = document.createElement('ul');
    let total = 0;
    for (const row of rows) {
      total += row.carbs;
      const li = document.createElement('li');
      const a = document.createElement('div'); a.className = 'grow';
      const t = document.createElement('div'); t.textContent = row.name + (row.mine ? ' ⭐' : ''); a.appendChild(t);
      const sub = document.createElement('div'); sub.className = 'muted small'; sub.textContent = [row.brand, row.grams != null ? row.grams + ' g' : 'your usual portion', row.mine ? 'your saved food' : 'estimate'].filter(Boolean).join(' · '); a.appendChild(sub);
      const c = document.createElement('b'); c.textContent = Math.round(row.carbs) + ' g';
      li.append(a, c); ul.appendChild(li);
    }
    card.appendChild(ul);
    const tot = document.createElement('div'); tot.className = 'co-food-tot'; tot.innerHTML = '<span>Total carbs</span><b></b>'; tot.querySelector('b').textContent = Math.round(total) + ' g'; card.appendChild(tot);
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn primary'; btn.textContent = '➕ Add to food log';
    btn.addEventListener('click', () => {
      if (!F || !F.addFood) return;
      close();
      C.go('log');
      const H = window.CGMHubLogHub;
      if (H && H.openSheet) H.openSheet('food'); else if (F.showLogTab) F.showLogTab('food');
      add.forEach((it) => F.addFood(it)); // after opening: the sheet resets its dose, not the foods
      r.added = true;
      btn.disabled = true; btn.textContent = '✅ Added to your food log';
    });
    card.appendChild(btn);
    const note = document.createElement('p'); note.className = 'muted small'; note.textContent = 'You can change amounts after adding. Insulin comes from your calculator.'; card.appendChild(note);
    ab.appendChild(card);
    ab.scrollIntoView({ block: 'end' });
  }

  async function testKey () {
    const msg = 'coach-msg';
    C.showMsg(msg, 'Checking your key…', 'ok');
    try {
      const cl = await getClient();
      await cl.messages.create({ model: modelOf().id, max_tokens: 1000, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'Reply with just: OK' }] });
      C.showMsg(msg, '✅ Saved and working. Tap ✨ Ask Lumi on Home.', 'ok');
    } catch (e) { C.showMsg(msg, friendlyError(e), 'warn'); }
  }

  function init () {
    if (!$('coach-modal')) return;
    $('coach-open').addEventListener('click', open);
    $('co-close').addEventListener('click', close);
    $('co-new').addEventListener('click', reset);
    $('co-form').addEventListener('submit', (ev) => { ev.preventDefault(); send($('co-input').value); });
    $('co-input').addEventListener('focus', () => setTimeout(() => { fit(); $('co-input').scrollIntoView({ block: 'nearest' }); }, 300));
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
      if (C.S.claudeKey) testKey(); else C.showMsg('coach-msg', 'Cleared. Lumi’s chat is off.', 'ok');
    });
  }

  window.CGMHubCoach = Object.assign({ open, send, reset }, api);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
