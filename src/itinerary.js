// Bas Hantu — bounded one-transfer itinerary (verified corridor only).
//
// NOT a general router and NOT a duplicate timetable engine: both legs
// go through the existing D1 searchDirectRoutes (exact GTFS stop
// offsets + service calendars), filtered to the two verified routes.
//
// Real D1 route identity (verified against /api/plan): route_key is
// "rapid-bus-kl|T7890" / "rapid-bus-kl|T7880" and route_id (the GTFS
// routes.txt short name) is T7890 / T7880. Matching is on route_id
// with the full prefixed key accepted too.
//
// Verified corridor (public GTFS zips, see tests/itinerary.test.js):
//   leg 1 — T7890 (rapid-bus-kl loop) from a campus boarding stop:
//           1002427 Perpustakaan UM (seq 6), 1000578 Dewan Tunku
//           Canselor (seq 7), 1006747 PASUM (seq 8) -> alight
//           1001833 LRT Universiti (Timur) at seq 22 (loop end);
//   leg 2 — T7880 boards the SAME stop 1001833 (seq 1) -> 1002029
//           Midvalley North Court (seq 2), earliest board = leg-1
//           alight + 120 s transfer buffer (both verified in GTFS).
// The 5-nearest snap can omit the corridor's own stops, so the builder
// unions the snapped stops with the verified corridor stops whose
// straight-line walk from the origin/destination point is within the
// planner's 1.2 km ring (measured with the real GTFS coordinates below
// — no guessing).
//
// T7890 ends where T7880 starts (same stop id 1001833 — verified), so
// the transfer walk is 0. Mid Valley mall also lists T788/T790
// (midvalley.com.my); T790 boards at KL Gateway per GTFS and stays
// unwired until its direction and walk are re-verified.
//
// UM shuttle: guidance-only, derived from ORIGIN proximity to the
// KK5/KK8/KK10 area (not from itinerary boarding stops, which are the
// T7890 stops and never match the college stops). The public GTFS zips
// contain KK5 12000799 and KK10 12000801; there is NO stop named
// Kolej Kediaman Kedelapan (KK8) in either feed — the KK8 claim comes
// from the university page, not the feed, and is labeled as such.

import { searchDirectRoutes } from "./plan.js";
import { haversineM, walkSec } from "./nearby.js";

// verified corridor constants (GTFS-derived)
export const TRANSFER_HUB_ID = "1001833"; // LRT Universiti (Timur)
export const CORRIDOR_MAX_WALK_M = 1200;  // planner's widest ring
export const TRANSFER_BUFFER_SEC = 120;

// leg-1 boarding candidates on T7890 (verified stop ids + coordinates
// from rapid-bus-kl/stops.txt)
export const CAMPUS_BOARDING_STOPS = {
  "1002427": { name: "KL1109 Perpustakaan UM", lat: 3.1211198097451, lon: 101.6535801967 },
  "1000578": { name: "KL1107 Dewan Tunku Canselor UM", lat: 3.121867, lon: 101.657186 },
  "1006747": { name: "KL1108 Pusat Asasi Sains UM (PASUM)", lat: 3.121738, lon: 101.658348 },
};

// leg-2 alight stop (verified)
export const LEG2_DEST = {
  stop_id: "1002029",
  name: "KL2147 Midvalley North Court",
  lat: 3.119758, lon: 101.677393,
};

// route matching: real D1 identity is route_id T7890/T7880 with
// prefixed route keys rapid-bus-kl|T7890 etc.
export const LEG1_ROUTE_ID = "T7890";
export const LEG2_ROUTE_ID = "T7880";

function matchesRoute(candidate, routeId) {
  return candidate.route_id === routeId ||
    candidate.route_key === `rapid-bus-kl|${routeId}` ||
    candidate.route_key === routeId;
}

// UM college-area stops (GTFS-derived coordinates; KK8 absent from feed)
export const UM_COLLEGE_STOPS = {
  "12000799": { name: "KOLEJ KEDIAMAN KELIMA (KK5)", lat: 3.12670000, lon: 101.65974500, shuttle: "B" },
  "12000801": { name: "KOLEJ KEDIAMAN KESEPULUH (KK10)", lat: 3.12986700, lon: 101.65051600, shuttle: "A" },
};

