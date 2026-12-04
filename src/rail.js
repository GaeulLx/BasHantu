// Bas Hantu — rail fallback from the official Prasarana Rapid Rail feed.
//
// Source: https://api.data.gov.my/gtfs-static/prasarana?category=rapid-rail-kl
// (official static GTFS for Rapid Rail; downloaded and embedded verbatim
// into src/rail-data.json). Lines: Ampang, Kelana Jaya, Sri Petaling,
// Kajang, Putrajaya, KL Monorail, Sunway BRT, Shah Alam (status "valid").
//
// Scope, deliberately narrow:
// - a rail suggestion appears ONLY when both endpoints snap to stations
//   on the SAME verified line (direct ride, no transfer invented);
// - station snapping uses real GTFS coordinates with a 400 m walk ring;
// - no fares, no travel times, no real-time, no transfer itineraries,
//   no interchange chains (a shared line must serve both stations
//   directly — branches are not claimed connected);
// - never a Grab replacement: this is "rail exists here" information,
//   shown when bus options are absent.

import railData from "./rail-data.json" with { type: "json" };
import { haversineM, walkSec } from "./nearby.js";

const SNAP_RING_M = 400; // walk to a rail station: straight-line ring
const WALK_MIN = (m) => Math.max(1, Math.round(walkSec(m) / 60));

// flat station index: {name, lat, lon, lines:[{id, name, short, stationId}]}
const STATIONS = [];
for (const [lineId, line] of Object.entries(railData)) {
  for (const st of line.stations) {
    STATIONS.push({
      name: st.name,
      lat: st.lat,
      lon: st.lon,
      stationId: st.id,
      lineId,
      lineName: line.name,
      lineShort: line.short,
      category: line.category,
    });
  }
}

/** Distance in meters between a point and a rail station. */
function distTo(lat, lon, st) {
  return haversineM(lat, lon, st.lat, st.lon);
}

/**
 * Rail stations within the snap ring of a point, nearest first.
 * Interchange stations appear once per matching line entry.
 */
export function railStopsNear(lat, lon) {
  return STATIONS
    .map((st) => ({ ...st, dist_m: Math.round(distTo(lat, lon, st)) }))
    .filter((s) => s.dist_m <= SNAP_RING_M)
    .sort((a, b) => a.dist_m - b.dist_m);
}

/**
 * Compact rail suggestion when both origin and destination snap to
 * stations on one shared verified line. Returns null otherwise —
 * never a fabricated transfer, fare, or time.
 *
 * Result shape:
 * { line: {id, name, short, category},
 *   boarding: {station_id, name, walk_min},
 *   alight:   {station_id, name, walk_min},
 *   note }   // service-level caveat, no ETA/fare claims
 */
export function railSuggestion({ flat, flon, tlat, tlon }) {
  if (![flat, flon, tlat, tlon].every(Number.isFinite)) return null;
  const nearOrigin = railStopsNear(flat, flon);
  const nearDest = railStopsNear(tlat, tlon);
  if (!nearOrigin.length || !nearDest.length) return null;

  // same physical station on both ends is not a rail journey
  const direct = nearOrigin.find((o) =>
    nearDest.some((d) => d.lineId === o.lineId && d.name === o.name));
  if (direct) return null;

  // first shared line serving a distinct boarding/alight pair
  for (const o of nearOrigin) {
    const d = nearDest.find((x) => x.lineId === o.lineId && x.name !== o.name);
    if (d) {
      return {
        line: { id: o.lineId, name: o.lineName, short: o.lineShort, category: o.category },
        boarding: { station_id: o.stationId, name: o.name, walk_min: WALK_MIN(o.dist_m) },
        alight: { station_id: d.stationId, name: d.name, walk_min: WALK_MIN(d.dist_m) },
        note: "Both stations are on this line — check current rail operating times with the operator; BasHantu shows no rail fares or times.",
      };
    }
  }
  return null;
}

/** All verified line names (for tests / UI honesty checks). */
export const RAIL_LINES = Object.entries(railData).map(([id, l]) => ({
  id, name: l.name, short: l.short, category: l.category,
}));
