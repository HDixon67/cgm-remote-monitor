/* CGM Hub: read a nutrition label from a photo or screenshot, on the device.
   Uses Tesseract.js (free, open source). The photo never leaves the phone: the first use
   downloads the reader (~6 MB) from cdn.jsdelivr.net, after that it's cached.
   Flow: pick photo → read text → parse numbers → you check them → add to the meal (and save to ⭐ Yours). */
(function () {
  'use strict';
  const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js';

  // ---------- parsing (pure, testable) ----------
  // OCR often reads 0 as O, 1 as l / I / |, and "g" as "9" right after a number.
  function fixDigits (s) {
    return s.replace(/\S+/g, (tok) => (/\d/.test(tok) && /^[\dOoIl|.,]+(?:g|mg|kcal|cals?)?$/i.test(tok) ? tok.replace(/[Oo](?![a-z])/g, '0').replace(/[Il|]/g, '1') : tok));
  }
  const NUM = /(\d+(?:[.,]\d+)?)\s*(mg|g|9|q|kcal|cals?|ml)?(?![a-z])/i;
  const num = (s) => Number(String(s).replace(',', '.'));
  // [key, line test, line exclude]
  const FIELDS = [
    ['kcal', /calor|\bcals?\b|energ/i, null],
    ['carbs', /carbo|glucid/i, null],
    ['fiber', /fib(re|er|res)/i, null],
    ['sugars', /sugar|sucre/i, /alcohol|added|ajout/i],
    ['fat', /\bfat\b|lipid|\bgras\b/i, /satur|trans|poly|mono/i],
    ['protein', /prot[eé]/i, null],
    ['sodium', /sodium/i, null],
  ];
  const STOP = /allergen|contain|ingr[eé]d|nutrition|valeur|serving|portion|\bper\b|\bpour\b|order|select|location|menu|daily|quotidienne|calorie|%|\bamount\b|teneur/i;
  function valueAfter (line, re) {
    const m = line.match(re);
    if (!m) return null;
    const rest = line.slice(m.index + m[0].length);
    const n = rest.match(NUM);
    return n ? { v: num(n[1]), raw: n[1], unit: (n[2] || '').toLowerCase() } : null;
  }
  const GRAM = ['carbs', 'fiber', 'sugars', 'fat', 'protein'];
  // calories should be about 4 × carbs + 4 × protein + 9 × fat. If not, a decimal point was probably
  // lost ("2.5 g" read as "25"): find the one number that fixes it, and mark it for checking.
  const kcalOf = (o) => 4 * (o.carbs || 0) + 4 * (o.protein || 0) + 9 * (o.fat || 0);
  const kcalFits = (o) => Math.abs(kcalOf(o) - o.kcal) <= Math.max(25, 0.2 * o.kcal);
  function kcalCheck (o) {
    if (!(o.kcal > 0) || o.carbs == null || o.fat == null || o.protein == null || kcalFits(o)) return;
    for (const k of ['fat', 'carbs', 'protein']) {
      if (!(o[k] >= 10) || !Number.isInteger(o[k])) continue;
      const t = Object.assign({}, o, { [k]: o[k] / 10 });
      if (kcalFits(t)) { o[k] = t[k]; o.unsure[k] = true; return; }
    }
    ['fat', 'carbs', 'protein'].forEach((k) => { o.unsure[k] = true; });
  }
  function parse (raw) {
    const lines = String(raw || '').split(/\r?\n/).map((l) => fixDigits(l.replace(/[’‘]/g, "'").replace(/[¢©]/g, '').replace(/\s+/g, ' ').trim())).filter(Boolean);
    const out = { found: {}, unsure: {} };
    const bare = {}; // gram values printed with no unit: OCR may have read "36 g" as "369"
    let firstNut = lines.length, withUnit = 0;
    lines.forEach((line, i) => {
      for (const [key, re, ex] of FIELDS) {
        if (out[key] != null || !re.test(line) || (ex && ex.test(line))) continue;
        let hit = valueAfter(line, re);
        if (!hit && lines[i + 1] && /^[\d.,\s]+(mg|g|9|kcal|cals?)?\b/i.test(lines[i + 1])) hit = valueAfter('x ' + lines[i + 1], /x/); // value on the next line
        if (!hit) continue;
        let v = hit.v;
        if (key === 'kcal' && /kj/i.test(line)) { const k = line.match(/(\d+(?:[.,]\d+)?)\s*kcal/i); if (k) v = num(k[1]); else if (!/cal/i.test(line)) v = v / 4.184; }
        if (key === 'sodium' && hit.unit === 'g' && v < 20) v *= 1000;
        if (GRAM.includes(key)) {
          if (hit.unit === 'g') withUnit++;
          else if (hit.unit === '9' || hit.unit === 'q') out.unsure[key] = true;
          else if (!hit.unit && /9$/.test(hit.raw)) bare[key] = hit.raw;
        }
        if (key !== 'kcal' && key !== 'sodium' && v > 1000) continue; // misread
        out[key] = Math.round(v * 10) / 10; out.found[key] = true;
        firstNut = Math.min(firstNut, i);
      }
      if (out.servingG == null && /serving|portion|\bper\b|\bpour\b|size/i.test(line)) {
        const look = line + ' ' + (lines[i + 1] || '');
        const m = look.match(/(\d+(?:[.,]\d+)?)\s*(g|9|ml)\b/i) || look.match(/\((\d+(?:[.,]\d+)?)\s*(g|9|ml)\)/i);
        if (m && num(m[1]) > 0 && num(m[1]) < 3000) { out.servingG = num(m[1]); out.found.servingG = true; firstNut = Math.min(firstNut, i); }
      }
    });
    // "369" on a label that prints "g" elsewhere (or more than the whole serving) is almost surely "36 g"
    for (const key in bare) {
      if (!(withUnit >= 1 || (out.servingG && out[key] > out.servingG))) continue;
      let t = bare[key].slice(0, -1);
      if (!t) continue;
      if (/^0\d$/.test(t)) t = '0.' + t[1]; // "049" → 0.4 g
      out[key] = num(t); out.unsure[key] = true;
    }
    if (out.servingG) for (const k of GRAM) if (out[k] > out.servingG) { out.unsure[k] = true; }
    const mac = (out.carbs || 0) + (out.fat || 0) + (out.protein || 0);
    if (out.servingG && mac > out.servingG * 1.1) ['carbs', 'fat', 'protein'].forEach((k) => { if (out[k] != null) out.unsure[k] = true; });
    kcalCheck(out);
    if (out.carbs != null && out.fiber != null && out.fiber > out.carbs) out.unsure.fiber = true;
    if (out.carbs != null && out.sugars != null && out.sugars > out.carbs + 0.5) out.unsure.sugars = true;
    // name: the last plain-words line before the numbers start (skips site headers like "Order online")
    let name = '';
    for (let i = 0; i < firstNut; i++) {
      if (/allergen|contains|ingr[eé]d/i.test(lines[i])) break; // allergen / ingredient lists come after the name
      const l = lines[i].replace(/[^\p{L}\p{N}&' -]/gu, ' ').replace(/\s+/g, ' ').trim();
      if (l.length >= 4 && /\p{L}{3}/u.test(l) && !/\d/.test(l) && !STOP.test(l)) name = l;
    }
    out.name = name ? name.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase()).replace(/\bBbq\b/g, 'BBQ') : '';
    return out;
  }
  // two readings of the same photo: per number, keep the one that looks sure
  const KEYS = ['servingG', 'kcal', 'carbs', 'fiber', 'sugars', 'fat', 'protein', 'sodium'];
  function merge (a, b) {
    if (!b) return a;
    const out = { found: {}, unsure: {}, name: a.name || b.name };
    for (const k of KEYS) {
      const okA = a.found[k] && !a.unsure[k], okB = b.found[k] && !b.unsure[k];
      const pick = okA ? a : okB ? b : a.found[k] ? a : b.found[k] ? b : null;
      if (!pick) continue;
      out[k] = pick[k]; out.found[k] = true;
      if (!(okA || okB)) out.unsure[k] = true;
      else if (okA && okB && a[k] !== b[k]) out.unsure[k] = true; // the two readings disagree
    }
    return out;
  }
  const needsSecond = (p) => KEYS.some((k) => !p.found[k] || p.unsure[k]);

  // ---------- image → text ----------
  let loading = null;
  function loadTess () {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (!loading) {
      loading = new Promise((res, rej) => {
        const s = document.createElement('script'); s.src = TESS_URL; s.async = true;
        s.onload = () => (window.Tesseract ? res(window.Tesseract) : rej(new Error('reader missing')));
        s.onerror = () => { loading = null; rej(new Error('Couldn’t download the label reader. Check your connection (first use needs internet).')); };
        document.head.appendChild(s);
      });
    }
    return loading;
  }
  // grayscale, bigger for small screenshots, inverted for dark-mode screenshots (OCR wants dark text on light)
  async function prepare (file, zoom) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That file isn’t a picture I can open.')); i.src = url; });
      const long = Math.max(img.naturalWidth, img.naturalHeight) || 1;
      // bigger isn't better here: OCR misreads "36 g" as "369" more often on enlarged pictures
      const k = Math.min(1600 / long, Math.max(1, 1000 / long)) * (zoom || 1);
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
      let sum = 0;
      for (let i = 0; i < p.length; i += 4) { const y = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; p[i] = p[i + 1] = p[i + 2] = y; sum += y; }
      const invert = sum / (p.length / 4) < 110;
      if (invert) for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = 255 - p[i];
      g.putImageData(d, 0, 0);
      return { canvas: c, preview: url, invert };
    } catch (e) { URL.revokeObjectURL(url); throw e; }
  }
  async function readText (file, onProgress) {
    const T = await loadTess();
    const worker = await T.createWorker('eng', 1, { logger: (m) => onProgress && onProgress(m) });
    try {
      const a = await prepare(file, 1);
      const t1 = (await worker.recognize(a.canvas)).data.text || '';
      let p = parse(t1), text = t1;
      if (needsSecond(p)) {
        if (onProgress) onProgress({ status: 'double-checking', progress: 0.5 });
        const b = await prepare(file, 1.5);
        const t2 = (await worker.recognize(b.canvas)).data.text || '';
        p = merge(p, parse(t2)); text = t1 + '\n\n— second reading —\n' + t2;
      }
      return { text, parsed: p };
    } finally { worker.terminate(); }
  }

  // ---------- the sheet ----------
  const C = () => window.CGMHubCore;
  const N = () => window.CGMHubNutrition;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ROWS = [['servingG', 'Serving size', 'g'], ['kcal', 'Calories', ''], ['carbs', 'Carbohydrate', 'g'], ['fiber', 'Fibre', 'g'], ['sugars', 'Sugars', 'g'], ['fat', 'Fat', 'g'], ['protein', 'Protein', 'g'], ['sodium', 'Sodium', 'mg']];
  let modal = null, picker = null, onAdd = null;
  function ensure () {
    if (modal) return;
    modal = el('div', 'modal'); modal.id = 'label-modal'; modal.hidden = true;
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', 'Read a nutrition label');
    modal.addEventListener('click', (ev) => { if (ev.target === modal) close(); });
    document.body.appendChild(modal);
    picker = el('input'); picker.type = 'file'; picker.accept = 'image/*'; picker.hidden = true; picker.id = 'label-file';
    picker.addEventListener('change', () => { const f = picker.files && picker.files[0]; picker.value = ''; if (f) run(f); });
    document.body.appendChild(picker);
  }
  function close () { if (modal) { modal.hidden = true; modal.textContent = ''; } }
  function card (title) {
    modal.textContent = '';
    const c = el('div', 'modal-card label-card');
    const head = el('div', 'card-head'); head.appendChild(el('h2', null, title));
    const x = el('button', 'link', 'Close'); x.type = 'button'; x.addEventListener('click', close); head.appendChild(x);
    c.appendChild(head); modal.appendChild(c); modal.hidden = false;
    return c;
  }
  // open: pick a photo (camera or gallery / screenshot)
  function open (opts) {
    ensure();
    onAdd = (opts && opts.onAdd) || null;
    picker.click();
  }
  async function run (file) {
    const c = card('🧾 Reading the label…');
    const prev = el('img', 'label-prev'); prev.alt = 'Your photo'; prev.src = URL.createObjectURL(file); c.appendChild(prev);
    const st = el('p', 'small', 'Getting ready…'); c.appendChild(st);
    const bar = el('div', 'mb-bar label-bar'); const fill = el('span'); bar.appendChild(fill); c.appendChild(bar);
    const say = (m) => {
      const pct = Math.round((m.progress || 0) * 100);
      st.textContent = /double/.test(m.status || '') ? 'Double-checking a few numbers…' : /recogniz/.test(m.status || '') ? 'Reading the text… ' + pct + '%' : /traineddata|core|load/.test(m.status || '') ? 'Downloading the reader (first time only)… ' + pct + '%' : (m.status || '');
      fill.style.width = (/recogniz/.test(m.status || '') ? pct : pct / 3) + '%';
    };
    let text = '', p;
    try { const r = await readText(file, say); text = r.text; p = r.parsed; } catch (e) {
      st.textContent = '⚠️ ' + (e && e.message ? e.message : 'Couldn’t read that picture.');
      c.appendChild(review({ found: {}, unsure: {} }, '', file, prev.src));
      return;
    }
    c.querySelector('h2').textContent = '🧾 Check the numbers';
    st.remove(); bar.remove();
    c.appendChild(review(p, text, file, prev.src));
  }
  function review (p, text, file, src) {
    const box = el('div');
    const n = Object.keys(p.found).length, u = Object.keys(p.unsure || {}).length;
    box.appendChild(el('p', 'small ' + (n >= 3 ? 'muted' : 'warn'), n >= 3
      ? 'Found ' + n + ' of 8. Compare with the photo' + (u ? ' (' + u + ' marked “check”)' : '') + '. Yellow = not found or not sure.'
      : 'I couldn’t read much. Try a sharper, straight-on photo or a screenshot, or type the numbers below.'));
    const nameLab = el('label', 'field'); nameLab.appendChild(el('span', null, 'Food name'));
    const name = el('input'); name.type = 'text'; name.id = 'label-name'; name.value = p.name || ''; name.placeholder = 'e.g. Swiss Chalet quarter chicken'; nameLab.appendChild(name);
    const brandLab = el('label', 'field'); brandLab.appendChild(el('span', null, 'Brand or restaurant (optional)'));
    const brand = el('input'); brand.type = 'text'; brand.id = 'label-brand'; brandLab.appendChild(brand);
    box.append(nameLab, brandLab);
    const grid = el('div', 'grid2'); const inp = {};
    for (const [k, label, unit] of ROWS) {
      const lab = el('label', 'field' + (!p.found[k] ? ' lbl-miss' : p.unsure && p.unsure[k] ? ' lbl-unsure' : '')); lab.appendChild(el('span', null, label + (unit ? ' (' + unit + ')' : '') + (p.found[k] && p.unsure && p.unsure[k] ? ' · check' : '')));
      const i = el('input'); i.type = 'number'; i.inputMode = 'decimal'; i.min = '0'; i.step = 'any'; i.id = 'label-' + k;
      if (p[k] != null) i.value = p[k];
      i.addEventListener('input', () => { lab.classList.remove('lbl-miss', 'lbl-unsure'); sum(); });
      lab.appendChild(i); grid.appendChild(lab); inp[k] = i;
    }
    box.appendChild(grid);
    const total = el('p', 'label-sum'); box.appendChild(total);
    function sum () {
      const cb = Number(inp.carbs.value), fb = Number(inp.fiber.value) || 0;
      if (inp.carbs.value === '') { total.textContent = 'Carbs are needed (0 is fine).'; return; }
      const net = N() && N().carbMode() === 'net';
      total.textContent = 'Per serving: ' + (net ? Math.round(Math.max(0, cb - fb)) + ' g net carbs' : Math.round(cb) + ' g carbs') + (inp.kcal.value ? ' · ' + Math.round(Number(inp.kcal.value)) + ' kcal' : '');
    }
    sum();
    if (!(p.servingG > 0)) box.appendChild(el('p', 'muted small', 'No serving weight found: leave 100 if you ate one serving. You can change the amount after adding.'));
    if (!(p.servingG > 0)) inp.servingG.value = 100;
    const keepLab = el('label', 'check'); const keep = el('input'); keep.type = 'checkbox'; keep.checked = true; keep.id = 'label-keep';
    keepLab.append(keep, document.createTextNode(' Save to ⭐ Yours, so search finds it next time'));
    box.appendChild(keepLab);
    const msg = el('p', 'small warn'); box.appendChild(msg);
    const btns = el('div', 'btn-row');
    const again = el('button', 'btn', '📷 Another photo'); again.type = 'button'; again.addEventListener('click', () => picker.click());
    const add = el('button', 'btn primary', 'Add to meal'); add.type = 'button'; add.id = 'label-add';
    add.addEventListener('click', () => {
      const g = Number(inp.servingG.value);
      if (!name.value.trim()) { msg.textContent = 'Give it a name.'; name.focus(); return; }
      if (!(g > 0)) { msg.textContent = 'Serving size is needed.'; inp.servingG.focus(); return; }
      if (inp.carbs.value === '') { msg.textContent = 'Carbs are needed (0 is fine).'; inp.carbs.focus(); return; }
      const n100 = {};
      for (const [k] of ROWS) if (k !== 'servingG' && inp[k].value !== '') n100[k] = (Number(inp[k].value) / g) * 100;
      const item = { name: name.value.trim(), brand: brand.value.trim(), n100, units: [{ label: '1 serving (label)', g }, { label: 'g', g: 1 }], unit: 0, qty: 1, src: 'label photo' };
      if (keep.checked) {
        const S = C().S, k = item.name.toLowerCase();
        S.myFoods = [Object.assign({}, item)].concat((Array.isArray(S.myFoods) ? S.myFoods : []).filter((x) => String(x.name).toLowerCase() !== k)).slice(0, 150);
        C().saveSettings();
      }
      close();
      const to = onAdd || (window.CGMHubFeatures && window.CGMHubFeatures.addFood);
      if (to) to(item);
    });
    btns.append(again, add); box.appendChild(btns);
    if (text) { const d = el('details', 'label-raw'); d.appendChild(el('summary', 'muted small', 'What I read')); d.appendChild(el('pre', 'small', text.trim())); box.appendChild(d); }
    box.appendChild(el('p', 'muted small', 'Read on your phone. The photo isn’t uploaded anywhere.'));
    setTimeout(() => (name.value ? inp.carbs : name).focus(), 50);
    return box;
  }

  const api = { parse, merge, open, fixDigits };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; // for the tests
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  window.CGMHubLabel = api;
  const b = document.getElementById('label-open');
  if (b) b.addEventListener('click', () => open());
  const b2 = document.getElementById('scan-label');
  if (b2) b2.addEventListener('click', () => { const sc = document.getElementById('scan-close'); if (sc) sc.click(); open(); });
})();
