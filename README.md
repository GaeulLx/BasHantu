# 👻 Bas Hantu

**Ordinary apps tell you where the bus is. Bas Hantu tells you what to do about it.**

Bas Hantu ("ghost bus" in Malay) detects Rapid KL buses that are scheduled but never show up — and turns that into a simple verdict for riders: **Wait**, **Switch**, or **Consider Grab**.

Built for the [ILMUcode: Jom Bina Hackathon](https://hackathon.ilmu.ai) (December 2026), for a real commuter whose daily trip is **route T815** (MRT feeder bus) from Kolej Kediaman Kesepuluh (KK10) at Universiti Malaya to MRT Phileo Damansara.

**Live app:** https://bashantu-recorder.luoxuanwong0628.workers.dev

---

## The problem

Buses listed in the timetable sometimes never arrive — riders call them *bas hantu*. Existing apps show where buses are right now, but the rider still has to decide: keep waiting, switch route, or give up and book a ride-hail.

Bas Hantu answers that question directly, using official GTFS data plus a live GPS recorder that runs every minute.

## What it does

- **Journey planner (any stop → any stop):** pick origin, destination, and an optional deadline. Bas Hantu lists every *direct* route serving both stops in the right direction, with next departures and live status. Direct routes only, no transfers — deliberately, see [Design decisions](#design-decisions).
- **Ghost watch list:** each upcoming bus is labelled:
  - **Detected** — seen on GPS, with ETA
  - **Delayed** — seen, running behind schedule
  - **Not detected** — no GPS match; could be a ghost, a GPS fault, or a cancellation (never says "cancelled")
  - **Insufficient data** — recorder gap or stale feed
- **Verdict card:** Wait / Consider Grab with a one-line reason. For the KK10 → Phileo corridor there is genuinely **no direct alternative bus** (verified against both GTFS feeds, 400 m around both ends) — the app says so instead of inventing one.
- **Fare calculator:** flat fares from official Prasarana pages, with the disclaimer "estimate — check Rapid KL for official fares" and a last-checked date. Five profiles: Standard, Rapid Pelajar (−50%), Rapid Emas (−50%), Rapid Mesra (free rides for registered OKU), MY50 (RM0/trip with the 30-day pass).
- **Expense tracker:** post-journey "record this expense?" prompt (never automatic), monthly dashboard with savings, per-day chart, edit/delete — all in browser localStorage. No accounts, no uploads.

## Architecture

Runs entirely on **Cloudflare Workers (free tier)** — no server, no cost.

```
data.gov.my GTFS feeds (public, no API keys)
        │
        ▼  every minute, via Cron Trigger
┌────────────────────┐     ┌──────────────┐
│  Recorder Worker   │────▶│  D1 database │
│  (src/index.js)    │     │              │
│  fetch + protobuf  │     │ poll_snapshots  one row per feed per minute
│  decode, 2 feeds   │     │ polls           one row per run incl. failures
└────────────────────┘     │ routes_static   230 compact route records
        ▲                  │ stops_static    6,228-stop index
        │ reads only       │ app_config      T815 timetable
┌────────────────────┐     └──────────────┘
│  Web app           │
│  /            mobile page (public/)
│  /api/plan    journey planner
│  /api/t815    Real User's route, deep status
│  /api/fares   fare profiles
│  /api/stops   stop autocomplete
│  /health      recorder status + D1 usage
└────────────────────┘
```

- **Recorder** (`src/index.js`): a cron trigger fires every minute. The worker polls both Prasarana categories — `rapid-bus-kl` (~68 buses) and `rapid-bus-mrtfeeder` (~100 buses) — decodes the GTFS Realtime protobuf, and stores **one compact snapshot row per feed**: a JSON array of `[vehicle_id, trip_id, route_id, lat, lon, timestamp]` per bus. Not every GPS ping — write cost stays ~4 rows/minute (~11.5k/day, well under D1's 100k free limit).
- **Every run is logged** in `polls`, success or failure, so recorder gaps are detectable and excluded from ghost statistics. A single retry with 750 ms backoff handles the endpoint's occasional HTTP 429 rate-limiting.
- **Static timetables** are compiled into D1 by `tools/` scripts: per-route rows (stop patterns, per-trip times, frequency windows), a stop index, and service calendars.
- **The app never calls data.gov.my directly** — everything reads from D1.

### Two feeds, two scheduling paradigms

T815 turned out to be an **MRT feeder** route, not a regular Rapid KL bus — it lives in the `rapid-bus-mrtfeeder` category, whose static GTFS uses opaque numeric route ids (T815 = `30000016`). The recorder polls **both** categories; route lookups join live to static via **trip_id**, never route name. Verified live→static trip_id match rates: ~90–93% for both feeds (unmatched trips are short-turns/schedule drift, scattered 1-per-route).

The two feeds also schedule differently:

| | rapid-bus-kl | rapid-bus-mrtfeeder |
|---|---|---|
| Scheduling | `frequencies.txt` headways (e.g. every 30 min) | fixed trips, no frequencies.txt |
| Ghost rule | expected vs observed buses in service | exact trip matching at scheduled time |
| Calendar | weekday / weekend flags | calendar + calendar_dates exceptions (e.g. Christmas removed) |

The planner expands frequency windows into candidate departures, and always evaluates calendar.txt + calendar_dates.txt for the actual date.

## Key facts behind the Real User's trip

- T815 is a **one-way loop** (28 stops, 68 min end-to-end): Phileo → UM circuit → Phileo. The rider boards at KK10 (stop #14) and rides to Phileo (#28): 15 stops, **35 min scheduled** — including a ~14-min detour through UIA, for what is a 880 m straight-line hop. This is exactly the Wait-vs-Grab tradeoff Bas Hantu exists to expose.
- Buses run 06:00–23:30, roughly every 15–20 min, Monday–Friday (service calendar 2 Dec 2026 – 15 Jan 2027, with public holidays removed).
- **No direct alternative exists** for KK10 → Phileo: no route in either category has a stop within 400 m of both ends. T816 touches Phileo but nothing near KK10.
- GPS reporting on T815 works (verified live; trip_ids join cleanly to the static feed).

## Repo layout

```
├── public/            mobile web page (index.html, style.css, app.js) — no frameworks, no build step
├── src/
│   ├── index.js       Worker: cron recorder + HTTP routes (/health, /api/*)
│   ├── plan.js        journey planner: direct-route search, departures, verdict
│   ├── api.js         T815 deep status: calendar-aware next trips, GPS projection, delay estimate
│   └── fares.js       fare engine over data/fares.json
├── data/
│   └── fares.json     per-journey fare records: source, last-checked date, verification status
├── tools/
│   ├── load-t815.py   compiles T815 static GTFS into D1
│   └── (network compiler scripts run from snapshots/)
├── schema.sql         D1 tables: poll_snapshots, polls, routes_static, stops_static, app_config
├── migrate-categories.sql  one-time migration when the recorder became dual-feed
├── gtfs_check.py      the feed-check script everything started from
├── wrangler.toml      Cloudflare Worker + cron + assets + D1 config
└── snapshots/         cached feeds for offline analysis (gitignored)
```

## Running it

Requires Node.js and a Cloudflare account (`npx wrangler login`).

```bash
npm install
npx wrangler d1 execute bashantu --remote --file schema.sql   # create tables
python tools/load-t815.py                                     # load T815 timetable
npx wrangler deploy                                           # deploy worker + page + cron
```

No secrets are needed anywhere: the GTFS feeds are public, D1's database id is in `wrangler.toml` (not sensitive), and Cloudflare auth lives in the user's wrangler config outside the repo.

## Privacy

No accounts, no login, no analytics. The fare-profile selection and expense history stay in the browser's localStorage — never uploaded, never sent to the server. The recorder stores only bus positions and plates from the public feed — operator data, not personal data. A "Reset all local data" option is one tap away in Settings.

## Status & verification

- Live since 2 Dec 2026; the URL must stay up through 14 Dec (judging) per the hackathon terms.
- `/health` shows recorder status per feed, last poll time, vehicle counts, error summary, and D1 write-usage projections.
- Fare data verified against official pages (mrt.com.my T815/T816, myrapid.com.my concession cards) on 2 Dec 2026; sources and last-checked dates are embedded in every fare shown.
- Known limits: estimates are estimates; late-night frequency windows and holiday service come from the static feed as-is; the "Switch" verdict (walk to a nearby stop for an alternative route) is designed but not yet built — the planner lists alternatives at the same stops instead.

---

Built with [ILMUcode](https://ilmu.ai) for the Jom Bina hackathon by **Team CTRL C & CTRL V**.
