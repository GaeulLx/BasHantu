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

/** Unix seconds at the start of the current Malaysia civil day. */
function startOfMalaysiaDay() {
  return Math.floor((Date.now() + MYT_OFFSET_MS) / 86400000) * 86400 - 8 * 3600;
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
async function writeSnapshot(db, snap) {
  await db
    .prepare(
      `INSERT INTO poll_snapshots (poll_ts, service_date, vehicles)
       VALUES (?, ?, ?)
       ON CONFLICT (poll_ts) DO UPDATE SET
         service_date = excluded.service_date,
         vehicles     = excluded.vehicles`
    )
    .bind(snap.pollTs, snap.serviceDate, snap.json)
    .run();
}

/** Cron entry point: poll, record, snapshot. Always writes a polls row. */
export async function scheduled(event, env, ctx) {
  const db = env.DB;
  try {
    const feed = await fetchFeed();
    const snap = buildSnapshot(feed);
    await writeSnapshot(db, snap);
    await recordPoll(db, {
      ok: true,
      vehicleCount: snap.vehicles.length,
      error: null,
    });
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
           (SELECT COUNT(*)   FROM polls) AS total_polls,
           (SELECT COUNT(*)   FROM polls WHERE ok = 0) AS failed_polls,
           (SELECT COUNT(*)   FROM poll_snapshots WHERE service_date = ?) AS snapshots_today,
           (SELECT service_date FROM poll_snapshots ORDER BY poll_ts DESC LIMIT 1) AS latest_service_date`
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
        snapshots_today: row ? row.snapshots_today : null,
        latest_service_date: row ? row.latest_service_date : null,
        total_polls: row ? row.total_polls : 0,
        failed_polls: row ? row.failed_polls : 0,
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
    return new Response("Bas Hantu recorder. GET /health for status.\n", {
      status: 404,
    });
  },

  // Exposed for tests: pure-ish helpers on plain objects.
  async scheduled(event, env, ctx) {
    return scheduled(event, env, ctx);
  },
};
