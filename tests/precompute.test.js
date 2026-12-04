// Bas Hantu — precompute layer tests.
// The cron computes the live layer once per minute; these tests pin
// its contracts: fixed-trip live projection (delay/near/next/age),
// gap-rule per-stop last-pass times (wrap-aware), classification for
// a boarding stop from a stored layer, and error resilience (bad JSON
// snapshots are skipped, precompute never throws for a missing row).
import assert from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  fixedTripLive,
  gapLiveLayer,
  classifyGapForStop,
  normalizeCfg,
} from "../src/precompute.js";

const T815 = JSON.parse(readFileSync("snapshots/t815_compact.json", "utf8"));
const T789 = JSON.parse(readFileSync("snapshots/t789_compact.json", "utf8"));

// ---------- fixed-trip live layer (T815) ----------

/**
 * Bus timestamp with Malaysia time-of-day `secOfDayTarget`, made recent
 * by adjusting the trip's start_sec instead of the clock: we synthesize
 * a config whose trip start puts the scheduled pass at the stop exactly
 * now, so an on-time sighting is simply (now - ageSec).
 * Returns { cfg, busTs } for a one-sighting test.
 */
function synthOnTime(baseCfg, stopIdx, delaySec, ageSec, nowSec) {
  const stops = baseCfg.stops;
  const trip = baseCfg.trips[0];
  const d = new Date((nowSec + 8 * 3600) * 1000);
  const nowSecOfDay = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  const cfg = {
    ...baseCfg,
    trips: baseCfg.trips.map((t, i) =>
      i === 0
        ? { ...t, start_sec: nowSecOfDay - t.offsets[stopIdx] - delaySec }
        : t
    ),
  };
  const busTs = nowSec - ageSec;
  return { cfg, busTs };
}

test("fixedTripLive: sighting at a stop yields Detected with near/next/age", () => {
  const baseCfg = normalizeCfg(T815);
  const stops = baseCfg.stops;
  const stopIdx = 13; // 0-based; KK10 is seq 14
  const trip = baseCfg.trips[0];
  const nowSec = Math.floor(Date.now() / 1000);
  const { cfg, busTs } = synthOnTime(baseCfg, stopIdx, 0, 20, nowSec);
  const v = ["V1", trip.trip_id, "T815", stops[stopIdx].lat, stops[stopIdx].lon, busTs];
  const live = fixedTripLive(cfg, [v], nowSec, true);
  const rec = live[trip.trip_id];
  assert.ok(rec, "trip seen");
  assert.equal(rec.status, "Detected"); // on time
  assert.equal(rec.seq, stopIdx + 1);
  assert.equal(rec.near, stops[stopIdx].name);
  assert.equal(rec.next, stops[(stopIdx + 1) % stops.length].name);
  assert.ok(Math.abs(rec.age - 20) <= 1);
  assert.ok(Math.abs(rec.delay_sec) < 90, `delay near zero, got ${rec.delay_sec}`);
});

test("fixedTripLive: late bus is Delayed; stale sighting (>5 min) dropped", () => {
  const baseCfg = normalizeCfg(T815);
  const trip = baseCfg.trips[0];
  const stopIdx = 5;
  const stop = baseCfg.stops[stopIdx];
  const nowSec = Math.floor(Date.now() / 1000);
  // 540 s late: shift the trip start EARLIER so the bus's current
  // position reads as behind schedule by 9 minutes
  const { cfg, busTs } = synthOnTime(baseCfg, stopIdx, 540, 15, nowSec);
  const v = ["V2", trip.trip_id, "T815", stop.lat, stop.lon, busTs];
  const live = fixedTripLive(cfg, [v], nowSec, true);
  assert.equal(live[trip.trip_id].status, "Delayed");
  assert.ok(live[trip.trip_id].delay_sec > 300, "delay past 5 min");

  const stale = ["V3", trip.trip_id, "T815", stop.lat, stop.lon, nowSec - 400];
  const live2 = fixedTripLive(baseCfg, [stale], nowSec, true);
  assert.equal(live2[trip.trip_id], undefined, "stale sighting dropped");
});

test("fixedTripLive: no recent recorder data -> Insufficient data per sighting", () => {
  const cfg = normalizeCfg(T815);
  const trip = cfg.trips[0];
  const stop = cfg.stops[2];
  const nowSec = Math.floor(Date.now() / 1000);
  const v = ["V4", trip.trip_id, "T815", stop.lat, stop.lon, nowSec - 30];
  const live = fixedTripLive(cfg, [v], nowSec, false);
  assert.equal(live[trip.trip_id].status, "Insufficient data");
});

// ---------- gap live layer (T789) ----------

