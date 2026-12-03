// Bas Hantu — planner-extension unit tests (design doc list):
//   destination at a stop; 600 m from any stop; no stop within 1.2 km;
//   loop route with repeated stops; wrong direction.
// Pure-logic tests: run with `node --test tests/` (or directly).
// D1-dependent pair search is exercised against a stub env.

import assert from "node:assert";
import test from "node:test";

import { snapToStops, nearestStops, haversineM, walkSec, SNAP_RINGS_M } from "../src/nearby.js";
import { serviceRunsOn, nextDepartures } from "../src/plan.js";

// --- fixtures around KK10 / Phileo (real coordinates from the feed) ---
const KK10 = { stop_id: "12000801", name: "KOLEJ KEDIAMAN KESEPULUH", lat: 3.129867, lon: 101.650516 };
const PHILEO = { stop_id: "12000750", name: "MRT PHILEO DAMANSARA PINTU A", lat: 3.128419, lon: 101.642747 };
// a stop ~600 m from KK10 (computed: 0.0054 deg lat north)
const NEAR600 = { stop_id: "X600", name: "600m NORTH", lat: KK10.lat + 0.0054, lon: KK10.lon };
// a point far from everything (sea, effectively)
const NOWHERE = { lat: 2.0, lon: 104.0 };

test("destination at a stop: snap ring 400, zero-ish walk", () => {
  const r = snapToStops(KK10.lat, KK10.lon, [KK10, PHILEO]);
  assert.equal(r.ring, 400);
  assert.equal(r.stops[0].stop_id, KK10.stop_id);
  assert.equal(r.stops[0].dist_m, 0);
  assert.ok(r.stops[0].walk_min >= 1); // floor of 1 min
});

test("600 m from any stop: ring widens to 800", () => {
  const r = snapToStops(KK10.lat + 0.0054, KK10.lon, [KK10, PHILEO]);
  assert.equal(r.ring, 800);
  assert.equal(r.stops[0].stop_id, KK10.stop_id);
  assert.ok(r.stops[0].dist_m > 500 && r.stops[0].dist_m < 700, `dist ${r.stops[0].dist_m}`);
  // walk time ~600m / 4.5km/h ≈ 8 min
  assert.ok(r.stops[0].walk_min >= 6 && r.stops[0].walk_min <= 10, `walk ${r.stops[0].walk_min}`);
});

test("no stop within 1.2 km: empty result, ring 0", () => {
  const r = snapToStops(NOWHERE.lat, NOWHERE.lon, [KK10, PHILEO]);
  assert.equal(r.ring, 0);
  assert.equal(r.stops.length, 0);
});

test("nearestStops returns 5 sorted by distance", () => {
  const stops = [KK10, PHILEO, NEAR600];
  const n = nearestStops(KK10.lat, KK10.lon, stops, 5);
  assert.equal(n.length, 3);
  assert.ok(n[0].dist_m <= n[1].dist_m && n[1].dist_m <= n[2].dist_m);
});

test("walkSec: 450 m ≈ 6 min; minimum 30 s", () => {
  assert.equal(walkSec(450), 360); // 450/1.25 = 360s
  assert.equal(walkSec(10), 30);   // floor
});

test("haversine sanity: KK10->Phileo ≈ 880 m (design says 0.88 km)", () => {
  const d = haversineM(KK10.lat, KK10.lon, PHILEO.lat, PHILEO.lon);
  assert.ok(d > 800 && d < 950, `dist ${d}`);
});

// --- departure logic: loop with repeated stops, wrong direction ---
// T815 loop: stop appears at seq 14 (KK10) and Phileo at 1 and 28.
const LOOP_PATTERN = ["S", "A", "B", "C", "D", "S"]; // S repeated at both ends
const TRIPS_LOOP = [
  {
    trip_id: "loop1", service: "weekday", dir: "0", start: 8 * 3600,
    offs: [0, 300, 600, 900, 1200, 1800],
    freq: [],
  },
];

test("loop route with repeated stops: S(idx0)->S(idx5) is a valid ride", () => {
  const cal = [{ service_id: "weekday", start_date: "20260101", end_date: "20261231",
                 monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1",
                 saturday: "0", sunday: "0" }];
  const deps = nextDepartures(TRIPS_LOOP, 0, 5, 7 * 3600 + 50 * 60, "20260301", "monday", cal, [], 4);
  assert.equal(deps.length, 1);
  assert.equal(deps[0].board_at, 8 * 3600);
  assert.equal(deps[0].alight_at, 8 * 3600 + 1800);
});

test("wrong direction: S(idx5)->S(idx0) yields no departures", () => {
  const cal = [{ service_id: "weekday", start_date: "20260101", end_date: "20261231",
                 monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1",
                 saturday: "0", sunday: "0" }];
  const deps = nextDepartures(TRIPS_LOOP, 5, 0, 7 * 3600, "20260301", "monday", cal, [], 4);
  assert.equal(deps.length, 0);
});

test("mid-loop pair uses the first occurrence as boarding (A at idx1 -> D at idx4)", () => {
  const cal = [{ service_id: "weekday", start_date: "20260101", end_date: "20261231",
                 monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1",
                 saturday: "0", sunday: "0" }];
  const deps = nextDepartures(TRIPS_LOOP, 1, 4, 7 * 3600, "20260301", "monday", cal, [], 4);
  assert.equal(deps[0].board_at, 8 * 3600 + 300);
  assert.equal(deps[0].alight_at, 8 * 3600 + 1200);
});

test("calendar: weekend service excluded on monday", () => {
  const ok = serviceRunsOn("weekday", "20260301", "monday",
    [{ service_id: "weekday", start_date: "20260101", end_date: "20261231",
       monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1",
       saturday: "0", sunday: "0" }], []);
  const no = serviceRunsOn("weekday", "20260307", "saturday",
    [{ service_id: "weekday", start_date: "20260101", end_date: "20261231",
       monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1",
       saturday: "0", sunday: "0" }], []);
  assert.equal(ok, true);
  assert.equal(no, false);
});
