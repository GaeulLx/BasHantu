// Bas Hantu — recorder Worker.
//
// A cron trigger runs this every minute. It fetches the Rapid KL GTFS
// Realtime vehicle-position feed, decodes it, and upserts one compact
// record per (service_date, trip_id) into D1. We store the trip's first
// and last sighting and its latest position — not every GPS ping.
//
// Every run, success or failure, also writes a row to `polls` so the
// app can detect recorder gaps and show "based on X hours of data".

import bindings from "gtfs-realtime-bindings";
const { FeedMessage } = bindings.transit_realtime;
import { handleT815 } from "./api.js";
import { handleFeaturedRoute } from "./route.js";
import { handleFares } from "./fares.js";
import { handlePlan, handleStops, handleStopsDb, handleNearbyStops, handlePlanCoords } from "./plan.js";
import { handlePlaces } from "./places.js";
import { precomputeForCategory } from "./precompute.js";
import { cached } from "./http-cache.js";


const CATEGORIES = ["rapid-bus-kl", "rapid-bus-mrtfeeder"];

// Per-category cadence: both feeds every minute (T789 ghost detection
// needs KL at full resolution, same as mrtfeeder for T815). With the
// single retry, worst case stays at 4 requests/minute.
const POLL_INTERVALS = {
  "rapid-bus-kl": 1,
  "rapid-bus-mrtfeeder": 1,
};

const REALTIME_URLS = {
  "rapid-bus-kl":
    "https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kl",
  "rapid-bus-mrtfeeder":
    "https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-mrtfeeder",
};

// Malaysia is UTC+8 all year; the whole country shares one civil date.
const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Malaysia civil date (YYYY-MM-DD) for a unix-seconds timestamp. */
function malaysiaDate(unixSec) {
  const d = new Date(unixSec * 1000 + MYT_OFFSET_MS);
  return d.toISOString().slice(0, 10);
}

/** Unix seconds at the start of the current Malaysia civil day. */
function startOfMalaysiaDay() {
  return Math.floor((Date.now() + MYT_OFFSET_MS) / 86400000) * 86400 - 8 * 3600;
}

async function recordPoll(db, category, { ok, vehicleCount = null, error = null }) {
  const nowSec = Math.floor(Date.now() / 1000);
  // Upsert: two runs in the same wall-clock second merge instead of
  // crashing the worker. Success (ok=1) wins over a failure if both occur.
  await db
    .prepare(
      `INSERT INTO polls (poll_ts, category, ok, vehicle_count, error)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (poll_ts, category) DO UPDATE SET
         ok            = MAX(ok, excluded.ok),
         vehicle_count = COALESCE(excluded.vehicle_count, vehicle_count),
         error         = CASE WHEN excluded.ok = 1 THEN NULL ELSE excluded.error END`
    )
    .bind(nowSec, category, ok ? 1 : 0, vehicleCount, error)
    .run();
}

