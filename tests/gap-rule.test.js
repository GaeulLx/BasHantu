// Bas Hantu — T789 gap-rule tests.
// Pure functions: lastPassTs / classifyGap / nearestStopIndex / loop rides.
// T815 tests (featured-route.test.js etc.) must also still pass — run
// the whole suite.
import assert from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  lastPassTs, classifyGap, nearestStopIndex, GAP_RULE,
  loopRideSec, isLongWayRound,
} from "../src/featured.js";

const T789 = JSON.parse(readFileSync("snapshots/t789_compact.json", "utf8"));
const OFFS = T789.trips[0].offs;
const STOPS = T789.pattern;

// --- nearestStopIndex sanity ---
test("nearestStopIndex: exact stop coordinates resolve to their index", () => {
  const lrt = STOPS[0]; // KL1440 LRT UNIVERSITI (TIMUR)
  assert.equal(nearestStopIndex(STOPS, lrt.lat, lrt.lon), 0);
  const perpus = STOPS[5]; // KL1109 PERPUSTAKAAN UM
  assert.equal(nearestStopIndex(STOPS, perpus.lat, perpus.lon), 5);
});

// --- lastPassTs: progress across consecutive snapshots ---
test("lastPassTs: bus crossing the boarding stop mid-route is a pass", () => {
  // bus observed at idx 2 (before boarding idx 5) then idx 7 (after)
  const sightings = [
    { ts: 1000, vehicleId: "A", idx: 2 },
    { ts: 1600, vehicleId: "A", idx: 7 },
  ];
  assert.equal(lastPassTs(sightings, 5), 1600);
});

test("lastPassTs: bus sitting AT the boarding stop counts as a pass", () => {
  const sightings = [{ ts: 900, vehicleId: "A", idx: 5 }];
  assert.equal(lastPassTs(sightings, 5), 900);
});

test("lastPassTs: bus never reaching the boarding stop = no pass", () => {
  const sightings = [
    { ts: 1000, vehicleId: "A", idx: 0 },
    { ts: 1600, vehicleId: "A", idx: 3 },
  ];
  // boarding idx 5, bus only got to 3 — but route.js's pass logic uses
  // progress values that map to lap boundaries; here raw crossing test:
  assert.equal(lastPassTs(sightings, 5), null);
});

test("lastPassTs: multiple vehicles — most recent pass wins", () => {
  const sightings = [
    { ts: 1000, vehicleId: "A", idx: 2 },
    { ts: 1100, vehicleId: "A", idx: 7 },   // A passes at 1100
    { ts: 1500, vehicleId: "B", idx: 4 },
    { ts: 2000, vehicleId: "B", idx: 9 },   // B passes at 2000
  ];
  assert.equal(lastPassTs(sightings, 5), 2000);
});

test("lastPassTs: wrap past the loop end is forward progress at stop 0", () => {
  // 22-stop loop: bus at idx 21 then wraps to idx 0 — passes stop 0
  const sightings = [
    { ts: 1000, vehicleId: "A", idx: 21 },
    { ts: 1300, vehicleId: "A", idx: 0 },
  ];
  // boarding at idx 0: the wrap itself passes stop 0
  assert.equal(lastPassTs(sightings, 0), 1300);
});

// --- classifyGap: the four statuses with tunable thresholds ---
test("classifyGap: 8 min since last pass = Detected (normal)", () => {
  const r = classifyGap(8, true);
  assert.equal(r.status, "Detected");
  assert.match(r.note, /8 min ago/);
});

test("classifyGap: 15 min exactly = Detected (boundary, normal <= 15)", () => {
  assert.equal(classifyGap(15, true).status, "Detected");
});

test("classifyGap: 22 min = Delayed (check band 15-30)", () => {
  const r = classifyGap(22, true);
  assert.equal(r.status, "Delayed");
  assert.match(r.note, /22 min ago/);
});

test("classifyGap: 30 min exactly = Delayed (boundary)", () => {
  assert.equal(classifyGap(30, true).status, "Delayed");
});

test("classifyGap: 45 min = Not detected (well over headway)", () => {
  const r = classifyGap(45, true);
  assert.equal(r.status, "Not detected");
  // design rule: Not-detected notes never say "cancelled"
  assert.ok(!/cancel/i.test(r.note));
  assert.match(r.note, /45 min ago/);
});

test("classifyGap: no sighting at all = Not detected", () => {
  const r = classifyGap(null, true);
  assert.equal(r.status, "Not detected");
});

test("classifyGap: recorder stale = Insufficient data regardless of gap", () => {
  const r = classifyGap(3, false); // 3-min gap but recorder down
  assert.equal(r.status, "Insufficient data");
  assert.match(r.note, /Recorder gap/);
});

test("classifyGap: thresholds are tunable", () => {
  const custom = { normalMin: 5, checkMin: 10, recorderGapMin: 5 };
  assert.equal(classifyGap(8, true, custom).status, "Delayed"); // 8 > 5, <= 10
  assert.equal(classifyGap(3, true, custom).status, "Detected"); // 3 <= 5
});

// --- loop rides + long-way-round for the required pair ---
test("loop ride: Perpustakaan UM (#6) -> LRT Universiti (#1) wraps to 15 min 26 s", () => {
  const t = loopRideSec(OFFS, 6, 1);
  assert.equal(t, 926);
});

test("long-way-round: Perpustakaan UM -> LRT Universiti bus vs walk", () => {
  // bus 926 s; straight-line walk Perpustakaan UM -> LRT Universiti
  const perpus = STOPS[5], lrt = STOPS[0];
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lrt.lat - perpus.lat) * rad;
  const dLon = (lrt.lon - perpus.lon) * rad;
  const a = Math.sin(dLat/2)**2 + Math.cos(perpus.lat*rad)*Math.cos(lrt.lat*rad)*Math.sin(dLon/2)**2;
  const dist = 2 * R * Math.asin(Math.sqrt(a));
  const walkSec = dist / 1.25; // 4.5 km/h
  // ~800 m => ~640 s walk vs 926 s bus: NOT long-way-round (>2x fails)
  // but is > 15 min? 926-640=286 s — under 15 min. So no warning:
  assert.equal(isLongWayRound(926, walkSec), false);
  // The T815 case does trigger (2141 s bus vs ~700 s walk):
  assert.equal(isLongWayRound(2141, 700), true);
});

test("GAP_RULE defaults are as documented (15/30/5)", () => {
  assert.equal(GAP_RULE.normalMin, 15);
  assert.equal(GAP_RULE.checkMin, 30);
  assert.equal(GAP_RULE.recorderGapMin, 5);
});
