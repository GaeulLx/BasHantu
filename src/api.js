// Bas Hantu — T815 core API.
//
// All data comes from D1 (app_config.t815_static for the timetable,
// poll_snapshots for live positions). The public data.gov.my feed is
// never called from here — the recorder owns that.
//
// Route shape: T815 is a one-way loop, MRT Phileo Damansara -> UM
// circuit -> Phileo. Rider journey modeled: board KK10 (stop
// 12000801, sequence 14), alight Phileo (stop 12000750, sequence 28).

import { parseDeadlineSec } from "./featured.js";
import { safeRead } from "./db.js";

export const BOARDING_STOP_ID = "12000801"; // KOLEJ KEDIAMAN KESEPULUH (KK10)
export const BOARDING_SEQ = 14;
export const ALIGHT_STOP_ID = "12000750"; // MRT PHILEO DAMANSARA PINTU A
export const ALIGHT_SEQ = 28;

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;

const WEEKDAY_FULL = [
  "sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday",
];

function malaysiaDateParts(unixSec) {
  const d = new Date(unixSec * 1000 + MYT_OFFSET_MS);
  return {
    date: d.toISOString().slice(0, 10).replace(/-/g, ""),
    weekday: WEEKDAY_FULL[d.getUTCDay()],
  };
}

function secOfDayMYT(unixSec) {
  const d = new Date(unixSec * 1000 + MYT_OFFSET_MS);
  return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
}

function fmtHM(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Does service_id run on this Malaysia civil date?
 * calendar: weekday flags + date range; calendar_dates: exception_type
 * 1 = added, 2 = removed. mrtfeeder has no route-level colors etc.
 */
export function serviceRunsOn(serviceId, dateStr, weekday, calendar, calendarDates) {
  let runs = null;
  for (const c of calendar) {
    if (c.service_id !== serviceId) continue;
    if (dateStr < c.start_date || dateStr > c.end_date) {
      runs = false;
      break;
    }
    runs = c[weekday] === "1";
    break;
  }
  for (const cd of calendarDates) {
    if (cd.service_id === serviceId && cd.date === dateStr) {
      runs = cd.exception_type === "1";
    }
  }
  return runs === true;
}

/**
 * Next N scheduled T815 trips that reach KK10 at/after `nowSec`.
 * Each carries scheduled times at boarding (seq 14) and alight (seq 28).
 */
export function nextTrips(cfg, nowSec, n = 5) {
  const { date, weekday } = malaysiaDateParts(nowSec);
  const nowSecOfDay = secOfDayMYT(nowSec);

  const out = [];
  for (const t of cfg.trips) {
    if (!serviceRunsOn(t.service_id, date, weekday, cfg.calendar, cfg.calendar_dates)) {
      continue;
    }
    const arriveKK10 = t.start_sec + t.offsets[BOARDING_SEQ - 1];
    const arrivePhileo = t.start_sec + t.offsets[ALIGHT_SEQ - 1];
    if (arriveKK10 < nowSecOfDay) continue; // already passed KK10
    out.push({
      trip_id: t.trip_id,
      service_id: t.service_id,
      sched_arrive_kk10: arriveKK10,
      sched_arrive_phileo: arrivePhileo,
    });
  }
  // trips.txt order is not chronological; sort before slicing
  out.sort((a, b) => a.sched_arrive_kk10 - b.sched_arrive_kk10);
  return out.slice(0, n);
}

/**
 * Find this trip's bus in the latest snapshot(s) of a feed category
 * (defaults to mrtfeeder — T815's feed). Returns { vehicle, snapshot_ts,
 * age } or null. Looks back up to 3 snapshots but only accepts a
 * sighting whose own timestamp is less than 5 minutes old.
 */
export async function findVehicle(db, tripId, nowSec, category = "rapid-bus-mrtfeeder") {
  const rows = await db
    .prepare(
      `SELECT poll_ts, vehicles FROM poll_snapshots
       WHERE category = ?
       ORDER BY poll_ts DESC LIMIT 3`
    )
    .bind(category)
    .all();
  for (const r of rows.results ?? []) {
    const vehicles = JSON.parse(r.vehicles);
    for (const v of vehicles) {
      if (v[1] !== tripId) continue;
      const age = nowSec - v[5];
      if (!Number.isFinite(age) || age < 0 || age >= 300) continue; // stale sighting, keep looking
      return { vehicle: v, snapshot_ts: r.poll_ts, age };
    }
  }
  return null;
}

/**
 * Project the bus onto the trip's stop sequence by nearest-stop distance,
 * then interpolate progress by distance along the ordered stop polyline.
 * Returns { seq, frac_between, delay_sec, passed_kk10 } | null.
 */
export function projectOntoTrip(cfg, trip, vehicle) {
  const lat = vehicle[3];
  const lon = vehicle[4];
  if (lat == null || lon == null) return null;
  const stops = cfg.stops;

  // distance to each stop; find nearest two consecutive stops
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * 111320; // rough meters
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < stops.length; i++) {
    const d = Math.hypot(lat - stops[i].lat, lon - stops[i].lon);
    if (d < bestD) { bestD = d; best = i; }
  }
  // nearest stop index is 0-based; stop_sequence = i+1
  const seq = best + 1;
  const passedKK10 = seq > BOARDING_SEQ;

  // scheduled time at the bus's nearest stop
  const offs = trip.offsets;
  const schedAtStop = offs[Math.min(best, offs.length - 1)];
  const busTs = vehicle[5];
  // delay: compare bus time-of-day vs scheduled time-of-day at position
  const d = new Date((busTs + 8 * 3600) * 1000);
  const busSecOfDay = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  const schedSecOfDay = trip.start_sec + schedAtStop;
  let delay = busSecOfDay - schedSecOfDay;
  // wrap-around guard (bus near midnight)
  if (delay > 43200) delay -= 86400;
  if (delay < -43200) delay += 86400;

  return {
    seq,
    delay_sec: Math.round(delay),
    passed_kk10: passedKK10,
    near_stop: stops[best].name,
    // next stop along the trip (wrap to first on loops)
    next_stop: stops[(best + 1) % stops.length].name,
  };
}

