// Bas Hantu — coordinate-to-stop snapping.
//
// Pure functions, no D1: callers pass the stop list. Given any lat/lon,
// find stops within expanding rings (400 m, then 800 m, then 1.2 km) and
// report approximate straight-line walk distance and time at 4.5 km/h,
// labelled approximate by the caller.

export const SNAP_RINGS_M = [400, 800, 1200];
export const WALK_SPEED_MPS = 4.5 * 1000 / 3600; // 4.5 km/h

/** Haversine distance in meters. */
export function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Walk time in seconds for a distance in meters, rounded to 10 s. */
export function walkSec(m) {
  return Math.max(30, Math.round((m / WALK_SPEED_MPS) / 10) * 10);
}

/**
 * Snap a coordinate to nearby stops.
 * stops: [{stop_id, name, lat, lon}]
 * Returns { ring, stops: [{stop_id, name, lat, lon, dist_m, walk_min}] }
 * — ring is the first radius containing at least one stop (stops from
 * that ring only), or 0 with an empty list if nothing within 1.2 km.
 */
export function snapToStops(lat, lon, stops, limit = 8) {
  let best = null;
  for (const ring of SNAP_RINGS_M) {
    const found = [];
    for (const s of stops) {
      const d = haversineM(lat, lon, s.lat, s.lon);
      if (d <= ring) {
        found.push({
          stop_id: s.stop_id,
          name: s.name,
          lat: s.lat,
          lon: s.lon,
          dist_m: Math.round(d),
          walk_min: Math.max(1, Math.round(walkSec(d) / 60)),
        });
      }
    }
    if (found.length) {
      found.sort((a, b) => a.dist_m - b.dist_m);
      best = { ring, stops: found.slice(0, limit) };
      break;
    }
  }
  return best ?? { ring: 0, stops: [] };
}

/** The N nearest distinct stops regardless of ring (for pair search). */
export function nearestStops(lat, lon, stops, n = 5) {
  return stops
    .map((s) => {
      const d = haversineM(lat, lon, s.lat, s.lon);
      const ws = walkSec(d);
      return {
        stop_id: s.stop_id,
        name: s.name,
        lat: s.lat,
        lon: s.lon,
        dist_m: Math.round(d),
        walk_sec: ws, // precise walk time (seconds) for boarding cutoffs
        walk_min: Math.max(1, Math.round(ws / 60)),
      };
    })
    .sort((a, b) => a.dist_m - b.dist_m)
    .slice(0, n);
}

/**
 * Compare walking straight-line vs the best bus door-to-door option.
 * walk: minutes for the direct pickup->destination straight line.
 * busMin: best ranked door-to-door bus total (walk+wait+ride+walk), or
 * null when no bus option exists.
 * Returns { walk_min, bus_min, walking_faster, walking_note }.
 * "Within ~5 min" counts as walking-faster so the UI never gives a
 * green Wait verdict for a bus that's no better than walking.
 */
export function compareWalkOption(lat1, lon1, lat2, lon2, busMin) {
  const dist = haversineM(lat1, lon1, lat2, lon2);
  const walkMin = Math.max(1, Math.round(walkSec(dist) / 60));
  const walkingFaster =
    busMin == null ? dist <= 1200 : walkMin <= busMin + 5;
  const note = walkingFaster
    ? `Walking may be faster: about ${walkMin} min (straight-line, approximate).`
    : null;
  return {
    walk_min: walkMin,
    walk_dist_m: Math.round(dist),
    bus_min: busMin,
    walking_faster: walkingFaster,
    walking_note: note,
  };
}
