// Bas Hantu — generalised featured-route view.
//
// /api/route/t815 and /api/route/t789: any From/To stop pair on the
// route (loop wrapping via stop_sequence — stops may repeat), ghost
// watch per the route's rule (fixed-trip vs headway), verdict with the
// long-way-round guard, and a walk comparison.

import { FEATURED_ROUTES, loopRideSec, isLongWayRound, nearestStopIndex, lastPassTs, classifyGap, GAP_RULE, parseDeadlineSec } from "./featured.js";
import { serviceRunsOn, findVehicle, projectOntoTrip, statusFor } from "./api.js";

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

  const cfgRow = await env.DB.prepare(
    "SELECT value, updated_ts FROM app_config WHERE key = ?"
  ).bind(route.configKey).first();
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
    const cal = await env.DB.prepare(
      "SELECT data FROM network_calendars WHERE category = 'rapid-bus-kl'"
    ).first();
    if (cal) {
      const j = JSON.parse(cal.data);
      calendar = j.calendar ?? [];
      calendarDates = j.calendar_dates ?? [];
    }
  }
  const d = new Date(nowSec * 1000 + MYT_OFFSET_MS);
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

  // recorder health for the route's category
  const lastOk = await env.DB.prepare(
    "SELECT MAX(poll_ts) AS t FROM polls WHERE category = ? AND ok = 1"
  ).bind(route.category).first();
  const hasRecentData = lastOk && lastOk.t && lastOk.t <= nowSec && nowSec - lastOk.t < 300;

  // ---- ghost watch per rule ----
  const trips = [];
  let routeStatus = "Insufficient data";
  let routeDetail = null;
  if (route.ghostRule === "fixed-trip") {
    // scheduled trips reaching From at/after now, each matched live
    const next = nextTripsFor(cfg.trips, fromStop.seq, nowSec, 10, date, weekday, calendar, calendarDates);
    let kept = 0;
    for (const t of next) {
      const found = await findVehicle(env.DB, t.trip_id, nowSec, route.category);
      const trip = cfg.trips.find((x) => x.trip_id === t.trip_id);
      const proj = found ? projectOntoTrip({ stops }, trip, found.vehicle) : null;
      if (hasRecentData && proj && proj.seq > fromStop.seq) continue; // bus already passed From
      const status = statusFor(found, proj, { hasRecentData });
      const boardAt = t.arrive_from + (proj && proj.delay_sec ? proj.delay_sec : 0);
      trips.push({
        trip_id: t.trip_id,
        board_at: boardAt,
        board_at_hm: fmtHM(boardAt),
        arrive_to_hm: fmtHM(boardAt + rideSec),
        status,
        delay_min: proj ? Math.round(proj.delay_sec / 60) : null,
        bus_near: proj ? proj.near_stop : null,
        bus_next: proj ? proj.next_stop : null,
        bus_seen_age_sec: found ? found.age : null,
      });
      if (++kept >= 5) break;
    }
    // route-level status
    const seen = trips.filter((t) => t.status === "Detected" || t.status === "Delayed");
    routeStatus = !hasRecentData ? "Insufficient data"
      : seen.length ? "Detected" : "Not detected";
  } else {
    // GAP rule (T789 headway routes): time since the last observed bus
    // PASSED the boarding stop, using progress along the route across
    // consecutive snapshots. Thresholds are tunable via GAP_RULE.
    const active = activeHeadwayTrip(cfg.trips, nowSecOfDay, date, weekday, calendar, calendarDates);
    const loopSec = offs[offs.length - 1] - offs[0];
    const headway = active ? active.headway : null;

    // Pull a 30-snapshot window (~30 min of history — enough pass events
    // for a 20-min loop with 15-30 min headways, while keeping D1
    // reads lean; the idx_snapshots_cat_ts index makes this a seek.)
    const snaps = await env.DB.prepare(
      `SELECT poll_ts, vehicles FROM poll_snapshots WHERE category = ?
       ORDER BY poll_ts DESC LIMIT 30`
    ).bind(route.category).all();

    // Build time-ordered per-vehicle sightings with route progress.
    // Wrap-aware index: track lap count so progress is monotonic across
    // the loop restart (idx 21 -> 0 is forward progress, not backward).
    const allSightings = [];
    for (const s of [...(snaps.results ?? [])].reverse()) {
      let vs;
      try { vs = JSON.parse(s.vehicles); } catch { continue; }
      for (const v of vs) {
        if (v[2] !== route.liveRouteId) continue;
        const idx = nearestStopIndex(stops, v[3], v[4]);
        allSightings.push({ ts: v[5], poll_ts: s.poll_ts, vehicleId: v[0], idx });
      }
    }
    // convert to monotonic progress: per vehicle, add loopLength each
    // time the index wraps backwards (new lap)
    const byVehicle = new Map();
    for (const s of allSightings) {
      if (!byVehicle.has(s.vehicleId)) byVehicle.set(s.vehicleId, []);
      byVehicle.get(s.vehicleId).push(s);
    }
    const boardingIdx = fromStop.seq - 1;
    const sightings = [];
    for (const [vid, list] of byVehicle) {
      list.sort((a, b) => a.ts - b.ts);
      let laps = 0, prevIdx = null;
      for (const s of list) {
        if (prevIdx != null && s.idx < prevIdx - 5) laps++; // wrap
        const progress = s.idx + laps * stops.length;
        sightings.push({ ...s, vehicleId: vid, progress, idx: s.idx });
        prevIdx = s.idx;
      }
    }
    sightings.sort((a, b) => a.ts - b.ts);

    // pass event: per-vehicle monotonic progress crosses boardingIdx + laps
    // (a crossing of ANY occurrence of the boarding stop counts)
    const passes = [];
    for (const [vid, list] of byVehicle) {
      const sorted = sightings.filter((s) => s.vehicleId === vid);
      const boardingProgresses = new Set();
      let prevProgress = null;
      for (const s of sorted) {
        // all progress values that correspond to the boarding stop
        // (this lap's and previous laps')
        for (let lap = 0; lap <= 3; lap++) {
          const bp = boardingIdx + lap * stops.length;
          if (prevProgress != null && prevProgress < bp && s.progress >= bp) {
            passes.push({ ts: s.ts, vehicleId: vid });
          }
        }
        prevProgress = s.progress;
      }
    }
    const lastPass = passes.length ? Math.max(...passes.map((p) => p.ts)) : null;
    const lastPassMin = lastPass ? (nowSec - lastPass) / 60 : null;

    // recorder freshness within the sighting window
    const lastSnapTs = snaps.results?.[0]?.poll_ts ?? 0;
    const recorderFresh = nowSec - lastSnapTs < GAP_RULE.recorderGapMin * 60 && hasRecentData;

    const cls = classifyGap(lastPassMin, recorderFresh, GAP_RULE);
    routeStatus = cls.status;

    // observed vehicles right now (for display)
    const recent = sightings.filter((s) => nowSec - s.ts < 300);
    const observedVehicles = new Set(recent.map((s) => s.vehicleId)).size;

    routeDetail = {
      rule: "gap",
      loop_min: Math.round(loopSec / 60),
      headway_min: headway ? Math.round(headway / 60) : null,
      minutes_since_bus_passed_boarding: lastPassMin != null ? Math.round(lastPassMin) : null,
      observed_vehicles_now: observedVehicles,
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
          status: i === 0 ? routeStatus : "Not detected",
          delay_min: null,
          bus_near: null,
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
    reason = `${deadlineStr} is earlier than the current time. Enter a time later today, or tap Check without a deadline to see upcoming buses.`;
  } else if (longWay) {
    verdict = "This bus takes the long way round";
    reason = `About ${Math.round(rideSec / 60)} min by bus vs about ${Math.round(walkSec / 60)} min walking (approximate). Consider walking.`;
  } else if (live) {
    verdict = "Wait";
    reason = `Bus boards around ${live.board_at_hm} at ${fromStop.name} and reaches ${toStop.name} around ${live.arrive_to_hm}.`;
  } else if (!next) {
    verdict = "No more buses today";
    reason = "No upcoming service reaching this stop was found.";
  } else if (!hasRecentData) {
    verdict = "Live data unavailable — timetable only";
    reason = `The timetable lists a bus at ${next.board_at_hm}, arriving ${next.arrive_to_hm}.`;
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
    data: { recorder_live: hasRecentData, timetable_updated_ts: cfgRow.updated_ts },
  });
}