/**
 * Status label per the design's ghost watch list:
 * - Detected: seen on GPS, on/ahead of schedule (delay <= 5 min)
 * - Delayed: seen, running >= 5 min behind
 * - Not detected: no GPS match for the trip (never say "cancelled")
 * - Insufficient data: recorder gap (no recent snapshots at all)
 */
export function statusFor(found, proj, snapshotInfo) {
  if (!snapshotInfo.hasRecentData) return "Insufficient data";
  if (!found) return "Not detected";
  if (!proj) return "Insufficient data";
  if (proj.delay_sec > 300) return "Delayed";
  return "Detected";
}

/** GET /api/t815?deadline=HH:MM (MYT). Returns trips + verdict. */
export async function handleT815(request, env) {
  const url = new URL(request.url);
  const deadlineStr = url.searchParams.get("deadline"); // "HH:MM"
  const cfgRow = await safeRead(() =>
    env.DB.prepare("SELECT value, updated_ts FROM app_config WHERE key = 't815_static'").first()
  );
  if (cfgRow === null) {
    // D1 erroring: degrade explicitly, never a ghost verdict
    return Response.json({
      error: "Live data temporarily unavailable",
      reason: "D1 read failed — timetable and live status unavailable. Try again shortly.",
    }, { status: 503 });
  }
  if (!cfgRow) {
    return Response.json({ error: "timetable not loaded" }, { status: 503 });
  }
  const cfg = JSON.parse(cfgRow.value);
  const nowSec = Math.floor(Date.now() / 1000);

  // recorder health: any successful mrtfeeder poll within 5 min?
  const lastOk = await safeRead(() =>
    env.DB.prepare(
      `SELECT MAX(poll_ts) AS t FROM polls WHERE category = 'rapid-bus-mrtfeeder' AND ok = 1`
    ).first()
  );
  const hasRecentData = lastOk !== null && lastOk && lastOk.t && lastOk.t <= nowSec && nowSec - lastOk.t < 300;

  // Live per-trip sightings come from the route_status row the cron
  // precomputes each minute (one 1-row read) — the legacy behavior is
  // identical: freshest sighting under 5 min old, projected onto the
  // trip's stop sequence for delay / near / next. A D1 error, a missing
  // row (precompute has not run yet), or a row older than 3 minutes
  // degrades every trip to Insufficient data.
  const statusRow = await safeRead(() =>
    env.DB.prepare("SELECT status FROM route_status WHERE route_key = 't815'").first()
  );
  const d1Unavailable = lastOk === null || statusRow === null;
  let live = {};
  let staleNote = d1Unavailable
    ? "Live data temporarily unavailable — showing timetable only."
    : null;
  if (statusRow && !d1Unavailable) {
    const pre = JSON.parse(statusRow.status);
    live = pre.live ?? {};
    if (nowSec - (pre.computed_ts ?? 0) > 180) {
      staleNote = "Live data temporarily unavailable (last update " +
        Math.round((nowSec - pre.computed_ts) / 60) + " min ago) — showing timetable only.";
      live = {};
    }
  }

  // timetable validity: calendar covers a fixed window; past it the
  // "no trips" answer is about our data, not the operator's service.
  const calEnd = cfg.calendar.reduce(
    (mx, c) => (c.end_date > mx ? c.end_date : mx), "00000000"
  );
  const calEndHM = `${calEnd.slice(0, 4)}-${calEnd.slice(4, 6)}-${calEnd.slice(6, 8)}`;

  // ---- tomorrow mode: timetable-only for the next service day ----
  if (url.searchParams.get("day") === "tomorrow") {
    const tomorrowSec = nowSec + 86400;
    const tTrips = nextTrips(cfg, tomorrowSec, 5);
    const detailedT = tTrips.map((t) => ({
      trip_id: t.trip_id,
      sched_arrive_kk10: t.sched_arrive_kk10,
      sched_arrive_kk10_hm: fmtHM(t.sched_arrive_kk10),
      sched_arrive_phileo: t.sched_arrive_phileo,
      sched_arrive_phileo_hm: fmtHM(t.sched_arrive_phileo),
      eta_arrive_kk10_hm: fmtHM(t.sched_arrive_kk10),
      status: "Scheduled (timetable only)",
      board_at: t.sched_arrive_kk10,
      arrival_at: t.sched_arrive_phileo,
      delay_min: null,
      passed_kk10: false,
      bus_near: null,
      bus_next: null,
      bus_seen_age_sec: null,
    }));
    const parsed = parseDeadlineSec(deadlineStr, 0); // vs midnight: no past wrap
    const dlSec = parsed ? parsed.sec : null;
    const withinDl = dlSec != null
      ? detailedT.find((t) => t.arrival_at <= dlSec)
      : detailedT[0];
    return Response.json({
      now_ts: nowSec,
      day: "tomorrow",
      deadline: deadlineStr ?? null,
      service_note: "T815 is a one-way loop; no direct alternative bus on this route",
      timetable_valid_to: calEndHM,
      verdict: withinDl ? "Scheduled option (tomorrow)" : "No more buses tomorrow",
      reason: withinDl
        ? `Tomorrow's timetable lists a bus at KK10 around ${withinDl.sched_arrive_kk10_hm}, reaching Phileo around ${withinDl.sched_arrive_phileo_hm} (timetable only — no live tracking for tomorrow).`
        : "Tomorrow's timetable has no more trips reaching KK10 after that time.",
      trips: detailedT,
      stop_options: cfg.stops.map(({ stop_id, name }) => ({ stop_id, name })),
      data: {
        live_source: "timetable only",
        recorder_live: false,
        timetable_only: true,
        tomorrow: true,
        timetable_updated_ts: cfgRow.updated_ts,
      },
    });
  }

  // Fetch more than needed: trips whose live bus has already passed KK10
  // (a delayed running bus whose scheduled time was minutes ago) must be
  // dropped from the rider's "next buses" list, so we over-fetch and
  // filter after live lookup.
  const trips = nextTrips(cfg, nowSec, 10);
  const detailed = [];
  for (const t of trips) {
    const found = live[t.trip_id] ?? null;
    // degraded (stale precompute row or D1 error) trips are Insufficient
    // data — a ghost verdict needs live data behind it
    const status = found
      ? (hasRecentData ? found.status : "Insufficient data")
      : (hasRecentData && !staleNote ? "Not detected" : "Insufficient data");
    const eta_kk10 = found && found.seq <= BOARDING_SEQ && found.delay_sec
      ? t.sched_arrive_kk10 + found.delay_sec
      : t.sched_arrive_kk10;
    const passedKk10 = hasRecentData && found && found.seq > BOARDING_SEQ;
    // A bus that already passed KK10 cannot be boarded; drop it from the
    // next-buses list (the design says "if the live bus has already passed
    // KK10, say so" — it appears in the list only if still boardable).
    if (passedKk10) continue;
    detailed.push({
      trip_id: t.trip_id,
      sched_arrive_kk10: t.sched_arrive_kk10,
      sched_arrive_kk10_hm: fmtHM(t.sched_arrive_kk10),
      sched_arrive_phileo: t.sched_arrive_phileo,
      sched_arrive_phileo_hm: fmtHM(t.sched_arrive_phileo),
      eta_arrive_kk10_hm: fmtHM(eta_kk10),
      status,
      board_at: eta_kk10,
      arrival_at: t.sched_arrive_phileo + (found?.delay_sec ?? 0),
      delay_min: found ? Math.round(found.delay_sec / 60) : null,
      passed_kk10: false,
      bus_near: found ? found.near : null,
      bus_next: found ? found.next : null,
      bus_seen_age_sec: found ? found.age : null,
    });
    if (detailed.length >= 5) break;
  }

  // deadline parse: "00:30" at 23:40 means tomorrow (early-morning
  // wrap); any other past time is genuinely past — clear message, no
  // wrap, never a false verdict.
  let deadlineSec = null;
  let deadlineValid = false;
  let deadlinePast = false;
  const nowSecOfDay = secOfDayMYT(nowSec);
  const parsed = parseDeadlineSec(deadlineStr, nowSecOfDay);
  if (parsed) {
    deadlineSec = parsed.sec;
    deadlineValid = true;
    deadlinePast = parsed.past;
  }

  const dateNow = malaysiaDateParts(nowSec).date;
  const timetableExpired = dateNow > calEnd;

  // verdict: if any GPS-backed trip reaches Phileo by the deadline -> Wait.
  // No leeway: a bus arriving after the deadline does not earn a Wait,
  // and without live GPS the timetable alone never gets a confident Wait.
  let verdict, reason;
  const best = detailed.find(
    (t) =>
      (t.status === "Detected" || t.status === "Delayed") &&
      deadlineValid && t.board_at >= nowSecOfDay && t.arrival_at <= deadlineSec
  );
  if (!deadlineValid) {
    verdict = "Enter a deadline to get a verdict";
    reason = "Showing next scheduled trips without a deadline.";
  } else if (deadlinePast) {
    verdict = "That time has already passed";
    reason = `${deadlineStr} is earlier than the current time. Did you mean tomorrow?`;
  } else if (best) {
    verdict = "Wait";
    reason = `The bus is estimated to reach Phileo around ${fmtHM(best.arrival_at)}, due by ${fmtHM(deadlineSec)}.`;
  } else if (detailed.length === 0) {
    if (timetableExpired) {
      verdict = "Timetable data expired";
      reason = `Our T815 timetable only covers service through ${calEndHM}. The static GTFS needs a refresh before we can show trips — check back soon.`;
    } else {
      verdict = "No more buses today";
      reason = "The T815 timetable has no more trips reaching KK10 today. The last departure is around 23:30.";
    }
  } else if (!hasRecentData || staleNote) {
    // recorder stale / D1 error, but trips exist: no confident verdict
    verdict = "Live data unavailable — timetable only";
    reason = staleNote
      ? `${staleNote} Next scheduled bus: ${detailed[0].sched_arrive_kk10_hm}.`
      : `The recorder hasn't seen the feed in the last 5 minutes, so these are scheduled times without live confirmation. Next scheduled bus: ${detailed[0].sched_arrive_kk10_hm}.`;
  } else {
    const nextAny = detailed.find(
      (t) => t.status === "Detected" || t.status === "Delayed"
    );
    if (nextAny && nextAny.status === "Not detected") {
      verdict = "Consider Grab";
      reason = "Next scheduled buses are not showing on GPS (possible ghost bus) and would miss your deadline anyway.";
    } else if (nextAny) {
      verdict = "Consider Grab";
      reason = `Earliest GPS-confirmed arrival at Phileo is ${fmtHM(
        nextAny.status === "Delayed"
          ? nextAny.sched_arrive_phileo + (nextAny.delay_min || 0) * 60
          : nextAny.sched_arrive_phileo
      )}, after your ${fmtHM(deadlineSec)} deadline.`;
    } else {
      verdict = "Consider Grab";
      reason = "No live GPS data for upcoming trips; can't confirm any bus makes your deadline.";
    }
  }

  return Response.json({
    now_ts: nowSec,
    deadline: deadlineStr ?? null,
    service_note: "T815 is a one-way loop; no direct alternative bus on this route",
    timetable_valid_to: calEndHM,
    verdict,
    reason,
    trips: detailed,
    stop_options: cfg.stops.map(({ stop_id, name }) => ({ stop_id, name })),
    data: {
      live_source: "D1 route_status (precomputed by the recorder)",
      stale_reason: staleNote,
      timetable_updated_ts: cfgRow.updated_ts,
      recorder_live: hasRecentData,
    },
  });
}
