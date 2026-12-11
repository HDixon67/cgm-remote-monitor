# 🅿️ Parking lot

Ideas and to-dos for CGM Hub / Nightscout, saved for later.
Add with "park this: …". Ask "what's in the parking lot?" anytime.

## Parked

- [ ] **AI label reader backup** — use the Claude API (Haiku) when the on-device photo reading struggles. Needs an Anthropic API key (Claude Console, prepaid). About $0.0003 per scan.
- [ ] **Explore: 3.6 vs 2.9** — headline and table show different numbers. Pick one: lowest point (recommended), end value, or show both.
- [ ] **Relabel the top strip "by 1h…"** — wording is unclear.
- [ ] **"I've already eaten this" option for bolusing** — log food after the fact: set the time you ate, and choose insulin time as "now" or adjust it too. Should then calculate the bolus with that in mind (food already absorbing).
- [ ] **Nightscout read token** — lets Claude check your readings directly (it currently gets "401 not allowed").

## Watch

- xDrip+ is now the only uploader. If readings stop, check xDrip+ first. The Libre uploader (`librelinkup`) is paused in Northflank and can be resumed anytime.

## Done

- ✅ Dexcom → Nightscout via xDrip+ (Dec 2026)
- ✅ Old Dexcom `connect` settings removed; `librelinkup` paused
- ✅ 🧾 Nutrition label photo reading (PR #62)
- ✅ Food search backups when USDA / Open Food Facts are slow (PR #62)
