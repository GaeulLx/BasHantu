// Bas Hantu — network journey planner (direct routes only).
//
// Given origin and destination stop ids, find every route serving both,
// in the right direction, and list its next departures with live
// ghost-watch status. No transfers: we only have bus feeds, so
// multi-leg routing would be fiction. All data from D1.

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

function serviceRunsOn(serviceId, dateStr, weekday, calendar, calendarDates) {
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
 */
function nextDepartures(trips, boardIdx, alightIdx, nowSecOfDay, date, weekday, cal, cdates, limit) {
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
          if (boardAt >= nowSecOfDay - 120) {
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
      if (boardAt >= nowSecOfDay - 120) {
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
        if (age <= 600) found.set(v[1], { vehicle: v, age, poll_ts: r.poll_ts });
      }
    }
  }
  return found;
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

  // calendar cache
  const calRows = await env.DB.prepare("SELECT category, data FROM network_calendars").all();
  const cals = {};
  for (const r of calRows.results ?? []) {
    try { cals[r.category] = JSON.parse(r.data); } catch {}
  }

  // routes serving both stops
  const fromRoutes = new Set(JSON.parse(stopInfo[from].route_keys || "[]"));
  const toRoutes = new Set(JSON.parse(stopInfo[to].route_keys || "[]"));
  const common = [...fromRoutes].filter((r) => toRoutes.has(r));

  // recorder health per category
  const liveCats = {};
  for (const c of ["rapid-bus-kl", "rapid-bus-mrtfeeder"]) {
    const r = await env.DB.prepare(
      "SELECT MAX(poll_ts) AS t FROM polls WHERE category = ? AND ok = 1"
    ).bind(c).first();
    liveCats[c] = r && r.t && nowSec - r.t < 300;
  }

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
      const deps = nextDepartures(data.trips, bi, ai, nowSecOfDay, date, weekday, cal, cdates, 4);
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
      else if (found) status = "Detected";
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
    });
  }

  candidates.sort((a, b) => a.departures[0].board_at - b.departures[0].board_at);
  const shown = candidates.slice(0, 4);

  // deadline + verdict
  let deadlineSec = null;
  if (deadlineStr && /^\d{1,2}:\d{2}$/.test(deadlineStr)) {
    const [h, m] = deadlineStr.split(":").map(Number);
    if (h < 24 && m < 60) deadlineSec = h * 3600 + m * 60;
  }

  let verdict = null;
  let reason = null;
  if (deadlineSec != null && shown.length) {
    const reachable = shown.filter((c) =>
      c.departures.some((d) => d.status !== "Not detected" && d.alight_at <= deadlineSec + 240)
    );
    const anyReachable = shown.filter((c) => c.departures.some((d) => d.alight_at <= deadlineSec + 240));
    if (reachable.length) {
      const c = reachable[0];
      verdict = "Wait";
      reason = `Route ${c.route_id} gets you there by ${c.departures.find((d) => d.alight_at <= deadlineSec + 240).alight_at_hm}, before your ${fmtHM(deadlineSec)} deadline.`;
    } else if (anyReachable.length) {
      const c = anyReachable[0];
      verdict = "Consider Grab";
      reason = `The timetable says Route ${c.route_id} arrives by ${c.departures[0].alight_at_hm}, but no live GPS backs it up — it could be a ghost bus.`;
    } else {
      verdict = "Consider Grab";
      reason = `No direct route reaches ${stopInfo[to].name} by ${fmtHM(deadlineSec)} today.`;
    }
  } else if (!shown.length) {
    verdict = "No direct bus found";
    reason = "No single route serves both stops in this direction. Transfers are out of scope for Bas Hantu.";
  }

  return Response.json({
    now_ts: nowSec,
    from: { stop_id: from, name: stopInfo[from].name },
    to: { stop_id: to, name: stopInfo[to].name },
    deadline: deadlineStr ?? null,
    verdict,
    reason,
    routes: shown,
    total_candidates: candidates.length,
    note: "Direct routes only (no transfers). Times are estimates; live status from the recorder.",
  });
}

/** GET /api/stops?q=... — autocomplete over stops_static. */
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