// KK8: no GTFS stop exists. Approximated ONLY as a campus landmark at
// its mapped campus location (~3.12999, 101.64944; Kinabalu Residential
// College, per UM student-affairs residential-college listing) — used
// for guidance proximity, never presented as a bus stop.
export const KK8_LANDMARK = {
  name: "Kinabalu Residential College (KK8)",
  lat: 3.12999, lon: 101.64944,
  shuttle: "A",
  source: "https://fsktm.um.edu.my/student-affairs-residential-college",
};

const WALK_MIN = (m) => Math.max(1, Math.round(walkSec(m) / 60));

function pickCorridorBoarding(flat, flon) {
  // actual straight-line distances from the origin to each verified
  // T7890 boarding stop; keep those within the planner's 1.2 km ring,
  // nearest first
  return Object.entries(CAMPUS_BOARDING_STOPS)
    .map(([stop_id, s]) => ({ stop_id, ...s, walk_m: Math.round(haversineM(flat, flon, s.lat, s.lon)) }))
    .filter((s) => s.walk_m <= CORRIDOR_MAX_WALK_M)
    .sort((a, b) => a.walk_m - b.walk_m);
}

/**
 * Build the one-transfer itinerary to Mid Valley via LRT Universiti,
 * or [] when no leg pair is boardable. Uses the planner's own D1
 * search for BOTH legs (one engine): leg 2's minBoardAt is leg-1's
 * alight + the transfer buffer, so arrival = leg-2 alight + egress
 * walk and total = arrival − now (access walk already inside leg 1's
 * cutoff).
 */
export async function buildMidvalleyTransfer(env, ctx) {
  const { flat, flon, pickupStops, destStops, cals, liveCats,
          nowSec, date, weekday, nowSecOfDay } = ctx;

  // destination: accept the verified alight stop from the snap OR by
  // actual distance (mall-center snaps can omit North Court)
  let destHit = destStops.find((s) => s.stop_id === LEG2_DEST.stop_id);
  if (!destHit) {
    // mall-center snaps can omit North Court: accept it when the
    // destination point is actually within walk of it (real coordinates)
    const destWalkM = Math.round(
      haversineM(ctx.tlat ?? flat, ctx.tlon ?? flon, LEG2_DEST.lat, LEG2_DEST.lon));
    if (destWalkM <= CORRIDOR_MAX_WALK_M) {
      destHit = { stop_id: LEG2_DEST.stop_id, name: LEG2_DEST.name, dist_m: destWalkM, walk_min: WALK_MIN(destWalkM) };
    } else {
      return [];
    }
  }

  // leg-1 boarding stops: verified T7890 stops within walk of origin,
  // nearest first — the 5-nearest snap may omit them (KK5 case)
  const boards = pickCorridorBoarding(flat, flon);
  // merge snapped campus stops (walk_sec from the planner's ring math)
  // with the corridor list without losing either
  const snappedCampus = pickupStops.filter((s) => CAMPUS_BOARDING_STOPS[s.stop_id]);
  const mergedBoards = [];
  const seenIds = new Set();
  for (const s of [...boards, ...snappedCampus]) {
    if (seenIds.has(s.stop_id)) continue;
    seenIds.add(s.stop_id);
    mergedBoards.push({
      stop_id: s.stop_id,
      name: s.name,
      walk_sec: s.walk_sec ?? walkSec(s.walk_m ?? CORRIDOR_MAX_WALK_M),
      walk_min: s.walk_min ?? WALK_MIN(s.walk_m ?? CORRIDOR_MAX_WALK_M),
    });
  }
  mergedBoards.sort((a, b) => a.walk_sec - b.walk_sec);

  // cap D1 calls: at most 2 leg-1 searches + 1 leg-2 search
  let leg1 = null;
  for (const board of mergedBoards.slice(0, 2)) {
    const cands = await searchDirectRoutes(
      env, board.stop_id, TRANSFER_HUB_ID,
      cals, liveCats, nowSec, date, weekday, nowSecOfDay,
      nowSecOfDay + board.walk_sec
    );
    const t7890 = cands.find((c) => matchesRoute(c, LEG1_ROUTE_ID));
    if (t7890?.departures?.length) {
      leg1 = { stop: board, dep: t7890.departures[0], raw: t7890 };
      break;
    }
  }
  if (!leg1) return [];

  // leg 2: board the hub at earliest = leg-1 alight + transfer buffer
  const leg2Cands = await searchDirectRoutes(
    env, TRANSFER_HUB_ID, LEG2_DEST.stop_id,
    cals, liveCats, nowSec, date, weekday, nowSecOfDay,
    leg1.dep.alight_at + TRANSFER_BUFFER_SEC
  );
  const leg2 = leg2Cands.find((c) => matchesRoute(c, LEG2_ROUTE_ID));
  if (!leg2?.departures?.length) return [];
  const dep2 = leg2.departures[0];

  const egressWalkSec = destHit.walk_sec ?? walkSec(destHit.dist_m ?? 0);
  const arrivalSec = dep2.alight_at + egressWalkSec;
  const waitAtHub = dep2.board_at - leg1.dep.alight_at;

  return [{
    label: "2-bus via LRT Universiti",
    summary: `${leg1.stop.name} → Mid Valley`,
    boarding_stop_id: leg1.stop.stop_id,
    access_walk_min: Math.max(1, Math.round(leg1.stop.walk_sec / 60)),
    legs: [
      {
        route_id: "T7890",
        board_stop: leg1.stop.name,
        board_stop_id: leg1.stop.stop_id,
        alight_stop: leg1.raw.alight_stop.name,
        alight_stop_id: leg1.raw.alight_stop.stop_id,
        board_at: leg1.dep.board_at,
        board_at_hm: leg1.dep.board_at_hm,
        alight_at: leg1.dep.alight_at,
        alight_at_hm: leg1.dep.alight_at_hm,
        status: leg1.dep.status,
        seen_age_sec: leg1.dep.seen_age_sec ?? null,
      },
      {
        route_id: "T7880",
        board_stop: leg2.board_stop.name,
        board_stop_id: leg2.board_stop.stop_id,
        alight_stop: leg2.alight_stop.name,
        alight_stop_id: leg2.alight_stop.stop_id,
        board_at: dep2.board_at,
        board_at_hm: dep2.board_at_hm,
        alight_at: dep2.alight_at,
        alight_at_hm: dep2.alight_at_hm,
        status: dep2.status,
        seen_age_sec: dep2.seen_age_sec ?? null,
        transfer_walk_min: 0,
        wait_at_hub_min: Math.round(waitAtHub / 60),
      },
    ],
    transfer: {
      stop: leg1.raw.alight_stop.name,
      walk_min: 0,
      note: "T7890 ends where T7880 starts — same stop (verified stop id 1001833).",
    },
    egress_walk_min: Math.max(1, Math.round(egressWalkSec / 60)),
    // both legs are exact GTFS stop-pair times => end-to-end estimate
    // is allowed (the UI labels it approximate)
    fully_timed: true,
    arrive_at: arrivalSec,
    arrive_at_hm: fmtHm(arrivalSec),
    total_min: Math.round((arrivalSec - nowSecOfDay) / 60),
    can_catch_second_leg: waitAtHub >= TRANSFER_BUFFER_SEC,
    wait_at_hub_min: Math.round(waitAtHub / 60),
    note: "Scheduled GTFS times; GPS badge shows live confirmation only when the recorder sees the bus.",
  }];
}

