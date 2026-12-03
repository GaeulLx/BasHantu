// Bas Hantu — verdict + timing regression tests (deterministic, offline).
// Covers: exact-deadline verdicts (no +240 leeway), Wait suppressed
// without reliable GPS, walk-leg single counting in coordinate ranking,
// nextDepartures boarding cutoff, and the Switch alternative.
// Run: node --test tests/verdicts-timing.test.js

import assert from "node:assert";
import test from "node:test";
import { nextDepartures, recommendBus } from "../src/plan.js";
import { nearestStops } from "../src/nearby.js";
import { computeFare } from "../src/fares.js";
import { findVehicle } from "../src/api.js";

const KK10 = "12000801";
const PHILEO = "12000750";

// --- deterministic trip fixtures ---
// Calendar runs weekdays all 2026.
const CAL = [{
  service_id: "svc", start_date: "20260101", end_date: "20261231",
  monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1",
  saturday: "0", sunday: "0",
}];
const MONDAY = ["20260302", "monday"];

// Fixed trips: board at stop index 1, alight at index 3.
// trip A boards 08:00 arrives 08:10 (exactly on a 08:10 deadline)
// trip B boards 08:04 arrives 08:14 (misses a 08:10 deadline)
const TRIPS = [
  { trip_id: "A", service: "svc", start: 8 * 3600, offs: [0, 120, 300, 600], freq: [] },
  { trip_id: "B", service: "svc", start: 8 * 3600 + 240, offs: [0, 120, 300, 600], freq: [] },
];

function deps(now, limit = 4, minBoardAt) {
  return nextDepartures(TRIPS, 1, 3, now, ...MONDAY, CAL, [], limit, minBoardAt);
}

// --- deadline leeway: removed ---
test("nextDepartures: default window keeps the historical now-120s behavior", () => {
  // now = 08:02:00; trip A boards 08:00 (within grace), B at 08:04
  const d = deps(8 * 3600 + 120);
  assert.deepEqual(d.map((x) => x.trip_id), ["A", "B"]);
});

test("nextDepartures: minBoardAt cutoff excludes buses leaving before the rider can reach the stop", () => {
  // rider reaches the stop at 08:03: trip A (08:00) excluded, B kept
  const d = deps(8 * 3600 + 120, 4, 8 * 3600 + 180);
  assert.deepEqual(d.map((x) => x.trip_id), ["B"]);
});

test("nextDepartures: minBoardAt exactly at boarding time is boardable", () => {
  const d = deps(8 * 3600, 4, 8 * 3600 + 120);
  assert.equal(d[0].trip_id, "A");
});

// --- nearestStops: walk_sec exposed for cutoffs ---
test("nearestStops: walk_sec is the precise walk time and consistent with walk_min", () => {
  const n = nearestStops(3.129867, 101.650516, [
    { stop_id: "x", name: "X", lat: 3.129867, lon: 101.650516 },
  ], 5);
  assert.equal(n.length, 1);
  assert.equal(typeof n[0].walk_sec, "number");
  assert.ok(n[0].walk_sec >= 30); // floor
  assert.equal(n[0].walk_min, Math.max(1, Math.round(n[0].walk_sec / 60)));
});

// --- fare saved clamp (timing-adjacent money regression) ---
test("fare saved is never negative for any profile on the real record", () => {
  for (const id of ["standard", "pelajar", "emas", "mesra", "my50"]) {
    const r = computeFare(id, KK10, PHILEO, "T815");
    assert.ok(r === null || r.saved >= 0);
  }
});

function route(id, board, alight, status, walkFrom = 0) {
  return {
    route_id: id, route_key: id, board_stop: { name: id + " stop" },
    walk_from_sec: walkFrom,
    departures: [{ board_at: board, board_at_hm: "08:10", alight_at: alight, status }],
  };
}

test("verdicts: exact deadline includes the exit walk", () => {
  const routes = [route("A", 29400, 29940, "Detected", 60)];
  assert.equal(recommendBus(routes, 30000, 28800).verdict, "Wait");
  // deadline miss with a GPS-backed route is an honest miss, not Grab
  assert.equal(recommendBus(routes, 29999, 28800).verdict, "Missed deadline");
});

test("verdicts: stale GPS never earns Wait even without a deadline", () => {
  const routes = [route("A", 29400, 30000, "Insufficient data")];
  assert.match(recommendBus(routes, null, 28800).verdict, /timetable only/);
});

test("verdicts: missed preferred service can Switch to a fresh direct alternative", () => {
  const routes = [
    route("A", 28790, 29940, "Detected"),
    route("B", 29300, 30000, "Detected"),
    route("C", 29400, 29800, "Insufficient data"),
  ];
  const verdict = recommendBus(routes, 30000, 28800, "A");
  assert.equal(verdict.verdict, "Switch");
  assert.equal(verdict.recommended_route_key, "B");
  assert.match(verdict.reason, /Route B/);
});

test("GPS matching ignores old and future sightings even in a fresh poll", async () => {
  const now = 1000;
  const rows = [{ poll_ts: now, vehicles: JSON.stringify([
    ["old", "trip", "A", 3, 101, 700],
    ["future", "trip", "A", 3, 101, 1001],
    ["fresh", "trip", "A", 3, 101, 999],
  ]) }];
  const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: rows }) }) }) };
  assert.equal((await findVehicle(db, "trip", now)).vehicle[0], "fresh");
});
