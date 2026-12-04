// Bas Hantu — featured-route status precompute.
//
// The ghost-watch math (fixed-trip matcher for T815, gap rule for T789)
// used to run per API request: each My Bus check re-read the snapshot
// window and matched trips against live vehicles, costing thousands of
// D1 rows per request. This module computes the same live layer ONCE
// per minute inside the recorder cron and stores one small JSON row per
// route in route_status. The API handlers read that row (1 row) and
// merge it with per-request deadline/stop-pair math, which is pure
// timetable arithmetic over the cached config.
//
// Stored payloads are pair-independent so any From/To works:
// - fixed-trip routes: per-trip live sightings
//   { trip_id: { status, delay_sec, seq, near, next, age } }
// - gap routes: last pass time per boarding stop { stop_id: ts }
//   plus observed-vehicle count (route-wide).
//
// Computation functions are exported for unit tests (no DB required).

import { FEATURED_ROUTES, nearestStopIndex, classifyGap, GAP_RULE } from "./featured.js";
import { serviceRunsOn } from "./api.js";

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Timestamp parts (Malaysia civil date + weekday) for unix seconds. */
export function malaysiaParts(unixSec) {
  const d = new Date(unixSec * 1000 + MYT_OFFSET_MS);
  const WD = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  return {
    date: d.toISOString().slice(0, 10).replace(/-/g, ""),
    weekday: WD[d.getUTCDay()],
    secOfDay: d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds(),
  };
}

/** Normalize a static config row into stops/trips shape (route.js parity). */
export function normalizeCfg(raw) {
  const stops = raw.stops ?? raw.pattern ?? [];
  const trips = (raw.trips ?? []).map((t) => {
    let freq = t.freq ?? [];
    if (freq.length === 3 && !Array.isArray(freq[0])) freq = [freq];
    return {
      trip_id: t.trip_id,
      service_id: t.service_id ?? t.service,
      start_sec: t.start_sec ?? t.start,
      offsets: t.offsets ?? t.offs,
      freq,
    };
  });
  return { stops, trips, calendar: raw.calendar ?? [], calendar_dates: raw.calendar_dates ?? [] };
}

/**
 * FIXED-TRIP live layer (T815): freshest sighting of every trip seen in
 * the latest snapshots (under 5 min old), projected onto the trip's
 * stop sequence. vehicles: [vehicle_id, trip_id, route_id, lat, lon, ts].
 * Returns { [trip_id]: { status, delay_sec, seq, near, next, age } }.
 */
export function fixedTripLive(cfg, vehicles, nowSec, hasRecentData) {
  const stops = cfg.stops;
  // freshest sighting per trip
  const freshest = new Map();
  for (const v of vehicles ?? []) {
    const age = nowSec - v[5];
    if (!Number.isFinite(age) || age < 0 || age >= 300) continue;
    const prev = freshest.get(v[1]);
    if (!prev || v[5] > prev[5]) freshest.set(v[1], v);
  }
  const live = {};
  for (const [tripId, v] of freshest) {
    const trip = cfg.trips.find((t) => t.trip_id === tripId);
    if (!trip || v[3] == null || v[4] == null) continue;
    const offs = trip.offsets;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < stops.length; i++) {
      const dx = stops[i].lat - v[3], dy = (stops[i].lon - v[4]) * 0.9986;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = i; }
    }
    const schedAtStop = offs[Math.min(best, offs.length - 1)];
    const bd = new Date((v[5] + 8 * 3600) * 1000);
    const busSecOfDay = bd.getUTCHours() * 3600 + bd.getUTCMinutes() * 60 + bd.getUTCSeconds();
    let delay = busSecOfDay - (trip.start_sec + schedAtStop);
    if (delay > 43200) delay -= 86400;
    if (delay < -43200) delay += 86400;
    const delaySec = Math.round(delay);
    live[tripId] = {
      status: !hasRecentData ? "Insufficient data" : delaySec > 300 ? "Delayed" : "Detected",
      delay_sec: delaySec,
      seq: best + 1,
      near: stops[best].name,
      next: stops[(best + 1) % stops.length].name,
      age: nowSec - v[5],
    };
  }
  return live;
}

/**
 * GAP rule live layer (T789): last time a bus was observed PASSING each
 * stop, from vehicle progress across consecutive snapshots (wrap-aware,
 * laps tracked). snapshots: [{poll_ts, vehicles}] time-ascending.
 * Returns { last_pass: { [stop_id]: ts }, observed_now, recorder_fresh }.
 */
