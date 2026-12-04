# Bas Hantu — Full Handoff Report
**Date:** 2026-12-04 (~17:45 MYT) · **Written for:** continuing in a new ILMUcode task
**Live app:** https://bashantu-recorder.luoxuanwong0628.workers.dev · **Repo:** https://github.com/GaeulLx/BasHantu · **Team:** CTRL C & CTRL V

---

## 1. What Bas Hantu is

Ghost-bus detection for Rapid KL riders: buses listed in the timetable sometimes never show up (*bas hantu*). The app watches official GTFS feeds every minute and turns that into Wait / Switch / Consider Grab verdicts, a ghost watch list (Detected / Delayed / Not detected / Insufficient data — **never says "cancelled"**), fares with source verification, and an expense tracker. Built for the ILMUcode Jom Bina hackathon (submission due **8 Dec 11:59am MYT**; live URL must stay up through **14 Dec**).

Real User's commute: **T815** (MRT feeder), KK10 (Kolej Kediaman Kesepuluh, stop 12000801) → MRT Phileo Damansara Pintu A (12000750). Second featured route: **T789** (LRT Universiti ~ UM via Pantai Hillpark loop).

## 2. Architecture (all Cloudflare free tier)

- **Recorder** (`src/index.js`): cron every minute polls BOTH feeds (`rapid-bus-kl` + `rapid-bus-mrtfeeder`), decodes protobuf, writes **one snapshot row per feed per minute** into D1 `poll_snapshots` (JSON array `[vehicle_id, trip_id, route_id, lat, lon, ts]` per bus), plus a `polls` row every run incl. failures. Single retry (750ms) on 429/5xx.
- **D1 tables:** `poll_snapshots (poll_ts, category) PK`, `polls (poll_ts, category)`, `routes_static` (230 routes), `stops_static` (6,228 stops), `network_calendars`, `app_config` (t815_static, t789_static key/value), `trip_sightings` (legacy, read-only).
- **APIs** (`src/`): `/api/t815` (legacy T815 KK10→Phileo, must stay behavior-identical), `/api/route/:key` (generalised featured routes: T815 fixed-trip rule, T789 **gap rule**), `/api/plan` (stop-to-stop), `/api/plan-coords` (any coordinates, 5-nearest-pairs, walk comparison), `/api/places` (OSM-derived landmark search, BM/EN aliases), `/api/stops-db` (cacheable full stop index for client-side autocomplete), `/api/stops` (server-side, kept for tests), `/api/fares`, `/api/nearby-stops`, `/health`.
- **Frontend** (`public/`): no frameworks. Tabs: Plan (Leaflet map bundled in `public/vendor/`, OSM tiles + attribution, tap-to-pin, "Use my location", place/stop search with grouped results), My Bus (T815|T789 switcher, From/To selects, deadline+Check, verdict, ghost watch, fare card), Expenses (localStorage only), Settings (reset/clear).
- **Data files:** `data/fares.json` (per-record verification: T815 RM1.00-from/0.50 concession OFFICIAL; Pelajar/Mesra/MY50 UNVERIFIED — myrapid pages bot-blocked on re-check), `data/places.json` (227 OSM places, ODbL attribution).
- **Deploy path: GitHub push → Cloudflare Workers Builds (auto).** DO NOT use `wrangler deploy` — the Git pipeline is the source of truth. Branch protection on `main` requires the `tests` CI workflow (`.github/workflows/tests.yml`) to pass. **D1 schema changes still need a manual `wrangler d1 execute`** (only I/user have auth).

## 3. Key facts verified from data

- T815: mrtfeeder category, static route_id **30000016** (live id "T815"), one-way 28-stop loop, 68 min; KK10 #14 → Phileo #28 = 15 stops/35m41s; 97 weekday trips 06:00–23:30; calendar to 2027-01-15 w/ holiday exceptions; **no direct alternative route exists** for this pair (checked, both feeds, 400m) → verdict is always Wait/Grab/"no direct alternative bus".
- T789: rapid-bus-kl, route **T7890**, 22-stop loop, 20 min; weekday headway 15 min (05:45–23:30), weekend 20–30 min in 5 windows; GPS works (100% trip_id match). Gap rule thresholds: normal ≤15m, check ≤30m, recorder gap ≥5m → Insufficient data.
- Two scheduling paradigms: KL = frequencies.txt headways; mrtfeeder = fixed trips, no frequencies.txt.
- Live→static trip_id match ~90–99% both feeds (unmatched = short-turns).

## 4. Recent work (this session, all deployed via git push)