/** Build a fake snapshot series with a bus moving forward one stop per poll. */
function makeSnapshots(cfg, startIdx, n, routeId) {
  const snaps = [];
  const stops = cfg.stops;
  let t = Math.floor(Date.now() / 1000) - n * 60;
  for (let i = 0; i < n; i++) {
    const idx = (startIdx + i) % stops.length;
    snaps.push({
      poll_ts: t,
      vehicles: [[`B${i % 2}`, `TRIP${i}`, routeId, stops[idx].lat, stops[idx].lon, t]],
    });
    t += 60;
  }
  return snaps;
}

test("gapLiveLayer: last_pass recorded for stops the bus crossed", () => {
  const cfg = normalizeCfg(T789);
  const routeId = "T7890";
  const nowSec = Math.floor(Date.now() / 1000);
  // bus observed at idx 1, then advances to idx 5 over consecutive polls:
  // pass events fire for the stops crossed BETWEEN sightings (2..5);
  // idx 1 itself was the starting observation, so stops 0..1 get passes
  // only from earlier history (none here) — assert 2..5
  const snaps = makeSnapshots(cfg, 1, 5, routeId);
  const shifted = snaps.map((s, i) => ({
    poll_ts: nowSec - (5 - i) * 60,
    vehicles: s.vehicles.map((v) => { v[5] = nowSec - (5 - i) * 60; return v; }),
  }));
  const layer = gapLiveLayer(cfg, shifted, nowSec, true);
  for (let k = 2; k <= 5; k++) {
    const sid = String(cfg.stops[k].stop_id);
    assert.ok(layer.last_pass[sid] != null, `stop ${cfg.stops[k].name} has a pass`);
  }
  assert.ok(layer.recorder_fresh, "recorder fresh");
  assert.ok(layer.observed_now >= 1, "at least one live bus observed");
});

test("gapLiveLayer: wrap counts as passing stop 0 again (new lap)", () => {
  const cfg = normalizeCfg(T789);
  const n = cfg.stops.length;
  const routeId = "T7890";
  const nowSec = Math.floor(Date.now() / 1000);
  // bus at stop n-2, then wraps past stop 0 to stop 1 next poll: the
  // wrap crossing passes every stop from n-2 forward, including 0
  const stops = cfg.stops;
  const snaps = [
    { poll_ts: nowSec - 120, vehicles: [["BX", "T1", routeId, stops[n - 2].lat, stops[n - 2].lon, nowSec - 120]] },
    { poll_ts: nowSec - 60, vehicles: [["BX", "T1", routeId, stops[1].lat, stops[1].lon, nowSec - 60]] },
  ];
  const layer = gapLiveLayer(cfg, snaps, nowSec, true);
  const sid0 = String(stops[0].stop_id);
  assert.ok(layer.last_pass[sid0] != null, "wrap crossing counts as passing stop 0");
  // T789 LRT Universiti appears at seq 1 AND 22 — same physical stop:
  // its pass time is shared across pattern occurrences
  const dup = stops.filter((s) => String(s.stop_id) === "1001833");
  assert.equal(dup.length, 2, "fixture: LRT Universiti repeated in pattern");
});

test("gapLiveLayer: malformed snapshot JSON skipped without throwing", () => {
  const cfg = normalizeCfg(T789);
  const nowSec = Math.floor(Date.now() / 1000);
  const snaps = [
    { poll_ts: nowSec - 120, vehicles: "not-json{" },
    { poll_ts: nowSec - 60, vehicles: [] },
  ];
  const layer = gapLiveLayer(cfg, snaps, nowSec, false);
  assert.equal(layer.observed_now, 0);
  assert.equal(layer.recorder_fresh, false);
});

// ---------- classification from a stored layer ----------

test("classifyGapForStop: Detected within headway, Delayed beyond, null -> Not detected", () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const sid = "1001833";
  const layer = { last_pass: { [sid]: nowSec - 8 * 60 }, recorder_fresh: true };
  assert.equal(classifyGapForStop(layer, sid, nowSec).status, "Detected");
  const layer2 = { last_pass: { [sid]: nowSec - 22 * 60 }, recorder_fresh: true };
  assert.equal(classifyGapForStop(layer2, sid, nowSec).status, "Delayed");
  const layer3 = { last_pass: {}, recorder_fresh: true };
  assert.equal(classifyGapForStop(layer3, sid, nowSec).status, "Not detected");
  const layer4 = { last_pass: { [sid]: nowSec - 60 }, recorder_fresh: false };
  assert.equal(classifyGapForStop(layer4, sid, nowSec).status, "Insufficient data");
});

test("classifyGapForStop: missing row falls back to Insufficient data", () => {
  const nowSec = Math.floor(Date.now() / 1000);
  assert.equal(classifyGapForStop(null, "any", nowSec).status, "Insufficient data");
});
