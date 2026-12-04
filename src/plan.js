// Bas Hantu — network journey planner (direct routes only).
//
// Given origin and destination stop ids, find every route serving both,
// in the right direction, and list its next departures with live
// ghost-watch status. No transfers: we only have bus feeds, so
// multi-leg routing would be fiction. All data from D1.
//
// Coordinate mode (/api/plan-coords): any lat/lon snaps to nearby
// stops (400 m, then 800 m, then 1.2 km rings) and the search runs
// across the 5 nearest pickup and destination stops.

import { snapToStops, nearestStops, walkSec, compareWalkOption, haversineM } from "./nearby.js";
import { buildMidvalleyTransfer, shuttleGuidanceForOrigin, manualMidvalleySequence } from "./itinerary.js";
import { railSuggestion } from "./rail.js";

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;
const WEEKDAY_FULL = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function dateParts(unixSec) {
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

export function fmtHM(sec) {
  sec = ((sec % 86400) + 86400) % 86400;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function serviceRunsOn(serviceId, dateStr, weekday, calendar, calendarDates) {
  let runs = null;
  for (const c of calendar) {
    if (c.service_id !== serviceId) continue;
    if (dateStr < c.start_date || dateStr > c.end_date) { runs = false; break; }
    runs = c[weekday] === "1";
    break;
  }
  for (const cd of calendarDates) {
    if (cd.service_id === serviceId && cd.date === dateStr) runs = cd.exception_type === "1";
  }
  return runs === true;
}

/**
 * Next departures of a route crossing (boardIdx -> alightIdx) after now.
 * Fixed trips: the trip's own start time. Frequency trips: expand the
 * headway window into candidate departures (nearest few only).
 * minBoardAt (seconds of day): earliest BOARDABLE time at the stop —
 * callers pass now + access walk so a bus that leaves the stop before
 * the rider can reach it is never counted (walk time counted once).
 */
export function nextDepartures(trips, boardIdx, alightIdx, nowSecOfDay, date, weekday, cal, cdates, limit, minBoardAt) {
  const boardableFrom = minBoardAt ?? nowSecOfDay - 120;
  const out = [];
  for (const t of trips) {
    if (!serviceRunsOn(t.service, date, weekday, cal, cdates)) continue;
    const board = t.offs[boardIdx];
    const alight = t.offs[alightIdx];
    if (alight <= board) continue; // wrong direction for this pattern
    if (t.freq.length) {
      // headway service: candidate departures from the window
      for (const [fstart, fend, headway] of t.freq) {
        // departure = trip start + k*headway within [fstart, fend]
        for (let dep = t.start; dep <= fend; dep += headway) {
          if (dep < fstart) continue;
          const boardAt = dep + board;
          if (boardAt >= boardableFrom) {
            out.push({
              trip_id: t.trip_id,
              dep,
              board_at: boardAt,
              alight_at: dep + alight,
              headway,
              service: t.service,
            });
            break; // first valid departure of this trip's window
          }
        }
      }
    } else {
      const boardAt = t.start + board;
      if (boardAt >= boardableFrom) {
        out.push({
          trip_id: t.trip_id,
          dep: t.start,
          board_at: boardAt,
          alight_at: t.start + alight,
          service: t.service,
        });
      }
    }
  }
  out.sort((a, b) => a.board_at - b.board_at);
  return out.slice(0, limit);
}

/** Latest live sighting of any trip in `tripIds` from snapshots. */
async function findLiveTrips(db, category, tripIds, nowSec) {
  if (!tripIds.length) return new Map();
  const rows = await db
    .prepare(
      `SELECT poll_ts, vehicles FROM poll_snapshots
       WHERE category = ? ORDER BY poll_ts DESC LIMIT 3`
    )
    .bind(category)
    .all();
  const found = new Map();
  for (const r of rows.results ?? []) {
    let vehicles;
    try { vehicles = JSON.parse(r.vehicles); } catch { continue; }
    for (const v of vehicles) {
      if (tripIds.includes(v[1]) && !found.has(v[1])) {
        const age = nowSec - v[5];
        if (age >= 0 && age < 300) found.set(v[1], { vehicle: v, age, poll_ts: r.poll_ts });
      }
    }
  }
  return found;
}

/**
 * Search all direct routes from stop `from` to stop `to`.
 * Returns candidate route objects (unranked) or [] if none.
 * Shared by /api/plan and the coordinate-mode pair search.
 */
// exported for src/itinerary.js: the transfer builder reuses the exact
// same D1 search (one engine, no duplicate timetable math). ESM
// resolves the plan.js <-> itinerary.js cycle at runtime call time.
export async function searchDirectRoutes(env, from, to, cals, liveCats, nowSec, date, weekday, nowSecOfDay, minBoardAt) {
  const sRows = await env.DB.prepare(
    "SELECT stop_id, name, lat, lon, route_keys FROM stops_static WHERE stop_id IN (?, ?)"
  ).bind(from, to).all();
  const stopInfo = {};
  for (const r of sRows.results ?? []) stopInfo[r.stop_id] = r;
  if (!stopInfo[from] || !stopInfo[to]) return [];

  const fromRoutes = new Set(JSON.parse(stopInfo[from].route_keys || "[]"));
  const toRoutes = new Set(JSON.parse(stopInfo[to].route_keys || "[]"));
  const common = [...fromRoutes].filter((r) => toRoutes.has(r));

  const candidates = [];
  for (const routeKey of common) {
    const row = await env.DB.prepare(
      "SELECT route_key, category, live_route_id, name, data FROM routes_static WHERE route_key = ?"
    ).bind(routeKey).first();
    if (!row) continue;
    let data;
    try { data = JSON.parse(row.data); } catch { continue; }
    const pattern = data.pattern ?? [];
    // all (boardIdx, alightIdx) pairs where bus passes from before to
    const pairs = [];
    for (let i = 0; i < pattern.length; i++) {
      if (pattern[i] !== from) continue;
      for (let j = i + 1; j < pattern.length; j++) {
        if (pattern[j] === to) pairs.push([i, j]);
      }
    }
    if (!pairs.length) continue; // this direction doesn't serve the trip

    const cal = cals[row.category]?.calendar ?? [];
    const cdates = cals[row.category]?.calendar_dates ?? [];

    // gather departures across direction patterns (use the earliest-serving pair)
    let best = null;
    for (const [bi, ai] of pairs) {
      const deps = nextDepartures(data.trips, bi, ai, nowSecOfDay, date, weekday, cal, cdates, 4, minBoardAt);
      if (deps.length && (!best || deps[0].board_at < best[0].board_at)) best = deps;
    }
    if (!best) continue;

    // live status for these trips
    const tripIds = best.map((d) => d.trip_id);
    const live = await findLiveTrips(env.DB, row.category, tripIds, nowSec);
    const depsDetailed = best.map((d) => {
      const found = live.get(d.trip_id);
      let status = "Not detected";
      if (!liveCats[row.category]) status = "Insufficient data";
      else if (found && !d.headway) status = "Detected";
      return {
        ...d,
        board_at_hm: fmtHM(d.board_at),
        alight_at_hm: fmtHM(d.alight_at),
        status,
        seen_age_sec: found ? found.age : null,
        vehicle: found ? found.vehicle[0] : null,
        headway_min: d.headway ? Math.round(d.headway / 60) : null,
      };
    });

    candidates.push({
      route_key: row.route_key,
      route_id: row.live_route_id,
      name: row.name,
      category: row.category,
      stops_on_route: pattern.length,
      departures: depsDetailed,
      board_stop: { stop_id: from, name: stopInfo[from].name },
      alight_stop: { stop_id: to, name: stopInfo[to].name },
    });
  }
  return candidates;
}

/** Load shared context (calendars + recorder health) for searches. */
async function loadContext(env, nowSec) {
  const calRows = await env.DB.prepare("SELECT category, data FROM network_calendars").all();
  const cals = {};
  for (const r of calRows.results ?? []) {
    try { cals[r.category] = JSON.parse(r.data); } catch {}
  }
  const liveCats = {};
  for (const c of ["rapid-bus-kl", "rapid-bus-mrtfeeder"]) {
    const r = await env.DB.prepare(
      "SELECT MAX(poll_ts) AS t FROM polls WHERE category = ? AND ok = 1"
    ).bind(c).first();
    liveCats[c] = r && r.t && r.t <= nowSec && nowSec - r.t < 300;
  }
  return { cals, liveCats };
}

function parseDeadline(value, now) {
  if (!/^\d{1,2}:\d{2}$/.test(value ?? "")) return null;
  const [hours, minutes] = value.split(":").map(Number);
  if (hours > 23 || minutes > 59) return null;
  const deadline = hours * 3600 + minutes * 60;
  // early-morning times in the late evening mean tomorrow; any other
  // past time is genuinely past — return -1 so callers show a clear
  // message instead of wrapping +24h into a false verdict.
  if (deadline < now) {
    const earlyMorning = deadline < 5 * 3600;
    const lateEvening = now >= 20 * 3600;
    if (earlyMorning && lateEvening) return deadline + 86400;
    return -1;
  }
  return deadline;
}

export function recommendBus(routes, deadline, now, preferredRoute) {
  const options = routes.flatMap((route) => route.departures.map((departure) => ({
    route, departure, arrival: departure.alight_at + (route.walk_from_sec ?? 0),
  }))).filter(({ departure }) => departure.board_at >= now)
    .sort((a, b) => a.arrival - b.arrival);
  const onTime = options.filter(({ arrival }) => deadline == null || arrival <= deadline);
  const live = onTime.filter(({ departure }) =>
    departure.status === "Detected" || departure.status === "Delayed");
  const preferred = preferredRoute || options[0]?.route.route_id;
  const best = live.find(({ route }) => route.route_id === preferred) || live[0];
  if (best) {
    const { route, departure, arrival } = best;
    const walk = route.walk_to_min ? `Walk about ${route.walk_to_min} min to ` : "Board at ";
    return {
      verdict: route.route_id === preferred ? "Wait" : "Switch",
      reason: `${walk}${route.board_stop.name}. Route ${route.route_id} boards around ${departure.board_at_hm}; estimated arrival ${fmtHM(arrival)}${deadline == null ? "" : ` (due by ${fmtHM(deadline)})`}.`,
      recommended_route_key: route.route_key,
    };
  }
  const scheduled = onTime[0];
  if (scheduled) {
    // scheduled-but-unconfirmed departures are still real transit:
    // never labeled Grab, whether GPS is stale or merely absent
    const unavailable = onTime.every(({ departure }) => departure.status === "Insufficient data");
    return {
      verdict: unavailable ? "Live data unavailable — timetable only" : deadline == null ? "Scheduled option" : "Not detected — timetable only",
      reason: `Timetable: Route ${scheduled.route.route_id} arrives around ${fmtHM(scheduled.arrival)}. Live GPS does not confirm this departure.`,
    };
  }
  if (options.length) {
    // transit exists but misses the deadline (or later legs remain
    // boardable): honest miss, not Grab
    return {
      verdict: "Missed deadline",
      reason: `No bus is scheduled to arrive by ${fmtHM(deadline)}. The next option boards ${options[0].departure.board_at_hm} — see options below, or take Grab if they don't work.`,
    };
  }
  // genuinely nothing: the only honest Grab fallback
  return {
    verdict: "Consider Grab",
    reason: "No upcoming direct bus was found.",
  };
}

function showRecommended(routes, key) {
  const shown = routes.slice(0, 4);
  const selected = routes.find((route) => route.route_key === key);
  if (selected && !shown.includes(selected)) shown[shown.length - 1] = selected;
  return shown;
}

/**
 * GET /api/plan?from=STOP&to=STOP&deadline=HH:MM&limit=3
 * Returns candidate direct routes with next departures + live status,
 * and a Wait / Switch hint per route + overall verdict.
 */
export async function handlePlan(request, env) {
  const url = new URL(request.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const deadlineStr = url.searchParams.get("deadline");
  if (!from || !to) {
    return Response.json({ error: "from and to stop ids required" }, { status: 400 });
  }
  if (from === to) {
    return Response.json({ error: "origin and destination are the same stop" }, { status: 400 });
  }

  // stop lookup
  const sRows = await env.DB.prepare(
    "SELECT stop_id, name, lat, lon, route_keys FROM stops_static WHERE stop_id IN (?, ?)"
  ).bind(from, to).all();
  const stopInfo = {};
  for (const r of sRows.results ?? []) stopInfo[r.stop_id] = r;
  if (!stopInfo[from] || !stopInfo[to]) {
    return Response.json({ error: "unknown stop id" }, { status: 404 });
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const { date, weekday } = dateParts(nowSec);
  const nowSecOfDay = secOfDayMYT(nowSec);
  const { cals, liveCats } = await loadContext(env, nowSec);

  const candidates = await searchDirectRoutes(env, from, to, cals, liveCats, nowSec, date, weekday, nowSecOfDay);

  candidates.sort((a, b) => a.departures[0].board_at - b.departures[0].board_at);
  const deadlineSec = parseDeadline(deadlineStr, nowSecOfDay);
  const recommendation = deadlineSec === -1
    ? { verdict: "That time has already passed",
        reason: `${deadlineStr} is earlier than the current time. Enter a time later today, or plan without a deadline.` }
    : !candidates.length
    ? { verdict: "No direct bus found", reason: "No upcoming direct bus serves both stops in this direction." }
    : deadlineSec != null || url.searchParams.has("preferred_route")
      ? recommendBus(candidates, deadlineSec, nowSecOfDay, url.searchParams.get("preferred_route"))
      : { verdict: null, reason: null };

  return Response.json({
    now_ts: nowSec,
    from: { stop_id: from, name: stopInfo[from].name },
    to: { stop_id: to, name: stopInfo[to].name },
    deadline: deadlineStr ?? null,
    ...recommendation,
    routes: showRecommended(candidates, recommendation.recommended_route_key),
    total_candidates: candidates.length,
    note: "Direct routes only (no transfers). Times are estimates; live status from the recorder.",
  });
}

/** GET /api/stops-db — the full stop index as one cacheable JSON.
 * The page fetches this once and runs autocomplete client-side:
 * a leading-wildcard LIKE can never use an index in SQLite, so every
 * server-side keystroke was a 6,228-row full scan (D1 read budget).
 * Response is immutable between feed refreshes, so long cache. */
export async function handleStopsDb(request, env) {
  const rows = await env.DB.prepare(
    "SELECT stop_id, name, lat, lon FROM stops_static"
  ).all();
  const body = JSON.stringify(
    (rows.results ?? []).map((r) => [r.stop_id, r.name, r.lat, r.lon])
  );
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}

/** GET /api/stops?q=... — server-side search kept for API consumers
 * (and tests); the page uses /api/stops-db client-side. */
export async function handleStops(request, env) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  if (q.length < 2) return Response.json({ stops: [] });
  const rows = await env.DB.prepare(
    `SELECT stop_id, name, lat, lon FROM stops_static
     WHERE lower(name) LIKE ? ORDER BY length(name) LIMIT 12`
  ).bind(`%${q}%`).all();
  return Response.json({
    stops: (rows.results ?? []).map((r) => ({
      stop_id: r.stop_id,
      name: r.name,
      lat: r.lat,
      lon: r.lon,
    })),
  });
}

/**
 * GET /api/nearby-stops?lat=&lon= — snap a coordinate to stops.
 * Rings 400 m -> 800 m -> 1.2 km; walk time at 4.5 km/h (approximate).
 */
export async function handleNearbyStops(request, env) {
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) ||
      Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return Response.json({ error: "valid lat and lon required" }, { status: 400 });
  }
  // stops near the point: bbox prefilter on the indexed table, then snap
  // 1.2 km is ~0.011 degrees latitude; use a slightly wider box
  const dLat = 0.012;
  const dLon = 0.012 / Math.cos(lat * Math.PI / 180 || 1e-9);
  const rows = await env.DB.prepare(
    `SELECT stop_id, name, lat, lon FROM stops_static
     WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?`
  ).bind(lat - dLat, lat + dLat, lon - dLon, lon + dLon).all();
  const result = snapToStops(lat, lon, rows.results ?? []);
  return Response.json({
    lat, lon,
    ring: result.ring,
    stops: result.stops,
    note: result.ring
      ? `Stops within ${result.ring} m. Walking distance/time are straight-line approximations (4.5 km/h).`
      : "No stop within 1.2 km.",
  });
}

/**
 * GET /api/plan-coords?flat=&flon=&tlat=&tlon=&deadline=HH:MM
 * Coordinate-mode planning: snap both points, take the 5 nearest stops
 * each end, search direct routes across all pairs, and rank candidates
 * by total door-to-door time: walk + wait + ride + walk.
 */
export async function handlePlanCoords(request, env) {
  const url = new URL(request.url);
  const flat = Number(url.searchParams.get("flat"));
  const flon = Number(url.searchParams.get("flon"));
  const tlat = Number(url.searchParams.get("tlat"));
  const tlon = Number(url.searchParams.get("tlon"));
  const deadlineStr = url.searchParams.get("deadline");
  for (const [v, name] of [[flat, "flat"], [flon, "flon"], [tlat, "tlat"], [tlon, "tlon"]]) {
    if (!Number.isFinite(v) || Math.abs(v) > (name.endsWith("lat") ? 90 : 180)) {
      return Response.json({ error: `valid ${name} required` }, { status: 400 });
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const { date, weekday } = dateParts(nowSec);
  const nowSecOfDay = secOfDayMYT(nowSec);
  const { cals, liveCats } = await loadContext(env, nowSec);

  // snap both points: nearest 5 each (with walk distance/time)
  async function stopsNear(lat, lon) {
    const dLat = 0.015;
    const dLon = 0.015 / Math.cos(lat * Math.PI / 180 || 1e-9);
    const rows = await env.DB.prepare(
      `SELECT stop_id, name, lat, lon FROM stops_static
       WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?`
    ).bind(lat - dLat, lat + dLat, lon - dLon, lon + dLon).all();
    return nearestStops(lat, lon, rows.results ?? [], 5);
  }

  const pickupStops = await stopsNear(flat, flon);
  const destStops = await stopsNear(tlat, tlon);

  // rail lookup runs BEFORE the no-nearby-bus-stop early return: both
  // endpoints on a verified Rapid Rail line is a transit answer even
  // when no bus stop snaps nearby
  let rail = null;
  try {
    rail = railSuggestion({ flat, flon, tlat, tlon });
  } catch {
    rail = null;
  }
  if (!pickupStops.length || !destStops.length) {
    if (rail) {
      return Response.json({
        now_ts: nowSec,
        pickup: { stops: pickupStops, note: pickupStops.length ? null : "No bus stop within 1.2 km of pickup." },
        destination: { stops: destStops, note: destStops.length ? null : "No bus stop within 1.2 km of destination." },
        routes: [],
        verdict: "Rail available",
        reason: `No bus stop nearby, but ${rail.line.name} connects ${rail.boarding.name} and ${rail.alight.name} — about ${rail.boarding.walk_min} min walk to the boarding station. Check rail times with the operator.`,
        rail,
        note: "Rail suggestion from the official Rapid Rail feed. No rail fares or times shown.",
      });
    }
    // no snap is not a verdict by itself: a short trip is still walkable,
    // and distant points get the honest Grab fallback (no ETA/price)
    const walkOpt0 = compareWalkOption(flat, flon, tlat, tlon, null);
    const shortWalkable = walkOpt0.walking_faster;
    const noPickup = !pickupStops.length;
    return Response.json({
      now_ts: nowSec,
      pickup: { stops: pickupStops, note: noPickup ? "No stop within 1.2 km of pickup." : null },
      destination: { stops: destStops, note: destStops.length ? null : "No stop within 1.2 km of destination." },
      routes: [],
      verdict: shortWalkable ? "Consider walking" : "Consider Grab",
      reason: shortWalkable
        ? walkOpt0.walking_note
        : (noPickup
            ? "No bus stop within 1.2 km of your starting point."
            : "No bus stop within 1.2 km of your destination.")
          + " Consider Grab.",
      walk: walkOpt0,
      note: "Direct routes only (no transfers). Walk distances/times are straight-line approximations.",
    });
  }

  // search all pickup x destination stop pairs (5x5 = 25 max).
  // Each pickup stop is reachable at now + its access walk, so the
  // search for that stop only accepts boardings from then on — this is
  // what stops the walk leg being double-counted (a bus that departs
  // the stop before the rider arrives there is not a candidate).
  const pickupById = Object.fromEntries(pickupStops.map((s) => [s.stop_id, s]));
  const destById = Object.fromEntries(destStops.map((s) => [s.stop_id, s]));
  let all = [];
  for (const p of pickupStops) {
    for (const d of destStops) {
      if (p.stop_id === d.stop_id) continue;
      const minBoardAt = nowSecOfDay + p.walk_sec;
      const cands = await searchDirectRoutes(
        env, p.stop_id, d.stop_id, cals, liveCats, nowSec, date, weekday, nowSecOfDay, minBoardAt
      );
      all = all.concat(cands);
    }
  }

  // dedupe by (route, board stop, alight stop) and rank by total time:
  // wait (measured from arrival at the pickup stop, i.e. after the
  // access walk) + ride + egress walk. Each walk leg counted once.
  const seen = new Set();
  const ranked = [];
  for (const c of all) {
    const key = `${c.route_key}|${c.board_stop.stop_id}|${c.alight_stop.stop_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const dep = c.departures[0];
    const walkTo = pickupById[c.board_stop.stop_id]?.walk_min ?? 99;
    const walkFrom = destById[c.alight_stop.stop_id]?.walk_min ?? 99;
    const walkFromSec = destById[c.alight_stop.stop_id].walk_sec;
    const arrivalSec = dep.alight_at + walkFromSec;
    const totalMin = Math.round((arrivalSec - nowSecOfDay) / 60);
    ranked.push({
      ...c,
      walk_to_min: walkTo,
      walk_from_min: walkFrom,
      total_min: totalMin,
      arrival_sec: arrivalSec,
      walk_from_sec: walkFromSec,
    });
  }
  ranked.sort((a, b) => a.arrival_sec - b.arrival_sec);

  // bounded one-transfer itinerary (verified corridor only, see
  // itinerary.js): reuses the same D1 searchDirectRoutes for both
  // legs and runs alongside the direct-route search — a direct option
  // and the transfer alternative can both be shown.
  let itineraries = [];
  try {
    itineraries = await buildMidvalleyTransfer(env, {
      flat, flon, tlat, tlon, pickupStops, destStops, cals, liveCats,
      nowSec, date, weekday, nowSecOfDay,
    });
  } catch {
    // itinerary must never break the direct-route answer
    itineraries = [];
  }
  // manual shuttle guidance from ORIGIN proximity (KK5/KK8/KK10 area)
  // — independent of whether a timed itinerary exists
  let shuttleGuidance = [];
  let manualSequence = null;
  try {
    const g = shuttleGuidanceForOrigin(flat, flon);
    if (g) {
      shuttleGuidance = [g];
      // Mid Valley destination + campus manual option: an optional
      // untimed check-sequence (shuttle → T789 stop → T788)
      const nearMidValley = haversineM(tlat, tlon, 3.119758, 101.677393) <= 1500;
      if (nearMidValley) manualSequence = manualMidvalleySequence(g);
    }
  } catch {
    shuttleGuidance = [];
  }

  const walkOpt = compareWalkOption(flat, flon, tlat, tlon, ranked[0]?.total_min ?? null);
  const deadlineSec = parseDeadline(deadlineStr, nowSecOfDay);
  if (deadlineSec === -1) {
    return Response.json({
      now_ts: nowSec,
      pickup: { stops: pickupStops },
      destination: { stops: destStops },
      deadline: deadlineStr ?? null,
      verdict: "That time has already passed",
      reason: `${deadlineStr} is earlier than the current time. Enter a time later today, or plan without a deadline.`,
      routes: [],
      total_candidates: 0,
      walk: walkOpt,
      note: "Direct routes only (no transfers). Walk times are straight-line approximations.",
    });
  }
  const walkOnTime = deadlineSec == null || nowSecOfDay + walkOpt.walk_min * 60 <= deadlineSec;
  // rail was computed above, before the no-nearby-bus-stop early return
  // any timetable-backed transit option (direct or transfer) suppresses
  // a Grab headline: Grab is the fallback only when nothing timed exists
  const hasTimedTransit = ranked.some((r) =>
    r.departures.some((d) =>
      d.status !== "Insufficient data" && d.alight_at != null)) ||
    itineraries.length > 0;
  let recommendation;
  if (walkOpt.walking_faster && walkOnTime) {
    recommendation = { verdict: "Consider walking", reason: walkOpt.walking_note };
  } else if (!ranked.length && !itineraries.length) {
    const nearest = pickupStops[0];
    // applicable complete guidance = a manual sequence actually shaped
    // for this destination (manual_sequence), not a mere shuttle hint
    const hasApplicableGuidance = Boolean(manualSequence);
    if (hasApplicableGuidance) {
      // real alternative journey card exists: headline stays PT, no Grab
      recommendation = {
        verdict: "Check campus shuttle options",
        reason: "No timed bus for this journey — the shuttle option below may work.",
        recommended_itinerary: manualSequence.label,
      };
    } else if (rail) {
      recommendation = {
        verdict: "Rail available",
        reason: `No direct bus found, but ${rail.line.name} connects ${rail.boarding.name} and ${rail.alight.name} — about ${rail.boarding.walk_min} min walk to the boarding station. Check rail times with the operator.`,
        rail,
      };
    } else if (shuttleGuidance.length) {
      // shuttle hint applies to the origin area but there is no way to
      // reach this destination by it: keep the hint, Grab stays honest
      recommendation = {
        verdict: "Consider Grab",
        reason: "No bus reaches this destination — consider Grab.",
        shuttle_hint: shuttleGuidance[0],
      };
    } else {
      recommendation = {
        verdict: "Consider Grab",
        reason: "No transit route found — consider Grab.",
      };
    }
  } else if (!ranked.length && itineraries.length) {
    // no direct bus, but a verified transfer itinerary exists: lead
    // with public transport, not Grab
    const it = itineraries[0];
    recommendation = {
      verdict: "Guidance",
      reason: `No direct bus found, but a scheduled 2-bus option exists: ${it.summary} — board ${fmtHM(it.legs[0].board_at)}, arrive ~${it.arrive_at_hm}.`,
      recommended_itinerary: it.label,
    };
  } else {
    recommendation = recommendBus(ranked, deadlineSec, nowSecOfDay, url.searchParams.get("preferred_route"));
    // Grab headline suppressed whenever a timed transit alternative
    // exists; missed-deadline and no-GPS cases get their own clear
    // messaging (recommendBus already distinguishes them — keep its
    // verdict unless it leads with Grab while options are timed)
    if (recommendation.verdict === "Consider Grab" && hasTimedTransit) {
      if (recommendation.reason.includes("scheduled to arrive by") ||
          recommendation.reason.includes("No boardable")) {
        recommendation = {
          verdict: "Missed deadline",
          reason: recommendation.reason.replace(
            "No boardable direct bus is scheduled",
            "No direct bus is scheduled") +
            " The options below are scheduled times — check live badges, or take Grab if they don't work.",
        };
      } else if (recommendation.reason.includes("Live GPS does not confirm")) {
        recommendation.verdict = "Live data unavailable — timetable only";
      }
      // otherwise keep the distinct messaging recommendBus produced
    }
  }

  return Response.json({
    now_ts: nowSec,
    pickup: { stops: pickupStops },
    destination: { stops: destStops },
    deadline: deadlineStr ?? null,
    ...recommendation,
    walk: walkOpt,
    routes: showRecommended(ranked, recommendation.recommended_route_key),
    itineraries,
    rail,
    shuttle_guidance: shuttleGuidance,
    manual_sequence: manualSequence,
    total_candidates: ranked.length,
    note: "Direct routes and one verified transfer itinerary. Walk distances/times are straight-line approximations (4.5 km/h). Times are estimates; GPS badges are live, everything else is scheduled.",
  });
}
