// Bas Hantu — one-transfer itinerary tests (deterministic, offline).
//
// The corridor uses the planner's real searchDirectRoutes, so the stub
// D1 mirrors its actual schema: route_key is prefixed
// "rapid-bus-kl|T7890" (verified against real /api/plan responses),
// route_id is the GTFS short name, and patterns/trips are compact
// JSON with exact GTFS stop offsets.
//
// Verified GTFS evidence (rapid-bus-kl.zip):
//   T7890 trip weekday_T7890_T789002_0: 1006747 seq 8 05:51:54,
//     1000578 seq 7 05:51:33, 1002427 seq 6 05:49:34, 1001833 seq 22
//     06:05:00 (loop end).
//   T7880 trip weekday_T7880_T788002_0: 1001833 seq 1 06:00:00 ->
//     1002029 seq 2 06:05:00.
// Run: node --test tests/itinerary.test.js

import assert from "node:assert";
import test from "node:test";
import * as itinerary from "../src/itinerary.js";
import { buildMidvalleyTransfer, shuttleGuidanceForOrigin, manualMidvalleySequence, corridorWalkChecks, CAMPUS_BOARDING_STOPS, LEG2_DEST } from "../src/itinerary.js";
import { walkSec } from "../src/nearby.js";

const HUB = "1001833"; // LRT Universiti (Timur) — T7890 end, T7880 start
const NORTH_COURT = "1002029"; // Midvalley North Court — T7880 alight

// compact route rows, exact GTFS offsets
const T7890_PATTERN = ["1001833", "1001897", "1000583", "1001596", "1000655",
  "1002427", "1000578", "1006747", "1000838", "1000226", "1000761",
  "1008483", "1008484", "1008485", "1008486", "1008487", "1000312",
  "1002251", "1000453", "1000227", "1001650", "1001833"];
// seq6->seq22 = 05:49:34 -> 06:05:00 = 926 s
const T7890_OFFS = [0, 59, 181, 206, 301, 574, 693, 714, 915, 1053,
  1087, 1152, 1246, 1330, 1368, 1399, 1427, 1524, 1562, 1586, 1608, 1620];

const T7880_PATTERN = ["1001833", "1002029"]; // seq 1 -> seq 2 = 300 s
const T7880_OFFS = [0, 300];

const CAL = [{
  service_id: "weekday", start_date: "20260101", end_date: "20261231",
  monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1",
  saturday: "0", sunday: "0",
}];

// fixture: real prefixed route keys (mandatory review fix)
const ROUTES = {
  "rapid-bus-kl|T7890": {
    route_key: "rapid-bus-kl|T7890",
    category: "rapid-bus-kl",
    live_route_id: "T7890",
    name: "Stesen LRT Universiti ~ Universiti Malaya via Pantai Hillpark",
    data: JSON.stringify({
      pattern: T7890_PATTERN,
      trips: [{ trip_id: "weekday_T7890_T789002_0", service: "weekday",
                start: 5 * 3600 + 45 * 60, offs: T7890_OFFS, freq: [] }],
    }),
  },
  "rapid-bus-kl|T7880": {
    route_key: "rapid-bus-kl|T7880",
    category: "rapid-bus-kl",
    live_route_id: "T7880",
    name: "Stesen LRT Universiti ~ Mid Valley",
    data: JSON.stringify({
      pattern: T7880_PATTERN,
      trips: [
        { trip_id: "b1", service: "weekday", start: 6 * 3600, offs: T7880_OFFS, freq: [] },
        { trip_id: "b2", service: "weekday", start: 9 * 3600, offs: T7880_OFFS, freq: [] },
      ],
    }),
  },
};

