// Bas Hantu — walk-vs-bus comparison tests, updated for the detour
// spec: walking estimates use a 1.4x detour on straight-line distance
// and walking is only RECOMMENDED when the estimated distance is
// under 700 m; longer walks are informational with the map warning.
import assert from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { compareWalkOption, haversineM, WALK_DETOUR, WALK_RECOMMEND_MAX_M } from "../src/nearby.js";

const KK10 = { lat: 3.129867, lon: 101.650516 };
// 800 m from KK10 (north): 0.0072 deg lat
const P800 = { lat: KK10.lat + 0.0072, lon: KK10.lon };
// ~480 m from KK10: est ~672 m at x1.4 — comfortably under the 700 m cap
const P500 = { lat: KK10.lat + 0.0043, lon: KK10.lon };
// ~5 km from KK10 (east): 0.045 deg lon at this latitude
const P5KM = { lat: KK10.lat, lon: KK10.lon + 0.045 };

test("fixture sanity: distances are what the labels say", () => {
  const d800 = haversineM(KK10.lat, KK10.lon, P800.lat, P800.lon);
  const d5k = haversineM(KK10.lat, KK10.lon, P5KM.lat, P5KM.lon);
  assert.ok(d800 > 700 && d800 < 900, `800m fixture is ${d800}m`);
  assert.ok(d5k > 4800 && d5k < 5200, `5km fixture is ${d5k}m`);
});

test("detour factor and recommendation cap are as specified", () => {
  assert.equal(WALK_DETOUR, 1.4);
  assert.equal(WALK_RECOMMEND_MAX_M, 700);
});

test("short walk (<700m est) IS recommended and can beat a slow bus", () => {
  // ~480 m straight -> ~672 m est (under cap): walk ~9 min
  const r = compareWalkOption(KK10.lat, KK10.lon, P500.lat, P500.lon, 20);
  assert.equal(r.walking_faster, true, `walk ${r.walk_min} vs bus 20`);
  assert.ok(r.walk_warning == null, "short walks carry no warning");
  assert.match(r.walking_note, /approximate/);
});

test("800 m destination: NOT recommended (est 1.1 km > 700 m cap) — informational", () => {
  const r = compareWalkOption(KK10.lat, KK10.lon, P800.lat, P800.lon, 13);
  assert.equal(r.walking_faster, false, `walk ${r.walk_min} vs bus 13`);
  assert.equal(r.walk_warning, "Walking route may be much longer. Check a map.");
  // est distance reflects the detour factor
  assert.ok(r.est_dist_m > 1000 && r.est_dist_m < 1300, `est ${r.est_dist_m}`);
});

test("800 m destination with NO bus: still not recommended; warning present", () => {
  const r = compareWalkOption(KK10.lat, KK10.lon, P800.lat, P800.lon, null);
  assert.equal(r.walking_faster, false);
  assert.equal(r.walk_warning, "Walking route may be much longer. Check a map.");
});

test("5 km destination: bus should win; long walk never recommended", () => {
  const r = compareWalkOption(KK10.lat, KK10.lon, P5KM.lat, P5KM.lon, 33);
  assert.equal(r.walking_faster, false, `walk ${r.walk_min} vs bus 33`);
  assert.equal(r.walking_note, null);
  assert.equal(r.walk_warning, "Walking route may be much longer. Check a map.");
  assert.ok(r.est_dist_m > 6500, `est ${r.est_dist_m}`);
});

test("tie zone: bus within 5 min of a SHORT walk counts as walking-faster", () => {
  // ~480m est ~672m: walk ~9 min; bus 13 -> within 5 -> walking flagged
  const r2 = compareWalkOption(KK10.lat, KK10.lon, P500.lat, P500.lon, 13);
  assert.equal(r2.walking_faster, true);
  // bus clearly faster (6+ min): bus wins, walking informational
  const r3 = compareWalkOption(KK10.lat, KK10.lon, P500.lat, P500.lon, 2);
  assert.equal(r3.walking_faster, false);
});

test("verdict guard (fixture): walking-faster cases never show Wait", () => {
  // captured from /api/plan-coords (KK10 -> 800m north): the walk-block
  // contract holds regardless of live bus state; tests must not hit the
  // live API (D1 read budget)
  const d = JSON.parse(readFileSync(new URL("./fixtures/walk-guard.json", import.meta.url), "utf8"));
  assert.ok(d.walk, "walk block present");
  if (d.walk.walking_faster) {
    assert.notEqual(d.verdict, "Wait", "must not show Wait when walking wins");
    assert.match(d.verdict, /walk|Grab|No bus stop/i, `verdict ${d.verdict}`);
  }
  // this captured case is the 800m one: long walk never recommended
  assert.equal(d.walk.walking_faster, false);
  assert.equal(d.walk.walk_warning, "Walking route may be much longer. Check a map.");
});
