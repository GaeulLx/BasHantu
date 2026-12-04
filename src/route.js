// Bas Hantu — generalised featured-route view.
//
// /api/route/t815 and /api/route/t789: any From/To stop pair on the
// route (loop wrapping via stop_sequence — stops may repeat), ghost
// watch per the route's rule (fixed-trip vs headway), verdict with the
// long-way-round guard, and a walk comparison.

import { FEATURED_ROUTES, loopRideSec, isLongWayRound, parseDeadlineSec, classifyGap, GAP_RULE } from "./featured.js";
import { serviceRunsOn } from "./api.js";
import { classifyGapForStop } from "./precompute.js";
import { safeRead } from "./db.js";

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;

function secOfDayMYT(unixSec) {
  const d = new Date(unixSec * 1000 + MYT_OFFSET_MS);
  return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
}

function fmtHM(sec) {
  sec = ((sec % 86400) + 86400) % 86400;
  return `${String(Math.floor(sec / 3600)).padStart(2, "0")}:${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}`;
}

function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Normalize a static config row into stops/offs/trips shape. */
function normalizeCfg(cfg) {
  // t815_static: {stops:[{seq,stop_id,name,lat,lon}], trips:[{trip_id,service_id,start_sec,offsets}]}
  // t789_static: {pattern:[{seq,stop_id,name,lat,lon}], trips:[{trip_id,service,start,offs,freq:[s,e,h]}]}
  const stops = cfg.stops ?? cfg.pattern ?? [];
  const trips = (cfg.trips ?? []).map((t) => {
    // freq may be [start, end, headway] (flat, t789 shape) or a list of
    // such triples; normalize to a list of triples.
    let freq = t.freq ?? [];
    if (freq.length === 3 && !Array.isArray(freq[0])) {
      freq = [freq];
    }
    return {
      trip_id: t.trip_id,
      service_id: t.service_id ?? t.service,
      start_sec: t.start_sec ?? t.start,
      offsets: t.offsets ?? t.offs,
      freq,
    };
  });
  return { stops, trips };
}

/** Frequency trips relevant now (window covering nowSecOfDay). */
function activeHeadwayTrip(trips, nowSecOfDay, date, weekday, calendar, calendarDates) {
  for (const t of trips) {
    if (!serviceRunsOn(t.service_id, date, weekday, calendar, calendarDates)) continue;
    for (const [fstart, fend, headway] of t.freq ?? []) {
      if (nowSecOfDay >= fstart && nowSecOfDay <= fend) {
        return { trip: t, headway };
      }
    }
  }
  return null;
}

/** Next N scheduled trips reaching `fromSeq` at/after now (any route). */
function nextTripsFor(trips, fromSeq, nowSec, n, date, weekday, calendar, calendarDates) {
  const nowSecOfDay = secOfDayMYT(nowSec);
  const out = [];
  for (const t of trips) {
    if (!serviceRunsOn(t.service_id, date, weekday, calendar, calendarDates)) continue;
    const arriveFrom = t.start_sec + t.offsets[fromSeq - 1];
    if (arriveFrom < nowSecOfDay) continue;
    out.push({ trip_id: t.trip_id, arrive_from: arriveFrom });
  }
  out.sort((a, b) => a.arrive_from - b.arrive_from);
  return out.slice(0, n);
}

/**
 * GET /api/route/:key?from=STOP_NAME&to=STOP_NAME&deadline=HH:MM
 * Generalised featured-route view. Stop names must be on the route.
 */
