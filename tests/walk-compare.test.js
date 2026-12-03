// Bas Hantu — walk-vs-bus comparison tests (design: 800 m walk wins,
// 5 km bus wins). Pure functions, no time dependence.
import assert from "node:assert";
import test from "node:test";
import { compareWalkOption, haversineM } from "../src/nearby.js";

const KK10 = { lat: 3.129867, lon: 101.650516 };
// 800 m from KK10 (north): 0.0072 deg lat
const P800 = { lat: KK10.lat + 0.0072, lon: KK10.lon };
// ~5 km from KK10 (east): 0.045 deg lon at this latitude (cos 3.13°)
const P5KM = { lat: KK10.lat, lon: KK10.lon + 0.045 };

test("fixture sanity: distances are what the labels say", () => {
  const d800 = haversineM(KK10.lat, KK10.lon, P800.lat, P800.lon);
  const d5k = haversineM(KK10.lat, KK10.lon, P5KM.lat, P5KM.lon);
  assert.ok(d800 > 700 && d800 < 900, `800m fixture is ${d800}m`);
  assert.ok(d5k > 4800 && d5k < 5200, `5km fixture is ${d5k}m`);
});

test("800 m destination: walk should win vs a realistic bus option", () => {
  // realistic bus: 1 min walk to stop + ~6 min wait + ~5 min ride +
  // 1 min walk = ~13 min door-to-door
  const r = compareWalkOption(KK10.lat, KK10.lon, P800.lat, P800.lon, 13);
  assert.equal(r.walking_faster, true, `walk ${r.walk_min} vs bus 13`);
  assert.ok(r.walk_min >= 10 && r.walk_min <= 11, `800m walk ${r.walk_min}`);
  assert.match(r.walking_note, /Walking may be faster: about \d+ min/);
});

test("800 m destination: walk wins even when NO bus option exists", () => {
  const r = compareWalkOption(KK10.lat, KK10.lon, P800.lat, P800.lon, null);
  assert.equal(r.walking_faster, true);
  assert.match(r.walking_note, /Walking may be faster/);
});

test("5 km destination: bus should win", () => {
  // a mediocre bus option: 5 min walk + 5 min wait + 15 min ride +
  // 8 min walk = 33 min door-to-door
  const r = compareWalkOption(KK10.lat, KK10.lon, P5KM.lat, P5KM.lon, 33);
  assert.equal(r.walking_faster, false, `walk ${r.walk_min} vs bus 33`);
  assert.equal(r.walking_note, null);
  assert.ok(r.walk_min >= 65 && r.walk_min <= 68, `5km walk ${r.walk_min}`);
});

test("tie zone: bus within 5 min of walking counts as walking-faster", () => {
  // 800m walk=11. Bus 15/16 -> walking is outright faster -> flagged.
  const r2 = compareWalkOption(KK10.lat, KK10.lon, P800.lat, P800.lon, 15);
  assert.equal(r2.walking_faster, true);
  // The 'within 5 min' tie zone only matters when the BUS is faster:
  // walking 11 vs bus 7 -> bus faster by 4 (within 5) -> still walk-flagged
  const r4 = compareWalkOption(KK10.lat, KK10.lon, P800.lat, P800.lon, 7);
  assert.equal(r4.walking_faster, true);
  // walking 11 vs bus 5 -> bus faster by 6 (> 5) -> bus wins, no flag
  const r5 = compareWalkOption(KK10.lat, KK10.lon, P800.lat, P800.lon, 5);
  assert.equal(r5.walking_faster, false);
  // 5km sanity: walking ~67 vs bus 33 -> bus clearly wins
  const r3 = compareWalkOption(KK10.lat, KK10.lon, P5KM.lat, P5KM.lon, 33);
  assert.equal(r3.walking_faster, false);
});

test("verdict guard: API never says Wait when walking is faster", async () => {
  // integration against the live API: KK10 -> a point 800 m away.
  // Time-dependent parts are the departures; the assertion is only on
  // the verdict/ walk comparison, which is time-independent.
  const q = new URLSearchParams({
    flat: KK10.lat, flon: KK10.lon, tlat: P800.lat, tlon: P800.lon,
  });
  const r = await fetch("https://bashantu-recorder.luoxuanwong0628.workers.dev/api/plan-coords?" + q);
  const d = await r.json();
  assert.ok(d.walk, "walk block present");
  if (d.walk.walking_faster) {
    assert.notEqual(d.verdict, "Wait", "must not show Wait when walking wins");
    assert.match(d.verdict, /walk/i);
  } else if (d.routes?.length) {
    assert.ok(d.walk.bus_min != null);
  }
});