function fmtHm(sec) {
  sec = ((sec % 86400) + 86400) % 86400;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Manual UM shuttle guidance, derived from ORIGIN proximity to the
 * KK5/KK8/KK10 college area — independent of any timed itinerary.
 * Sourced from university pages, not GTFS; KK8 has no GTFS stop.
 */
// Verified sources (checked this release):
// - jhb.um.edu.my/transport (UM Estates/JHB, the central transport page)
//   links a "Shuttle bus schedule" PDF explicitly dated 2024
//   (img/Pengangkutan/Oct.24/JADUAL%20SHUTTLE%202024.pdf) — UM-Central
//   departures, not stop-specific, not current.
// - engine.um.edu.my/getting-here names the routes (Shuttle B via KK5;
//   Shuttle A via KK8/10) but is a faculty page, not a schedule source.
// => No verified current stop-specific timetable exists. Plan therefore
// shows a plain service note with only the central official page; no
// times, cost, ETA, or faculty/PDF links.
export const UM_SHUTTLE_GUIDANCE = {
  label: "UM campus shuttle (guidance only)",
  central_page: { text: "UM transport info (JHB)", url: "https://jhb.um.edu.my/transport" },
  service_note: "UM runs campus shuttles; schedules are published by UM and were last dated 2024. BasHantu has no verified current stop-specific times — check with UM before relying on the shuttle.",
  proximity_m: CORRIDOR_MAX_WALK_M,
};

export function shuttleGuidanceForOrigin(flat, flon) {
  if (!Number.isFinite(flat) || !Number.isFinite(flon)) return null;
  // KK5 / KK10 by verified GTFS stop proximity
  let best = null;
  for (const [stop_id, s] of Object.entries(UM_COLLEGE_STOPS)) {
    const m = Math.round(haversineM(flat, flon, s.lat, s.lon));
    if (m <= UM_SHUTTLE_GUIDANCE.proximity_m && (!best || m < best.walk_m)) {
      best = { stop_id, name: s.name, shuttle: s.shuttle, walk_m: m };
    }
  }
  // KK8: campus landmark only (no GTFS stop, no estimated boarding
  // location claimed) — proximity to its mapped campus location
  if (!best) {
    const m = Math.round(
      haversineM(flat, flon, KK8_LANDMARK.lat, KK8_LANDMARK.lon));
    if (m <= UM_SHUTTLE_GUIDANCE.proximity_m) {
      return {
        label: "UM campus shuttle (guidance only): Shuttle A",
        via: "reported to serve the KK8/KK10 area. KK8 (Kinabalu Residential College) is a campus landmark at approximately this location — it has no stop in the GTFS feed, so no boarding point is claimed",
        walk_m: m,
        landmark_source: KK8_LANDMARK.source,
        central_page: UM_SHUTTLE_GUIDANCE.central_page,
        service_note: UM_SHUTTLE_GUIDANCE.service_note,
      };
    }
    return null;
  }
  return {
    label: `UM campus shuttle (guidance only): Shuttle ${best.shuttle}`,
    via: `reported to serve ${best.name} (${best.walk_m} m away)`,
    walk_m: best.walk_m,
    central_page: UM_SHUTTLE_GUIDANCE.central_page,
    service_note: UM_SHUTTLE_GUIDANCE.service_note,
  };
}

/**
 * Optional manual check-sequence for a campus origin heading to a
 * destination in the Mid Valley area when the shuttle guidance is
 * present: shuttle to the campus hub, walk to a verified T7890
 * boarding stop, then T7880 from LRT Universiti IF timetables support
 * it. Explicitly untimed end-to-end: the shuttle leg has no published
 * stop-specific times, so no total ETA is offered.
 */
export function manualMidvalleySequence(guidance) {
  if (!guidance) return null;
  const shuttleName = guidance.label.replace(/^.*: /, "");
  return {
    label: "Via UM shuttle",
    summary: "Campus shuttle + T789 + T788 to Mid Valley",
    // structured modes so the UI can render mode icons + labels without
    // parsing prose; no times, no cost — the shuttle leg is untimed
    modes: [
      { mode: "shuttle", label: "UM campus shuttle", detail: `${shuttleName} toward the campus hub — operating status must be checked with UM` },
      { mode: "walk", label: "Walk", detail: "To a verified T789 stop: Perpustakaan UM / Dewan Tunku Canselor / PASUM (T789 campus loop)" },
      { mode: "bus", label: "Bus T789", detail: "To LRT Universiti (Timur) — scheduled times from the GTFS feed when offered above" },
      { mode: "transfer", label: "Transfer", detail: "Same-stop change to T788" },
      { mode: "bus", label: "Bus T788", detail: "To Mid Valley — scheduled times from the GTFS feed when offered above" },
    ],
    steps: [
      "Check the UM campus shuttle is running today (status and times are published by UM, not by BasHantu).",
      "Take the shuttle toward the campus hub.",
      "Walk to a verified T789 stop: Perpustakaan UM, Dewan Tunku Canselor, or PASUM.",
      "Board T789 to LRT Universiti (Timur); scheduled times appear above when the timetable offers them.",
      "Change to T788 at the same stop and ride to Mid Valley.",
    ],
    links: guidance.central_page ? [guidance.central_page] : [],
    fully_timed: false,
    note: "Manual guidance: the shuttle leg has no published stop-specific times, so no end-to-end ETA is shown. Verify each leg before travelling.",
  };
}

/** walk-minute checks used by tests (straight-line, approximate). */
export function corridorWalkChecks() {
  return {
    hub_to_dest_m: Math.round(haversineM(3.114012, 101.662208, LEG2_DEST.lat, LEG2_DEST.lon)),
    kk5_to_pasum_m: Math.round(haversineM(
      UM_COLLEGE_STOPS["12000799"].lat, UM_COLLEGE_STOPS["12000799"].lon,
      CAMPUS_BOARDING_STOPS["1006747"].lat, CAMPUS_BOARDING_STOPS["1006747"].lon)),
  };
}