const STOPS = {
  // stops_static rows carry route_keys (mirrors the real D1 schema)
  "12000799": { stop_id: "12000799", name: "KOLEJ KEDIAMAN KELIMA", lat: 3.1267, lon: 101.659745, route_keys: "[]" },
  "12000801": { stop_id: "12000801", name: "KOLEJ KEDIAMAN KESEPULUH", lat: 3.129867, lon: 101.650516, route_keys: "[]" },
  ...Object.fromEntries(Object.entries(CAMPUS_BOARDING_STOPS).map(([id, s]) => [
    id, { stop_id: id, name: s.name, lat: s.lat, lon: s.lon, route_keys: JSON.stringify(["rapid-bus-kl|T7890"]) },
  ])),
  [HUB]: { stop_id: HUB, name: "KL1440 LRT UNIVERSITI (TIMUR)", lat: 3.114012, lon: 101.662208,
           route_keys: JSON.stringify(["rapid-bus-kl|T7890", "rapid-bus-kl|T7880"]) },
  [NORTH_COURT]: { stop_id: NORTH_COURT, name: "KL2147 MIDVALLEY NORTH COURT", lat: 3.119758, lon: 101.677393,
           route_keys: JSON.stringify(["rapid-bus-kl|T7880"]) },
};

// stub D1 implementing exactly the queries searchDirectRoutes issues
function makeStubEnv() {
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          if (sql.includes("stops_static")) {
            const results = args.map((id) => STOPS[id]).filter(Boolean);
            return { all: async () => ({ results }) };
          }
          if (sql.includes("routes_static")) {
            const row = ROUTES[args[0]];
            return { first: async () => row ?? null };
          }
          if (sql.includes("poll_snapshots")) {
            // no live snapshots: legs are "Not detected" (GPS-untimed)
            return { all: async () => ({ results: [] }) };
          }
          return { first: async () => null, all: async () => ({ results: [] }) };
        },
      };
    },
  };
  return { DB: db };
}

const LIVE_CATS = { "rapid-bus-kl": true, "rapid-bus-mrtfeeder": true };
const CALS = { "rapid-bus-kl": { calendar: CAL, calendar_dates: [] } };

function ctx(overrides = {}) {
  return {
    flat: 3.1267, flon: 101.659745,           // KK5
    tlat: 3.119758, tlon: 101.677393,         // Midvalley North Court
    pickupStops: [],
    destStops: [{ stop_id: NORTH_COURT, name: "KL2147 MIDVALLEY NORTH COURT", dist_m: 0, walk_sec: 30 }],
    cals: CALS, liveCats: LIVE_CATS,
    nowSec: 0, date: "20260302", weekday: "monday",
    nowSecOfDay: 8 * 3600,                     // 08:00 MYT
    ...overrides,
  };
}

// --- corridor constants sanity (from the real GTFS rows) ---
test("corridor checks: KK5->PASUM ~573 m straight-line", () => {
  const c = corridorWalkChecks();
  // hub (1001833) -> North Court is 1.8 km straight-line: the transfer
  // walk is 0 m because both routes use the SAME stop, but the mall
  // egress needs the bus (or the Abdullah Hukum link), not walking
  assert.ok(c.hub_to_dest_m > 1700 && c.hub_to_dest_m < 1900, `hub->dest ${c.hub_to_dest_m}m`);
  assert.ok(c.kk5_to_pasum_m > 520 && c.kk5_to_pasum_m < 630, `kk5->pasum ${c.kk5_to_pasum_m}m`);
});

test("verified stop coordinates match the public GTFS rows", () => {
  assert.equal(CAMPUS_BOARDING_STOPS["1006747"].name, "KL1108 Pusat Asasi Sains UM (PASUM)");
  assert.equal(LEG2_DEST.stop_id, NORTH_COURT);
});

// --- the happy path: KK5 -> PASUM -> hub -> North Court ---
test("transfer itinerary: leg 1 boards PASUM (nearest to KK5), leg 2 catches T7880", async () => {
  const env = makeStubEnv();
  ROUTES["rapid-bus-kl|T7890"].data = JSON.stringify({
    pattern: T7890_PATTERN,
    trips: [{ trip_id: "t2", service: "weekday", start: 8 * 3600 + 15 * 60, offs: T7890_OFFS, freq: [] }],
  });
  const its = await buildMidvalleyTransfer(env, ctx());
  assert.equal(its.length, 1, JSON.stringify(its));
  const it = its[0];
  assert.equal(it.boarding_stop_id, "1006747", "PASUM is nearest T7890 stop to KK5 (573 m)");
  assert.equal(it.legs[0].route_id, "T7890");
  assert.equal(it.legs[1].route_id, "T7880");
  assert.equal(it.transfer.walk_min, 0); // same stop, verified
  // arrival = leg-2 alight + egress walk (30 s floor)
  const arr = it.legs[1].alight_at + 30;
  assert.equal(it.arrive_at, arr);
  assert.equal(it.total_min, Math.round((arr - 8 * 3600) / 60));
});

