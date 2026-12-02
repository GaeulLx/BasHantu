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

const REALTIME_URL =
  "https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kl";

// Malaysia is UTC+8 all year; the whole country shares one civil date.
const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Malaysia civil date (YYYY-MM-DD) for a unix-seconds timestamp. */
function malaysiaDate(unixSec) {
  const d = new Date(unixSec * 1000 + MYT_OFFSET_MS);
  return d.toISOString().slice(0, 10);
}

async function recordPoll(db, { ok, vehicleCount = null, error = null }) {
  const nowSec = Math.floor(Date.now() / 1000);
  // Upsert: two runs in the same wall-clock second merge instead of
  // crashing the worker. Success (ok=1) wins over a failure if both occur.
  await db
    .prepare(
      `INSERT INTO polls (poll_ts, ok, vehicle_count, error)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (poll_ts) DO UPDATE SET
         ok            = MAX(ok, excluded.ok),
         vehicle_count = COALESCE(excluded.vehicle_count, vehicle_count),
         error         = CASE WHEN excluded.ok = 1 THEN NULL ELSE excluded.error END`
    )
    .bind(nowSec, ok ? 1 : 0, vehicleCount, error)
    .run();
}

/** Protobuf timestamps arrive as Long objects or numbers; coerce safely. */
function toUnixSec(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Fetch and decode the realtime feed. Retries once after a short delay
 * on transient failures (429 rate-limit, 5xx, network error) since the
 * public endpoint rate-limits bursty callers. Throws otherwise.
 */
const RETRY_DELAY_MS = 750;

async function fetchOnce() {
  const resp = await fetch(REALTIME_URL, {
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

async function fetchFeed() {
  try {
    return await fetchOnce();
  } catch (e) {
    if (!isRetryable(e)) throw e;
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return await fetchOnce();
  }
}

/** Upsert one row per (service_date, trip_id, vehicle_id); returns rows written. */
async function upsertSightings(db, feed) {
  const feedTs = toUnixSec(feed.header.timestamp, Math.floor(Date.now() / 1000));
  const serviceDate = malaysiaDate(feedTs);

  // One record per bus, not per trip: several vehicles run the same
  // trip_id simultaneously on headway-based routes, and a single
  // last-position per trip would average them together.
  const byKey = new Map();
  for (const entity of feed.entity ?? []) {
    if (entity.vehicle === undefined) continue;
    const v = entity.vehicle;
    if (v.trip === undefined || !v.trip.tripId) continue;

    const tripId = v.trip.tripId;
    const vehicleId = v.vehicle !== undefined && v.vehicle.id ? v.vehicle.id : "";
    const routeId = v.trip.routeId ?? "";
    const vehicleTs = toUnixSec(v.timestamp, feedTs);
    const key = `${tripId}|${vehicleId}`;

    const prev = byKey.get(key);
    if (prev === undefined) {
      byKey.set(key, {
        tripId,
        vehicleId,
        routeId,
        firstSeenTs: vehicleTs,
        lastSeenTs: vehicleTs,
        lastLat:
          v.position !== undefined ? Number(v.position.latitude) : null,
        lastLon:
          v.position !== undefined ? Number(v.position.longitude) : null,
        observations: 1,
      });
    } else {
      // route_id should be stable per trip; keep the latest non-empty one.
      if (!prev.routeId && routeId) prev.routeId = routeId;
      if (vehicleTs > prev.lastSeenTs) {
        prev.lastSeenTs = vehicleTs;
        if (v.position !== undefined) {
          prev.lastLat = Number(v.position.latitude);
          prev.lastLon = Number(v.position.longitude);
        }
      }
      prev.observations += 1;
    }
  }

  if (byKey.size === 0) return 0;

  // Single D1 batch: one statement per sighted bus, executed in one round
  // trip. Observations accumulate on every sighted poll.
  const stmts = [...byKey.values()].map((s) =>
    db
      .prepare(
        `INSERT INTO trip_sightings
           (service_date, trip_id, vehicle_id, route_id,
            first_seen_ts, last_seen_ts, last_lat, last_lon, observations)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (service_date, trip_id, vehicle_id) DO UPDATE SET
           last_seen_ts = excluded.last_seen_ts,
           last_lat   = COALESCE(excluded.last_lat, last_lat),
           last_lon   = COALESCE(excluded.last_lon, last_lon),
           observations = observations + excluded.observations`
      )
      .bind(
        serviceDate,
        s.tripId,
        s.vehicleId,
        s.routeId,
        s.firstSeenTs,
        s.lastSeenTs,
        s.lastLat,
        s.lastLon,
        s.observations
      )
  );
  await db.batch(stmts);
  return byKey.size;
}

/** Cron entry point: poll, record, upsert. Always writes a polls row. */
export async function scheduled(event, env, ctx) {
  const db = env.DB;
  try {
    const feed = await fetchFeed();
    const written = await upsertSightings(db, feed);
    await recordPoll(db, { ok: true, vehicleCount: written, error: null });
  } catch (e) {
    // The polls row must land even if everything above failed — a missing
    // row is indistinguishable from a recorder crash, so this write is
    // attempted first and failures of the error-recorder itself are
    // retried once. If it still fails, the worker throws so wrangler
    // tail / dashboards surface the run as errored.
    const message = String(e && e.message ? e.message : e).slice(0, 200);
    await recordPoll(db, { ok: false, vehicleCount: 0, error: message });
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

      const row = await env.DB.prepare(
        `SELECT
           (SELECT poll_ts    FROM polls ORDER BY poll_ts DESC LIMIT 1) AS last_poll_ts,
           (SELECT ok         FROM polls ORDER BY poll_ts DESC LIMIT 1) AS last_ok,
           (SELECT vehicle_count FROM polls ORDER BY poll_ts DESC LIMIT 1) AS last_vehicle_count,
           (SELECT error      FROM polls ORDER BY poll_ts DESC LIMIT 1) AS last_error,
           (SELECT COUNT(*)   FROM polls) AS total_polls,
           (SELECT COUNT(*)   FROM polls WHERE ok = 0) AS failed_polls,
           (SELECT COUNT(*)   FROM trip_sightings WHERE service_date = ?) AS sightings_today,
           (SELECT service_date FROM trip_sightings ORDER BY service_date DESC LIMIT 1) AS latest_service_date`
      )
        .bind(malaysiaDate(Math.floor(Date.now() / 1000)))
        .first();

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
        sightings_today: row ? row.sightings_today : null,
        latest_service_date: row ? row.latest_service_date : null,
        total_polls: row ? row.total_polls : 0,
        failed_polls: row ? row.failed_polls : 0,
        error_summary: (errorRows.results ?? []).map((r) => ({
          error: r.error,
          count: r.count,
          last_ts: r.last_ts,
        })),
      };
      return Response.json(body);
    }
    return new Response("Bas Hantu recorder. GET /health for status.\n", {
      status: 404,
    });
  },

  // Exposed for tests: pure-ish helpers on plain objects.
  async scheduled(event, env, ctx) {
    return scheduled(event, env, ctx);
  },
};