1. **T789 gap rule** (`src/featured.js` + `src/route.js`): time since last bus PASSED the boarding stop, computed from vehicle progress across consecutive snapshots (wrap-aware, laps tracked). `classifyGap` → Detected/Delayed/Not-detected/Insufficient-data with tunable `GAP_RULE`.
2. **Deadline bug (TWO root causes, both fixed):** (a) API wrapped any past time +24h → false "Wait... due by 35:30"; now `parseDeadlineSec` (in featured.js, used by api.js/route.js/plan.js) treats early-morning-in-late-evening as tomorrow, everything else past → "That time has already passed". (b) The **Check button had no onclick handler** (lost in teammate's night-transit redesign) — wired to `loadMyBus()`.
3. **D1 read-cap crisis (5M rows/day free cap):** was burning 267k reads/h → projected 8.5M/day. Fixes: (i) `idx_snapshots_cat_ts (category, poll_ts DESC)` + `idx_polls_cat_ts` — EXPLAIN confirmed index seek (applied to remote D1 AND schema.sql); (ii) `/health` counts scoped to today; (iii) gap window 50→30 snapshots; (iv) client-side stop autocomplete via `/api/stops-db` (server LIKE '%q%' was a 6,228-row scan per keystroke, unindexable). **RESOLVED — steady-state burn after phase 2: ~400 reads/hour** (64 reads in 10 quiet minutes, verified twice at 17:52/17:58 MYT). The alarming 328k/h reading in one measurement window was my own diagnostic traffic (full test suite against production + live API checks), not the app. Total today 4.83M of 5M; the remaining ~166k comfortably covers recorder + normal usage until the 08:00 MYT reset. LESSON: diagnostic activity is itself a major D1-read consumer — prefer the local dev server (`npx wrangler dev`) or saved fixtures for testing, and batch any production queries.
4. **My Bus 390×844 audit:** dropped redundant route-chip, moved chips below Check, tightened padding. Verdict card lands ~470px — above the fold.
5. **Live-detail phrasing:** trips now show "Last seen near <stop>, Xs ago, heading toward <next stop>" (projection returns `next_stop`); T789 stat line shows minutes since last bus passed the boarding stop.
6. **Walking estimates:** 1.4 detour factor on straight-line, 4.5 km/h, **recommended only if est. distance <700m**, else informational + "Walking route may be much longer. Check a map." (Kolej Kediaman Kelapan does NOT exist in either feed — nearest real stops: KK Keempat 1,075m straight/1,504m est; KK Pertama 2,167m/3,034m est.)
7. **Playwright e2e** (`e2e/mybus-deadline.spec.js`, 390×844 mobile): 6 tests — past deadline never Wait (both routes), future/after-service always a verdict, no console errors. **6/6 green**; runs in CI; branch protection gates merges.
8. **Test suites: 159/159 unit tests** across 21 files in `tests/` (gap-rule, featured-route, walk-compare, places-search, planner-extension, plan-page w/ fixtures, fares, favorite-start, itinerary, rail-fallback, plan-fallback, expense-recording, verdicts-timing, render-fixture...).

## 5. Teammate (jcg) status

Works via GitHub PRs (4 merged: journey-fares, plan-rail-connections, plan-favorite-campus-trips, night-transit-design) + direct commits. He CANNOT and should NOT access Cloudflare — all deploys are push-triggered. His local absolute path in `tests/render-fixture.test.js` was fixed (portable relative path). If he pushes schema changes, someone with wrangler auth must run them on D1.

## 6. Conventions & gotchas

- **Deploy = `git push` to main.** Wrangler is for D1/tail/diagnostics only.
- `node --test tests/*.test.js` per-file (directory glob fails on fixtures); Playwright via `npx playwright test` (boots wrangler dev on 8787; or `BASE_URL=... ` for live).
- T815 legacy behavior is protected by tests — don't change `/api/t815` semantics; the My Bus default pair (KK10→Phileo) intentionally uses the legacy endpoint.
- Tests/fixtures/*.json = saved API payloads for time-independent assertions; walk-compare's live verdict-guard test hits production (only 1 call/run).
- 429s from data.gov.my are normal (~5-8/hour across both feeds); the polls table records them; nothing to fix.
- `snapshots/` is gitignored (cached feeds, t815/t789 compact JSON builds); `data/places.json` + `data/fares.json` ARE tracked (whitelisted in .gitignore).
- No secrets anywhere (audited); D1 database_id is not a credential.

## 7. What's left (priority order)

1. **Verify D1 burn rate post-phase-2** (see §4.3) — if still hot, next lever: cache `/api/route` responses per 30s, or trim auto-refresh interval.
2. **Real User consent (Terms s16.1) + trial** — the single highest-value remaining item (30% of judging). Must happen before they appear in any recording.
3. Route **scorecard** ("X of Y scheduled trips seen today") — snapshot data exists; it's a query.
4. Daily static-GTFS refresh cron (T815 calendar ends 2027-01-15; feeds skew ~8%).
5. Demo video (≤2 min), repo final check, **submit by 8 Dec 11:59am MYT**.
6. Optional per design cut order: Switch verdict (nearby-stop search exists in /api/plan-coords already), AI layer (must check Terms s14 + endpoint docs first, key via `wrangler secret put`).

## 8. Quick environment reference

- Project: `C:\Users\ASUS\.ilmucode\workspace\default\BasHantu` (Git Bash shell, Windows)
- Wrangler auth: user's OAuth (account `c61465b0c94f32ee1cf1637c5f9cd814`, D1 `bashantu` id `2f55cc8e-3f02-46e1-a63a-d0f9c1669ed0`); token may expire — `npx wrangler whoami` refreshes.
- GraphQL analytics for D1 usage: `d1AnalyticsAdaptiveGroups` (rows_read is the metric that matters; writes are fine ~11k/day vs 100k).
- Busiest test-of-record: `node --test tests/<file>` individually; `npx playwright test` for e2e.