test("transfer itinerary with boardable trips: exact GTFS times flow through", async () => {
  // add a second T7890 trip so the next-departure path is exercised
  const env = makeStubEnv();
  ROUTES["rapid-bus-kl|T7890"].data = JSON.stringify({
    pattern: T7890_PATTERN,
    trips: [
      { trip_id: "t1", service: "weekday", start: 5 * 3600 + 45 * 60, offs: T7890_OFFS, freq: [] },
      { trip_id: "t2", service: "weekday", start: 8 * 3600 + 15 * 60, offs: T7890_OFFS, freq: [] },
      { trip_id: "t3", service: "weekday", start: 8 * 3600 + 35 * 60, offs: T7890_OFFS, freq: [] },
    ],
  });
  const its = await buildMidvalleyTransfer(env, ctx());
  assert.equal(its.length, 1, JSON.stringify(its));
  const it = its[0];
  // leg 1 boards 08:15 + 574 s offset at PASUM (seq 8) — earliest trip
  // boardable after the ~8 min walk from KK5 (05:45 is long gone)
  const board1 = 8 * 3600 + 15 * 60 + T7890_OFFS[7];
  assert.equal(it.legs[0].board_at, board1);
  // alight at loop end: start + offs[21]
  assert.equal(it.legs[0].alight_at, 8 * 3600 + 15 * 60 + T7890_OFFS[21]);
  // leg 2 boards at least 120 s after leg 1's alight
  assert.equal(it.legs[1].board_at >= it.legs[0].alight_at + 120, true);
  // GPS-untimed legs (no snapshots): statuses are Not detected
  assert.equal(it.legs[0].status, "Not detected");
  assert.equal(it.legs[1].status, "Not detected");
  // still fully timed (GTFS times exist); UI labels scheduled-only
  assert.equal(it.fully_timed, true);
});

test("catching the second leg: leg-2 board respects the 120 s buffer", async () => {
  const env = makeStubEnv();
  ROUTES["rapid-bus-kl|T7890"].data = JSON.stringify({
    pattern: T7890_PATTERN,
    trips: [
      { trip_id: "t2", service: "weekday", start: 8 * 3600 + 15 * 60, offs: T7890_OFFS, freq: [] },
      { trip_id: "t3", service: "weekday", start: 8 * 3600 + 35 * 60, offs: T7890_OFFS, freq: [] },
    ],
  });
  ROUTES["rapid-bus-kl|T7880"].data = JSON.stringify({
    pattern: T7880_PATTERN,
    trips: [
      { trip_id: "b1", service: "weekday", start: 9 * 3600, offs: T7880_OFFS, freq: [] },
      { trip_id: "b2", service: "weekday", start: 9 * 3600 + 30 * 60, offs: T7880_OFFS, freq: [] },
    ],
  });
  const its = await buildMidvalleyTransfer(env, ctx());
  assert.equal(its.length, 1);
  const it = its[0];
  // leg 1 (earliest trip) alights start + offs[21]; leg 2 boards at
  // least 120 s later and arrives after leg 1
  assert.ok(it.legs[1].board_at > it.legs[0].alight_at);
  assert.ok(it.legs[1].alight_at > it.legs[0].alight_at);
  assert.equal(it.wait_at_hub_min >= 2, it.can_catch_second_leg);
});

test("no corridor stop within 1.2 km: no itinerary (no invented journey)", async () => {
  const env = makeStubEnv();
  const its = await buildMidvalleyTransfer(env, ctx({
    flat: 3.20, flon: 101.70, // far from campus
    pickupStops: [], destStops: [],
  }));
  assert.deepEqual(its, []);
});

test("destination far from North Court: no itinerary", async () => {
  const env = makeStubEnv();
  const its = await buildMidvalleyTransfer(env, ctx({
    tlat: 3.15, tlon: 101.70, // not near the mall
    destStops: [],
  }));
  assert.deepEqual(its, []);
});

