# 👻 Bas Hantu

**Ordinary apps tell you where the bus is. Bas Hantu tells you what to do about it.**

Bas Hantu ("ghost bus" in Malay) detects Rapid KL buses that are scheduled but never show up — and turns that into a simple verdict for riders: **Wait**, **Switch**, or **Consider Grab**.

Built for the [ILMUcode: Jom Bina Hackathon](https://hackathon.ilmu.ai) (December 2026), for a real commuter whose daily trip is **route T815** (MRT feeder bus) from Kolej Kediaman Kesepuluh (KK10) at Universiti Malaya to MRT Phileo Damansara.

**Live app:** https://bashantu-recorder.luoxuanwong0628.workers.dev

---

## What the app does

- **Journey planner (any stop → any stop):** pick origin, destination, and an optional deadline. Bas Hantu lists every *direct* route serving both stops in the right direction, with next departures and live status. Direct routes only, no transfers — deliberately, see [Limitations](#limitations--honest-notes).
- **Ghost watch list:** each upcoming bus is labelled:
  - **Detected** — seen on GPS, with ETA
  - **Delayed** — seen, running behind schedule
  - **Not detected** — no GPS match (could be a ghost, a GPS fault, or a cancellation — the app never says "cancelled")
  - **Insufficient data** — recorder gap or stale feed
- **Verdict card:** Wait / Consider Grab with a one-line reason. When the recorder is stale the verdict degrades to "Live data unavailable — timetable only" rather than guessing.
- **Fare calculator:** flat/from-fares with per-record verification labels (Official / Unverified), five profiles: Standard, Rapid Pelajar (−50%), Rapid Emas (−50%), Rapid Mesra (free rides), MY50 (RM0/trip with the 30-day pass).
- **Expense tracker:** post-journey "record this expense?" prompt (never automatic), monthly dashboard with savings — all in browser localStorage, nothing uploaded.

## How data flows

```
data.gov.my GTFS feeds (public, no API keys)
        │  every minute, via Cloudflare Cron Trigger
        ▼
┌────────────────────┐     ┌──────────────┐
│  Recorder Worker   │────▶│  D1 database │
│  fetch + protobuf  │     │ poll_snapshots  one row per feed per minute
│  decode, 2 feeds   │     │ polls           one row per run incl. failures
│  (KL every 5th min,│     │ routes_static   230 compact route records
│   mrtfeeder 1/min) │     │ stops_static    6,228-stop index
└────────────────────┘     │ app_config      T815 timetable
        ▲                  └──────────────┘
        │ reads only                ▲
┌────────────────────┐               │
│  Mobile web page   │──▶ /api/plan, /api/t815, /api/fares, /api/stops
│  (static assets)   │   all read from D1; the page never calls
└────────────────────┘   data.gov.my directly
```

- The **recorder** polls two Prasarana realtime feeds, decodes the protobuf, and stores one compact snapshot row per feed per poll: a JSON array of `[vehicle_id, trip_id, route_id, lat, lon, timestamp]` per bus. Not every GPS ping — ~4 rows/minute, well under D1's free-write limit.
- Every run (success or failure) is logged in `polls`, so recorder gaps are detectable and excluded from ghost statistics. A single retry with backoff handles the endpoint's occasional 429s.
- **Static timetables** are compiled into D1: per-route rows (stop patterns, per-trip times, frequency windows), a stop index, and service calendars (`calendar.txt` + `calendar_dates.txt` — public holidays are respected).
- **Fare data** lives in `data/fares.json` with per-record source, last-checked date, and verification status; it is updated without code changes.

### Two feeds, two scheduling paradigms

T815 is an **MRT feeder** route — it lives in the `rapid-bus-mrtfeeder` category, whose static GTFS uses opaque numeric route ids (T815 = `30000016`). The recorder polls both categories; routes are joined live-to-static via **trip_id**, never route name (verified match rates: ~90–99%).

| | rapid-bus-kl | rapid-bus-mrtfeeder |
|---|---|---|
| Scheduling | `frequencies.txt` headways | fixed trips, no frequencies.txt |
| Ghost rule | expected vs observed buses | exact trip matching at scheduled time |
| Calendar | weekday/weekend flags | calendar + calendar_dates exceptions |

## Limitations — honest notes

- **All ETAs and delays are estimates.** They come from projecting a bus's last GPS position onto its route; GPS sampling is per-minute at best.
- **"Not detected" is not "cancelled".** A trip with no GPS match might be a ghost bus, a broken GPS unit, or a schedule change. The app never claims a bus was cancelled.
- **One route verified with a real user.** The T815 KK10 → Phileo flow is the designed-for commute; the network-wide planner works for any stop pair but has not been rider-verified beyond that route.
- **Testing was weekday-based.** Service on weekends (and the Friday/Sat/Sun calendar `26103003`) is handled in logic and spot-checked against calendar.txt, but real weekend rides have not been observed. Public-holiday exceptions (calendar_dates) are honored, not guessed.
- **Direct routes only, no transfers.** We only have bus GTFS; there is no rail data, so multi-leg routing would be fiction. When no direct route exists, the app says so.
- **Fares are labelled, not gospel.** The RM1.00 normal fare is "starts from" per the official page; Pelajar/Mesra/MY50 profile terms are marked *Unverified* where sources were unreachable (myrapid.com.my bot-blocks intermittent) — the badge shows it.
- **Timetable data is valid to 2027-01-15** (the loaded static feed's calendar window). After that the app says "Timetable data expired" rather than showing stale schedules; the feed needs a manual refresh (`tools/`).
- **Recorder gaps** (deploys, feed outages) are visible in `/health` and excluded from ghost statistics, but during a gap the app can only show the timetable.

## How ILMUcode was used

The entire product was built with ILMUcode as the coding agent during the hackathon's Build Week (1–8 Dec 2026), working from a written design spec. That included:

- **Feed analysis before code** — decoding the GTFS realtime protobuf, measuring live→static trip match rates, profiling route T815 across both feeds, and discovering it was an MRT feeder (the original KL-category assumption was wrong).
- **Infrastructure** — the Cloudflare Worker (recorder + API), D1 schema and migrations, deploys, and diagnosing production issues from real telemetry (e.g. proving that "missing minutes" were a timestamp-bucketing artifact and that all feed failures were HTTP 429s).
- **Product code** — journey planner, ghost-watch logic, projection/delay estimator, fare engine with source verification, expense tracker, and the mobile UI.
- **Verification habits** — unit tests for pure logic (calendar, fares, projection), live API edge-case testing, and mobile-layout checks in device emulation; bugs found this way (passed-stop filtering, deadline wrap-around, the `data/` gitignore hole) were fixed and documented in commit messages.

Human decisions stayed human: route choice (the Real User's commute), scope cuts (no transfers, Switch-verdict deferred), fare-source policy, and what counts as "verified".

## Setup

Requires Node.js, Python (for the loaders), and a Cloudflare account (`npx wrangler login`).

```bash
npm install
npx wrangler d1 create bashantu          # note the database_id in output
# put that id into wrangler.toml
npx wrangler d1 execute bashantu --remote --file schema.sql
python tools/load-t815.py                # compiles the T815 timetable into D1
# network loader (routes_static/stops_static) runs from cached feeds —
# fetch the two static zips from api.data.gov.my into snapshots/ first
npx wrangler deploy                      # deploy worker + page + cron
```

`/health` shows recorder status per feed, snapshot counts, error summary, and D1 write-usage projections.

**No secrets are needed:** the GTFS feeds are public, D1's database id is a resource identifier (not a credential), and Cloudflare auth lives in the user's wrangler config outside the repo. `.gitignore` covers `.env*`, `.dev.vars`, keys, `node_modules`, `.wrangler/`, cached feeds (`snapshots/`), and database exports (`data-backup-*.sql`).

## Production releases

Cloudflare Workers Builds uses the GitHub `main` branch for production. Check the build result and the public site after a push. Apply any D1 schema migrations separately through the database owner.

## Privacy

No accounts, no login, no analytics. Fare-profile selection and expense history stay in the browser's localStorage — never uploaded. The recorder stores only bus positions and plates from the public feed (operator data, not personal data). "Reset all local data" is one tap away in Settings.

## Repo layout

```
├── public/            mobile web page (no frameworks, no build step)
├── src/
│   ├── index.js       Worker: cron recorder + HTTP routes
│   ├── plan.js        journey planner (direct routes, departures, verdict)
│   ├── api.js         T815 deep status: calendar-aware trips, GPS projection
│   └── fares.js       fare engine over data/fares.json
├── data/fares.json    fare records: source, last-checked, verification status
├── tools/load-t815.py compiles T815 static GTFS into D1
├── schema.sql         D1 tables (+ one-time migration scripts)
├── gtfs_check.py      the feed-check script everything started from
└── wrangler.toml      Worker + cron + assets + D1 config
```

---

Built with [ILMUcode](https://ilmu.ai) for the Jom Bina hackathon by **Team CTRL C & CTRL V**.