/** Protobuf timestamps arrive as Long objects or numbers; coerce safely. */
function toUnixSec(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Fetch and decode one realtime feed. Retries once after a short delay
 * on transient failures (429 rate-limit, 5xx, network error) since the
 * public endpoint rate-limits bursty callers. Throws otherwise.
 */
const RETRY_DELAY_MS = 750;

async function fetchOnce(url) {
  const resp = await fetch(url, {
    headers: { "User-Agent": "BasHantu/1.0 (hackathon)" },
  });
  if (!resp.ok) {
    try { await resp.body?.cancel(); } catch {}
    throw new Error(`feed HTTP ${resp.status}`);
  }
  const buf = await resp.arrayBuffer();
  if (buf.byteLength === 0) {
    throw new Error("feed returned empty body");
  }
  const feed = FeedMessage.decode(new Uint8Array(buf));
  if (feed.header === undefined || feed.header.timestamp === undefined) {
    throw new Error("feed has no header timestamp");
  }
  return feed;
}

function isRetryable(e) {
  return /HTTP (429|5\d\d)/.test(e.message) || /fetch failed|network/i.test(e.message);
}

async function fetchFeed(url) {
  try {
    return await fetchOnce(url);
  } catch (e) {
    if (!isRetryable(e)) throw e;
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return await fetchOnce(url);
  }
}

/** Build one compact snapshot row from the decoded feed. */
function buildSnapshot(feed) {
  const feedTs = toUnixSec(feed.header.timestamp, Math.floor(Date.now() / 1000));
  const serviceDate = malaysiaDate(feedTs);
  const pollTs = Math.floor(Date.now() / 1000);

  // [vehicle_id, trip_id, route_id, lat, lon, ts] per bus — compact
  // keys omitted, order fixed. Sightings and ghost history are derived
  // from snapshots downstream, so write cost is one row per poll.
  const vehicles = [];
  for (const entity of feed.entity ?? []) {
    if (entity.vehicle === undefined) continue;
    const v = entity.vehicle;
    if (v.trip === undefined || !v.trip.tripId) continue;
    vehicles.push([
      v.vehicle !== undefined && v.vehicle.id ? v.vehicle.id : "",
      v.trip.tripId,
      v.trip.routeId ?? "",
      v.position !== undefined ? Number(v.position.latitude) : null,
      v.position !== undefined ? Number(v.position.longitude) : null,
      toUnixSec(v.timestamp, feedTs),
    ]);
  }

  return { pollTs, serviceDate, vehicles, json: JSON.stringify(vehicles) };
}

/** Write the snapshot row for a successful poll. */
async function writeSnapshot(db, category, snap) {
  await db
    .prepare(
      `INSERT INTO poll_snapshots (poll_ts, category, service_date, vehicles)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (poll_ts, category) DO UPDATE SET
         service_date = excluded.service_date,
         vehicles     = excluded.vehicles`
    )
    .bind(snap.pollTs, category, snap.serviceDate, snap.json)
    .run();
}

/**
 * Cron entry point: fires every minute. mrtfeeder polls each run;
 * rapid-bus-kl only on minutes where minute-of-hour % 5 === 0, cutting
 * its request volume by 5x. With retries, worst case stays at
 * 2 requests in a minute (mrtfeeder + retry), 4 on a 5th minute.
 * Skipped minutes record nothing for that category — by design, so
 * gap detection treats them the same as before.
 */
export async function scheduled(event, env, ctx) {
  const db = env.DB;
  const mytMinute = new Date(
    (Math.floor(Date.now() / 1000) + 8 * 3600) * 1000
  ).getUTCMinutes();

  for (const category of CATEGORIES) {
    const interval = POLL_INTERVALS[category] ?? 1;
    if (mytMinute % interval !== 0) continue;

    let snap = null;
    try {
      const feed = await fetchFeed(REALTIME_URLS[category]);
      snap = buildSnapshot(feed);
      await writeSnapshot(db, category, snap);
    } catch (e) {
      // feed fetch failed: record it, but D1 itself must never take the
      // run down — a failed error-record write is logged and skipped,
      // and the next minute's cron retries the whole cycle
      const message = String(e && e.message ? e.message : e).slice(0, 200);
      try {
        await recordPoll(db, category, { ok: false, vehicleCount: 0, error: message });
      } catch (dbe) {
        console.error(`polls write failed (${category}): ${dbe && dbe.message} — skipping, next minute retries`);
      }
      continue;
    }

    // snapshot landed: poll bookkeeping + precompute, each tolerant of
    // D1 errors (log, skip; the next run rewrites everything anyway)
    try {
      await recordPoll(db, category, {
        ok: true,
        vehicleCount: snap.vehicles.length,
        error: null,
      });
    } catch (dbe) {
      console.error(`polls write failed (${category}): ${dbe && dbe.message} — skipping, next minute retries`);
    }
    try {
      // featured-route status now comes from this precomputed row, not
      // from per-request recomputation over the snapshot window
      await precomputeForCategory(env, category, snap.pollTs);
    } catch (dbe) {
      console.error(`precompute failed (${category}): ${dbe && dbe.message} — skipping, next minute retries`);
    }
  }
}

/** HTTP entry point: /health for humans and uptime monitors. */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      // Error summary: last 5 distinct errors with counts, most recent first.
      const errorRows = await env.DB.prepare(
        `SELECT error, COUNT(*) AS count, MAX(poll_ts) AS last_ts
         FROM polls WHERE ok = 0 AND error IS NOT NULL
         GROUP BY error ORDER BY last_ts DESC LIMIT 5`
      ).all();

      // D1 write usage today, from our own poll accounting: each
      // successful poll writes 1 poll_snapshots row + 1 polls row +
      // the index entries; a failed poll writes just the polls row.
      // rows_written per poll: snapshot 1 + index 1 + polls 1 + index 1 = 4.
      const ROWS_PER_OK_POLL = 4;
      const ROWS_PER_FAILED_POLL = 2;
      const usageRow = await env.DB.prepare(
        `SELECT
           SUM(CASE WHEN ok = 1 THEN ? ELSE ? END) AS rows_written_today
         FROM polls WHERE poll_ts >= ?`
      )
        .bind(ROWS_PER_OK_POLL, ROWS_PER_FAILED_POLL, startOfMalaysiaDay())
        .first();
      const rowsWrittenToday = usageRow ? usageRow.rows_written_today : 0;
      // Day is 86400s; project at the observed rate over elapsed time,
      // or at the 1-minute cadence before we have 10 minutes of history.
      const elapsed = Math.max(
        600,
        Math.floor(Date.now() / 1000) - startOfMalaysiaDay()
      );
      const projected = Math.round(
        rowsWrittenToday * (86400 / elapsed)
      );

      const row = await env.DB.prepare(
        `SELECT
           (SELECT poll_ts    FROM polls ORDER BY poll_ts DESC LIMIT 1) AS last_poll_ts,
           (SELECT ok         FROM polls ORDER BY poll_ts DESC LIMIT 1) AS last_ok,
           (SELECT vehicle_count FROM polls ORDER BY poll_ts DESC LIMIT 1) AS last_vehicle_count,
           (SELECT error      FROM polls ORDER BY poll_ts DESC LIMIT 1) AS last_error,
           (SELECT COUNT(*)   FROM polls WHERE poll_ts >= ?) AS total_polls,
           (SELECT COUNT(*)   FROM polls WHERE ok = 0 AND poll_ts >= ?) AS failed_polls,
           (SELECT COUNT(*)   FROM poll_snapshots WHERE service_date = ?) AS snapshots_today,
           (SELECT service_date FROM poll_snapshots ORDER BY poll_ts DESC LIMIT 1) AS latest_service_date`
      )
        .bind(startOfMalaysiaDay(), startOfMalaysiaDay(),
              malaysiaDate(Math.floor(Date.now() / 1000)))
        .first();

      // Last vehicle count per category, from the newest polls row per
      // category (any outcome — failures report 0 with an error).
      const catRows = await env.DB.prepare(
        `SELECT category, poll_ts, ok, vehicle_count, error
         FROM polls
         WHERE poll_ts = (SELECT MAX(poll_ts) FROM polls p2 WHERE p2.category = polls.category)
         ORDER BY category`
      ).all();
      const categories = Object.fromEntries(
        (catRows.results ?? []).map((r) => [
          r.category,
          {
            last_poll_ts: r.poll_ts,
            ok: r.ok === 1,
            vehicle_count: r.vehicle_count,
            error: r.error,
          },
        ])
      );

      const ageSec = row && row.last_poll_ts
        ? Math.floor(Date.now() / 1000) - row.last_poll_ts
        : null;
      const body = {
        status: row && row.last_ok === 1 && ageSec !== null && ageSec < 300
          ? "ok"
          : row && row.last_poll_ts ? "stale" : "no-data",
        last_poll_ts: row ? row.last_poll_ts : null,
        last_poll_age_sec: ageSec,
        last_vehicle_count: row ? row.last_vehicle_count : null,
        last_error: row ? row.last_error : null,
        categories,
        snapshots_today: row ? row.snapshots_today : null,
        latest_service_date: row ? row.latest_service_date : null,
        total_polls_today: row ? row.total_polls : 0,
        failed_polls_today: row ? row.failed_polls : 0,
        rows_written_today: rowsWrittenToday,
        projected_rows_written: projected,
        error_summary: (errorRows.results ?? []).map((r) => ({
          error: r.error,
          count: r.count,
          last_ts: r.last_ts,
        })),
      };
      return Response.json(body);
    }
    if (url.pathname === "/api/t815") {
      // 30 s cache: the underlying data changes only when the cron runs
      return cached(request.url, () => handleT815(request, env), ctx);
    }
    if (url.pathname.startsWith("/api/route/")) {
      return cached(request.url, () => handleFeaturedRoute(request, env), ctx);
    }
    if (url.pathname === "/api/fares") {
      return handleFares(request);
    }
    if (url.pathname === "/api/plan") {
      return handlePlan(request, env);
    }
    if (url.pathname === "/api/stops") {
      return handleStops(request, env);
    }
    if (url.pathname === "/api/stops-db") {
      // full stop index: immutable between feed refreshes — serve from
      // the colo cache wherever possible; only a cold miss reads D1
      return cached(request.url, () => handleStopsDb(request, env), ctx);
    }
    if (url.pathname === "/api/nearby-stops") {
      return handleNearbyStops(request, env);
    }
    if (url.pathname === "/api/plan-coords") {
      return handlePlanCoords(request, env);
    }
    if (url.pathname === "/api/places") {
      return handlePlaces(request);
    }
    // Everything else (/, /index.html, css, js) is served by the
    // [assets] config from public/; unknown API paths fall through here.
    if (url.pathname.startsWith("/api/")) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    return new Response("Bas Hantu. GET /health for status.\n", {
      status: 404,
    });
  },

  // Exposed for tests: pure-ish helpers on plain objects.
  async scheduled(event, env, ctx) {
    return scheduled(event, env, ctx);
  },
};