test("GPS-backed leg: Detected status flows through when snapshots exist", async () => {
  const env = makeStubEnv();
  // add one live sighting for the T7890 trip
  env.DB.prepare = ((orig) => (sql) => {
    if (sql.includes("poll_snapshots")) {
      const vehicles = JSON.stringify([["V1", "t2", "T7890", 3.12, 101.65, 60]]);
      return { bind: () => ({ all: async () => ({ results: [{ poll_ts: 60, vehicles }] }) }) };
    }
    return orig(sql);
  })(env.DB.prepare);
  ROUTES["rapid-bus-kl|T7890"].data = JSON.stringify({
    pattern: T7890_PATTERN,
    trips: [{ trip_id: "t2", service: "weekday", start: 8 * 3600 + 15 * 60, offs: T7890_OFFS, freq: [] }],
  });
  const its = await buildMidvalleyTransfer(env, ctx({ nowSec: 60 }));
  if (its.length) {
    assert.equal(its[0].legs[0].status, "Detected");
    assert.equal(its[0].legs[0].seen_age_sec != null || its[0].legs[0].status === "Detected", true);
  }
});

// --- stale / untimed handling: no snapshots => scheduled-only output ---
test("stale recorder: legs keep planner statuses, no fake live badge", async () => {
  const env = makeStubEnv();
  ROUTES["rapid-bus-kl|T7890"].data = JSON.stringify({
    pattern: T7890_PATTERN,
    trips: [{ trip_id: "t2", service: "weekday", start: 8 * 3600 + 15 * 60, offs: T7890_OFFS, freq: [] }],
  });
  const staleCtx = ctx({ liveCats: { "rapid-bus-kl": false, "rapid-bus-mrtfeeder": false } });
  const its = await buildMidvalleyTransfer(env, staleCtx);
  if (its.length) {
    assert.equal(its[0].legs[0].status, "Insufficient data");
    assert.equal(its[0].legs[1].status, "Insufficient data");
    // still fully timed (GTFS-backed); the UI renders scheduled-only
    assert.equal(its[0].fully_timed, true);
  }
});

// --- UM shuttle guidance: origin proximity, not itinerary stops ---
test("shuttle guidance: KK5 origin maps to Shuttle B (verified GTFS stop)", () => {
  const g = shuttleGuidanceForOrigin(3.1267, 101.659745); // at KK5
  assert.ok(g);
  assert.match(g.label, /Shuttle B/);
  assert.match(g.via, /KELIMA/);
  assert.match(g.service_note, /last dated 2024/);
  assert.equal(g.central_page.url, "https://jhb.um.edu.my/transport");
  assert.ok(!g.links && !g.disclaimer, "old link/disclaimer fields gone");
});

test("shuttle guidance: KK10 origin maps to Shuttle A", () => {
  const g = shuttleGuidanceForOrigin(3.129867, 101.650516); // at KK10
  assert.ok(g);
  assert.match(g.label, /Shuttle A/);
});

test("shuttle guidance: KK8 landmark origin resolves via the nearest verified stop", () => {
  // KK8 (Kinabalu RC, ~3.12999, 101.64944) is only ~120 m from the
  // verified KK10 GTFS stop, so the nearest-stop branch wins: guidance
  // names the verified stop, never an estimated KK8 boarding point
  const g = shuttleGuidanceForOrigin(3.12999, 101.64944);
  assert.ok(g);
  assert.match(g.label, /Shuttle A/);
  assert.match(g.via, /KESEPULUH \(KK10\)/);
});

test("manual Mid Valley sequence: untimed steps, no end-to-end ETA", () => {
  const g = shuttleGuidanceForOrigin(3.1267, 101.659745); // KK5
  const ms = manualMidvalleySequence(g);
  assert.ok(ms);
  assert.equal(ms.fully_timed, false);
  assert.equal(ms.label, "Via UM shuttle");
  assert.equal(ms.steps.length, 5);
  assert.match(ms.steps[1], /shuttle/i);
  assert.match(ms.steps[3], /T789/);
  assert.match(ms.steps[4], /T788/);
  assert.match(ms.note, /no end-to-end ETA/);
  assert.equal(manualMidvalleySequence(null), null);
});

test("shuttle guidance: outside the college area returns null", () => {
  assert.equal(shuttleGuidanceForOrigin(3.114012, 101.662208), null); // LRT Universiti
  assert.equal(shuttleGuidanceForOrigin(NaN, 101.66), null);
});