export function gapLiveLayer(cfg, snapshots, nowSec, hasRecentData) {
  const stops = cfg.stops;
  const liveRouteId = FEATURED_ROUTES.t789.liveRouteId;

  const allSightings = [];
  for (const s of snapshots ?? []) {
    let vs;
    try { vs = typeof s.vehicles === "string" ? JSON.parse(s.vehicles) : s.vehicles; } catch { continue; }
    for (const v of vs ?? []) {
      if (v[2] !== liveRouteId) continue;
      const idx = nearestStopIndex(stops, v[3], v[4]);
      allSightings.push({ ts: v[5], vehicleId: v[0], idx });
    }
  }
  const byVehicle = new Map();
  for (const s of allSightings) {
    if (!byVehicle.has(s.vehicleId)) byVehicle.set(s.vehicleId, []);
    byVehicle.get(s.vehicleId).push(s);
  }
  const sightings = [];
  for (const [vid, list] of byVehicle) {
    list.sort((a, b) => a.ts - b.ts);
    let laps = 0, prevIdx = null;
    for (const s of list) {
      if (prevIdx != null && s.idx < prevIdx - 5) laps++;
      sightings.push({ ...s, progress: s.idx + laps * stops.length });
      prevIdx = s.idx;
    }
  }
  sightings.sort((a, b) => a.ts - b.ts);

  // pass events per stop: between consecutive sightings of a vehicle,
  // every stop index whose lap-adjusted threshold falls in
  // (prevProgress, progress] was passed; a stop repeated in the pattern
  // (e.g. seq 1 and 22 are the same physical stop) shares pass times
  const lastPass = new Map(); // stop_id -> latest pass ts
  for (const [vid] of byVehicle) {
    const sorted = sightings.filter((s) => s.vehicleId === vid);
    let prevProgress = null;
    for (const s of sorted) {
      if (prevProgress != null) {
        for (let k = 0; k < stops.length; k++) {
          // find the latest pass of stop k within (prevProgress, progress]:
          // occurrences across laps; the sighting ts is the best estimate
          // of when the crossing happened
          for (let lap = 0; lap <= 3; lap++) {
            const bp = k + lap * stops.length;
            if (prevProgress < bp && s.progress >= bp) {
              const sid = String(stops[k].stop_id);
              if (!lastPass.has(sid) || s.ts > lastPass.get(sid)) lastPass.set(sid, s.ts);
            }
          }
        }
      }
      prevProgress = s.progress;
    }
  }

  const lastSnapTs = snapshots?.length ? snapshots[snapshots.length - 1].poll_ts : 0;
  const recorderFresh =
    nowSec - lastSnapTs < GAP_RULE.recorderGapMin * 60 && hasRecentData;
  const recent = sightings.filter((s) => nowSec - s.ts < 300);
  const observedNow = new Set(recent.map((s) => s.vehicleId)).size;

  const lastPassObj = {};
  for (const [sid, ts] of lastPass) lastPassObj[sid] = ts;
  return { last_pass: lastPassObj, observed_now: observedNow, recorder_fresh: recorderFresh };
}

/** Classify the gap rule for one boarding stop from a stored live layer. */
export function classifyGapForStop(liveLayer, boardingStopId, nowSec, rule = GAP_RULE) {
  const ts = liveLayer?.last_pass?.[String(boardingStopId)] ?? null;
  const lastPassMin = ts != null ? (nowSec - ts) / 60 : null;
  const fresh = Boolean(liveLayer?.recorder_fresh);
  return classifyGap(lastPassMin, fresh, rule);
}

/**
 * Compute + persist the status row for one featured route.
 * Called from the cron after a successful poll of the route's category.
 */
export async function precomputeRoute(env, routeKey, nowSec) {
  const route = FEATURED_ROUTES[routeKey];
  const db = env.DB;

  const cfgRow = await db
    .prepare("SELECT value FROM app_config WHERE key = ?")
    .bind(route.configKey)
    .first();
  if (!cfgRow) return; // timetable not loaded — nothing to precompute

  // recorder health for this category
  const lastOk = await db
    .prepare("SELECT MAX(poll_ts) AS t FROM polls WHERE category = ? AND ok = 1")
    .bind(route.category)
    .first();
  const hasRecentData = lastOk && lastOk.t && lastOk.t <= nowSec && nowSec - lastOk.t < 300;

  const cfg = normalizeCfg(JSON.parse(cfgRow.value));

  let payload;
  if (route.ghostRule === "fixed-trip") {
    // freshest snapshots of this category: 3-snapshot window, the same
    // window the legacy matcher used (older sightings are dropped anyway)
    const snaps = await db
      .prepare(
        `SELECT poll_ts, vehicles FROM poll_snapshots WHERE category = ?
         ORDER BY poll_ts DESC LIMIT 3`
      )
      .bind(route.category)
      .all();
    const vehicles = [];
    for (const s of [...(snaps.results ?? [])].reverse()) {
      try { vehicles.push(...JSON.parse(s.vehicles)); } catch {}
    }
    const live = fixedTripLive(cfg, vehicles, nowSec, hasRecentData);
    payload = {
      computed_ts: nowSec,
      rule: "fixed-trip",
      live,
      recorder_live: hasRecentData,
    };
  } else {
    // gap rule: 30-snapshot window, time-ascending
    const snaps = await db
      .prepare(
        `SELECT poll_ts, vehicles FROM poll_snapshots WHERE category = ?
         ORDER BY poll_ts DESC LIMIT 30`
      )
      .bind(route.category)
      .all();
    const layer = gapLiveLayer(
      cfg, [...(snaps.results ?? [])].reverse(), nowSec, hasRecentData
    );
    payload = {
      computed_ts: nowSec,
      rule: "gap",
      last_pass: layer.last_pass,
      observed_vehicles_now: layer.observed_now,
      recorder_fresh: layer.recorder_fresh,
      recorder_live: hasRecentData,
    };
  }

  await db
    .prepare(
      `INSERT INTO route_status (route_key, computed_ts, status) VALUES (?, ?, ?)
       ON CONFLICT (route_key) DO UPDATE SET
         computed_ts = excluded.computed_ts,
         status      = excluded.status`
    )
    .bind(routeKey, nowSec, JSON.stringify(payload))
    .run();
}

/** After a successful poll of `category`, refresh dependent routes. */
export async function precomputeForCategory(env, category, nowSec) {
  for (const key of Object.keys(FEATURED_ROUTES)) {
    if (FEATURED_ROUTES[key].category !== category) continue;
    try {
      await precomputeRoute(env, key, nowSec);
    } catch (e) {
      // precompute must never fail the poll write itself
      console.error(`precompute ${key} failed: ${e && e.message}`);
    }
  }
}