export async function handleFeaturedRoute(request, env) {
  const url = new URL(request.url);
  const key = url.pathname.split("/").pop();
  const route = FEATURED_ROUTES[key];
  if (!route) {
    return Response.json({ error: "unknown route" }, { status: 404 });
  }
  const resolveStop = (param) => {
    const id = url.searchParams.get(param + "_id");
    return id == null
      ? stops.find((stop) => stop.name === url.searchParams.get(param))
      : stops.find((stop) => String(stop.stop_id) === id);
  };
  const deadlineStr = url.searchParams.get("deadline");
  // day=tomorrow: timetable-only answer for the NEXT service day — live
  // GPS cannot exist for tomorrow, so the response is labelled as such
  const tomorrow = url.searchParams.get("day") === "tomorrow";

  const cfgRow = await safeRead(() =>
    env.DB.prepare("SELECT value, updated_ts FROM app_config WHERE key = ?")
      .bind(route.configKey).first()
  );
  if (cfgRow === null) {
    // D1 erroring: degrade to Insufficient data, not a hard 503 — the
    // breaker reason reaches the rider
    return Response.json({
      error: "Live data temporarily unavailable",
      reason: "D1 read failed — timetable and live status unavailable. Try again shortly.",
    }, { status: 503 });
  }
  if (!cfgRow) {
    return Response.json({ error: "timetable not loaded" }, { status: 503 });
  }
  const raw = JSON.parse(cfgRow.value);
  const cfg = normalizeCfg(raw);
  const stops = cfg.stops;
  const nowSec = Math.floor(Date.now() / 1000);
  const nowSecOfDay = secOfDayMYT(nowSec);

  const fromStop = resolveStop("from");
  const toStop = resolveStop("to");
  if (!fromStop || !toStop) {
    return Response.json({
      error: "stop not on this route",
      route: route.displayId,
      stops: stops.map((stop) => stop.name),
    }, { status: 400 });
  }

  // calendar (route-config carries its own in t815; T789 uses the KL calendar)
  let calendar = raw.calendar ?? [];
  let calendarDates = raw.calendar_dates ?? [];
  if (route.category === "rapid-bus-kl") {
    const cal = await safeRead(() =>
      env.DB.prepare("SELECT data FROM network_calendars WHERE category = 'rapid-bus-kl'").first()
    );
    if (cal) {
      const j = JSON.parse(cal.data);
      calendar = j.calendar ?? [];
      calendarDates = j.calendar_dates ?? [];
    }
  }
  const d = new Date((nowSec + (tomorrow ? 86400 : 0)) * 1000 + MYT_OFFSET_MS);
  const WD = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];
  const weekday = WD[d.getUTCDay()];
  const date = d.toISOString().slice(0, 10).replace(/-/g, "");

  // ride time From -> To with loop wrap
  const offs = cfg.trips[0]?.offsets ?? [];
  const rideSec = loopRideSec(offs, fromStop.seq, toStop.seq);
  if (rideSec == null) {
    return Response.json({ error: "bad stop pair" }, { status: 400 });
  }

  // walk comparison (straight-line)
  const walkDist = haversineM(fromStop.lat, fromStop.lon, toStop.lat, toStop.lon);
  const walkSec = Math.max(60, walkDist / 1.25); // 4.5 km/h
  const longWay = isLongWayRound(rideSec, walkSec);

  // ---- tomorrow mode: timetable-only for the next service day ----
  if (tomorrow) {
    const boardable = nextTripsFor(cfg.trips, fromStop.seq, nowSec, 10, date, weekday, calendar, calendarDates)
      .slice(0, 5);
    const trips = boardable.map((t) => ({
      trip_id: t.trip_id,
      board_at: t.arrive_from,
      board_at_hm: fmtHM(t.arrive_from),
      arrive_to_hm: fmtHM(t.arrive_from + rideSec),
      status: "Scheduled (timetable only)",
      delay_min: null,
      bus_near: null,
      bus_next: null,
      bus_seen_age_sec: null,
    }));
    const parsedDl = parseDeadlineSec(deadlineStr, 0); // against midnight: no past wrap
    const dlSec = parsedDl ? parsedDl.sec : null;
    const withinDl = dlSec != null
      ? trips.find((t) => t.board_at + rideSec <= dlSec)
      : trips[0];
    return Response.json({
      now_ts: nowSec,
      day: "tomorrow",
      route: { key: route.key, id: route.displayId, ghostRule: route.ghostRule },
      from: { name: fromStop.name, seq: fromStop.seq },
      to: { name: toStop.name, seq: toStop.seq },
      ride_min: Math.round(rideSec / 60),
      walk_min: Math.round(walkSec / 60),
      walk_dist_m: Math.round(walkDist),
      long_way_round: longWay,
      route_status: "Timetable only (tomorrow)",
      route_detail: null,
      verdict: withinDl ? "Scheduled option (tomorrow)" : "No more buses tomorrow",
      reason: (withinDl
        ? `Tomorrow's timetable lists a bus at ${withinDl.board_at_hm}, arriving ${withinDl.arrive_to_hm} (timetable only — no live tracking for tomorrow).`
        : "Tomorrow's timetable has no more trips reaching this stop.") +
        (dlSec != null && !withinDl && trips.length
          ? ` First listed departure is ${trips[0].board_at_hm}, later than your ${fmtHM(dlSec)} deadline.`
          : ""),
      trips,
      stops: stops.map((s) => s.name),
      stop_options: stops.map(({ stop_id, name }) => ({ stop_id, name })),
      data: { recorder_live: false, timetable_only: true, tomorrow: true, timetable_updated_ts: cfgRow.updated_ts },
    });
  }

  // recorder health for the route's category (also breaker-guarded: on
  // D1 error we cannot claim the recorder is silent OR healthy)
  const lastOk = await safeRead(() =>
    env.DB.prepare(
      "SELECT MAX(poll_ts) AS t FROM polls WHERE category = ? AND ok = 1"
    ).bind(route.category).first()
  );
  let d1Unavailable = lastOk === null;
  const hasRecentData = !d1Unavailable && lastOk && lastOk.t && lastOk.t <= nowSec && nowSec - lastOk.t < 300;

  // ---- ghost watch per rule ----
  // Live layer comes from route_status, precomputed once per minute by
  // the recorder cron (one 1-row read here instead of re-deriving from
  // the snapshot window per request). D1 errors degrade to Insufficient
  // data — never a ghost verdict without live data behind it.
  const statusRow = await safeRead(() =>
    env.DB.prepare(
      "SELECT status, computed_ts FROM route_status WHERE route_key = ?"
    ).bind(route.key).first()
  );
  if (statusRow === null) d1Unavailable = true;
  const pre = statusRow ? JSON.parse(statusRow.status) : null;

  const trips = [];
  let routeStatus = "Insufficient data";
  let routeDetail = null;
  // staleness notice: last known status served from a row older than 3
  // minutes, a missing row (precompute not run yet), or D1 itself
  // errored — labelled, never silently "Not detected"
  let staleNote = null;
  if (d1Unavailable) {
    staleNote = "Live data temporarily unavailable — showing timetable only.";
  } else if (!pre) {
    staleNote = "Live data temporarily unavailable (not yet computed) — showing timetable only.";
  } else if (nowSec - (pre.computed_ts ?? 0) > 180) {
    staleNote = "Live data temporarily unavailable (last update " +
      Math.round((nowSec - pre.computed_ts) / 60) + " min ago) — showing timetable only.";
  }
  if (route.ghostRule === "fixed-trip") {
    // scheduled trips reaching From at/after now, each matched live
    const next = nextTripsFor(cfg.trips, fromStop.seq, nowSec, 10, date, weekday, calendar, calendarDates);
    let kept = 0;
    for (const t of next) {
      const live = staleNote ? null : pre?.live?.[t.trip_id] ?? null;
      if (hasRecentData && live && live.seq > fromStop.seq) continue; // bus already passed From
      const status = live
        ? (hasRecentData ? live.status : "Insufficient data")
        : (hasRecentData && !staleNote ? "Not detected" : "Insufficient data");
      const boardAt = t.arrive_from + (live && live.delay_sec ? live.delay_sec : 0);
      trips.push({
        trip_id: t.trip_id,
        board_at: boardAt,
        board_at_hm: fmtHM(boardAt),
        arrive_to_hm: fmtHM(boardAt + rideSec),
        status,
        delay_min: live ? Math.round(live.delay_sec / 60) : null,
        bus_near: live ? live.near : null,
        bus_next: live ? live.next : null,
        bus_seen_age_sec: live ? live.age : null,
      });
      if (++kept >= 5) break;
    }
    // route-level status: never a ghost verdict while degraded
    const seen = trips.filter((t) => t.status === "Detected" || t.status === "Delayed");
    routeStatus = !hasRecentData || staleNote ? "Insufficient data"
      : seen.length ? "Detected" : "Not detected";
  } else {
    // GAP rule (T789 headway routes): last pass time of the boarding
    // stop from the precomputed layer; thresholds via GAP_RULE.
    const active = activeHeadwayTrip(cfg.trips, nowSecOfDay, date, weekday, calendar, calendarDates);
    const loopSec = offs[offs.length - 1] - offs[0];
    const headway = active ? active.headway : null;

    // D1 error / stale row: Insufficient data with the explicit reason —
    // a fresh layer classifies normally
    const cls = staleNote
      ? { status: "Insufficient data", note: staleNote }
      : pre
      ? classifyGapForStop(pre, fromStop.stop_id, nowSec, GAP_RULE)
      : classifyGap(null, false, GAP_RULE);
    routeStatus = cls.status;

    const lastPassTs = staleNote ? null : pre?.last_pass?.[String(fromStop.stop_id)] ?? null;
    const lastPassMin = lastPassTs != null ? (nowSec - lastPassTs) / 60 : null;

    routeDetail = {
      rule: "gap",
      loop_min: Math.round(loopSec / 60),
      headway_min: headway ? Math.round(headway / 60) : null,
      minutes_since_bus_passed_boarding: lastPassMin != null ? Math.round(lastPassMin) : null,
      observed_vehicles_now: !staleNote ? pre?.observed_vehicles_now ?? 0 : 0,
      thresholds: { normal: GAP_RULE.normalMin, check: GAP_RULE.checkMin },
      note: cls.note,
      service_note: active ? null : "No frequency window active now — service may be off.",
    };
    // departures for display: at headway cadence from now
    if (headway) {
      const first = Math.ceil((nowSecOfDay + 60) / headway) * headway;
      for (let dep = first, i = 0; i < 4; i++, dep += headway) {
        trips.push({
          trip_id: null,
          board_at: dep,
          board_at_hm: fmtHM(dep),
          arrive_to_hm: fmtHM(dep + rideSec),
          // cadence slots beyond the first carry no per-slot live claim;
          // while degraded they must not read as ghost verdicts either
          status: i === 0 ? routeStatus : staleNote ? "Insufficient data" : "Not detected",
          delay_min: null,
          bus_near: null,
          bus_next: null,
          bus_seen_age_sec: null,
        });
      }
    }
  }

  // ---- verdict ----
  // A deadline means what it says: only a bus scheduled to arrive at or
  // before the deadline supports a Wait. The old code added +240 s of
  // leeway, recommending buses that reached the stop up to 4 minutes
  // AFTER the deadline. And a confident Wait requires live GPS backing:
  // with stale recorder data (Insufficient data) or a possible ghost
  // (Not detected) the timetable alone is not enough to say "Wait".
  let deadlineSec = null;
  let deadlinePast = false;
  const parsedDl = parseDeadlineSec(deadlineStr, nowSecOfDay);
  if (parsedDl) {
    deadlineSec = parsedDl.sec;
    deadlinePast = parsedDl.past;
  }

  const boardable = trips.filter((trip) => trip.board_at >= nowSecOfDay);
  const live = boardable.find((trip) => (trip.status === "Detected" || trip.status === "Delayed") &&
    (deadlineSec == null || trip.board_at + rideSec <= deadlineSec));
  const next = boardable[0];
  let verdict, reason;
  if (deadlinePast) {
    verdict = "That time has already passed";
    reason = `${deadlineStr} is earlier than the current time. Did you mean tomorrow?`;
  } else if (longWay) {
    verdict = "This bus takes the long way round";
    reason = `About ${Math.round(rideSec / 60)} min by bus vs about ${Math.round(walkSec / 60)} min walking (approximate). Consider walking.`;
  } else if (live) {
    verdict = "Wait";
    reason = `Bus boards around ${live.board_at_hm} at ${fromStop.name} and reaches ${toStop.name} around ${live.arrive_to_hm}.`;
  } else if (!next) {
    verdict = "No more buses today";
    reason = "No upcoming service reaching this stop was found.";
  } else if (!hasRecentData || staleNote) {
    verdict = "Live data unavailable — timetable only";
    reason = staleNote
      ? `${staleNote} The timetable lists a bus at ${next.board_at_hm}, arriving ${next.arrive_to_hm}.`
      : `The timetable lists a bus at ${next.board_at_hm}, arriving ${next.arrive_to_hm}.`;
  } else {
    verdict = deadlineSec == null ? "Scheduled option" : "Consider Grab";
    reason = `No live bus is confirmed${deadlineSec == null ? "" : ` to arrive by ${fmtHM(deadlineSec)}`}. Next listed departure is ${next.board_at_hm}.`;
  }

  return Response.json({
    now_ts: nowSec,
    route: { key: route.key, id: route.displayId, ghostRule: route.ghostRule },
    from: { name: fromStop.name, seq: fromStop.seq },
    to: { name: toStop.name, seq: toStop.seq },
    ride_min: Math.round(rideSec / 60),
    walk_min: Math.round(walkSec / 60),
    walk_dist_m: Math.round(walkDist),
    long_way_round: longWay,
    route_status: routeStatus,
    route_detail: routeDetail,
    verdict,
    reason,
    trips,
    stops: stops.map((s) => s.name),
    stop_options: stops.map(({ stop_id, name }) => ({ stop_id, name })),
    data: { recorder_live: hasRecentData, timetable_updated_ts: cfgRow.updated_ts, stale_reason: staleNote },
  });
}
