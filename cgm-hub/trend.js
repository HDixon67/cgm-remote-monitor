/* CGM Hub: trend arrows worked out from the readings themselves.
 *
 * Why: some uploaders (xDrip+ in companion-app mode) re-save the last number between real
 * readings, then the next real reading looks like a sudden jump. Their arrows flip between
 * "Flat" and "DoubleUp/Down". Here the arrow comes from a straight-line fit over the last
 * 15 minutes, ignoring repeated copies of the same number, so it follows what glucose is
 * really doing whatever sent the data.
 */
(function () {
  const MIN = 60 * 1000;
  const WINDOW = 15 * MIN; // how far back the fit looks
  const MIN_SPAN = 7 * MIN; // need at least this much time covered to trust a fit
  const REPEAT = 6 * MIN; // same number again within this = a re-saved copy, not new data

  // mg/dL per minute -> Dexcom-style arrow name
  function dirFor (rate) {
    if (rate == null || !isFinite(rate)) return null;
    const a = Math.abs(rate);
    if (a < 1) return 'Flat';
    const up = rate > 0;
    if (a < 2) return up ? 'FortyFiveUp' : 'FortyFiveDown';
    if (a < 3) return up ? 'SingleUp' : 'SingleDown';
    return up ? 'DoubleUp' : 'DoubleDown';
  }

  // entries: newest first, [{t, mg}]. Drops a reading that just repeats the one before it.
  function fitPoints (entries) {
    const out = [];
    for (let i = entries.length - 1; i >= 0; i--) { // oldest -> newest
      const e = entries[i];
      const prev = out[out.length - 1];
      if (prev && e.mg === prev.mg && e.t - prev.t < REPEAT) continue;
      out.push(e);
    }
    return out.reverse(); // newest first again
  }

  // least-squares slope (mg/dL per minute) of the points in (end - WINDOW, end]
  function slope (pts, from, end) {
    let n = 0, st = 0, sm = 0, stt = 0, stm = 0, oldest = end;
    for (let j = from; j < pts.length; j++) {
      const p = pts[j];
      if (end - p.t >= WINDOW) break;
      const x = (p.t - end) / MIN;
      n++; st += x; sm += p.mg; stt += x * x; stm += x * p.mg;
      oldest = p.t;
    }
    if (n < 2 || end - oldest < MIN_SPAN) return null;
    const den = n * stt - st * st;
    return den ? (n * stm - st * sm) / den : null;
  }

  // Sets e.rate (mg/dL per minute) and e.dir on each reading (newest-first array, changed in
  // place). Readings with too little data around them keep the arrow they came with.
  function recompute (entries) {
    if (!entries || !entries.length) return entries;
    const pts = fitPoints(entries);
    let k = 0; // first fit point at or before the reading
    for (const e of entries) {
      while (k < pts.length && pts[k].t > e.t) k++;
      const r = slope(pts, k, e.t);
      e.rate = r;
      if (r != null) e.dir = dirFor(r);
    }
    return entries;
  }

  const api = { recompute, dirFor, fitPoints };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.CGMHubTrend = api;
})();
