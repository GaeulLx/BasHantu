// Bas Hantu — featured-route generalisation tests.
// Required cases: short hop, pair that wraps the loop end, long way
// round, repeated stop, From == To, stop not on the route.
// Pure functions over real compact route data — time-independent.
import assert from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { loopRideSec, isLongWayRound, FEATURED_ROUTES } from "../src/featured.js";

const T815 = JSON.parse(readFileSync("snapshots/t815_compact.json", "utf8"));
const T789 = JSON.parse(readFileSync("snapshots/t789_compact.json", "utf8"));
// T789 pattern uses "seq"/"name"; offsets under "offs"
const T789_OFFS = T789.trips[0].offs;
const T789_STOPS = T789.pattern;

// --- 1. short hop: T789 LRT Universiti (#1) -> KD Pertama (#4) ---
test("short hop: T789 seq 1 -> 4 (2 min 26 s in data)", () => {
  const t = loopRideSec(T789_OFFS, 1, 4);
  assert.equal(t, 146); // 2 min 26 s from stop_times.txt
});

// --- 2. loop wrap: T789 Perpustakaan (#6) -> LRT Universiti (#1) ---
test("loop wrap: T789 seq 6 -> 1 rides to pattern end then to stop 1 (15 min 26 s)", () => {
  const t = loopRideSec(T789_OFFS, 6, 1);
  assert.equal(t, 926); // 15 min 26 s
});

// T815's signature case: KK10 (#14) -> Phileo (#1/#28) wraps to 35 min 41 s
test("T815 loop wrap: KK10 seq 14 -> Phileo seq 1 (35 min 41 s, matches #14->#28)", () => {
  const offs = T815.trips[0].offsets;
  const t = loopRideSec(offs, 14, 1);
  assert.equal(t, 2141); // 35 min 41 s — identical to the original #14->#28 figure
});

// --- 3. long way round: bus >> walk ---
test("long way round: T815 KK10 -> Phileo bus 2141s vs ~880m walk", () => {
  const walkSec = 880 / 1.25; // ~704 s straight-line at 4.5 km/h
  assert.equal(isLongWayRound(2141, walkSec), true); // >2x and >15 min longer
  // T789's short 146s hop vs a 400m walk: not long way round
  assert.equal(isLongWayRound(146, 400 / 1.25), false);
});

// --- 4. repeated stop: T789 stop 1001833 at seq 1 AND 22 ---
test("repeated stop: T789 LRT Universiti appears at seq 1 and 22; both resolve", () => {
  const names = T789_STOPS.filter((s) => s.stop_id === "1001833");
  assert.equal(names.length, 2);
  assert.equal(names[0].seq, 1);
  assert.equal(names[1].seq, 22);
  // riding from 21 -> 22 is a normal forward hop (no wrap)
  assert.ok(loopRideSec(T789_OFFS, 21, 22) > 0);
  // riding 22 -> 1 (same physical stop, next lap) wraps
  const t = loopRideSec(T789_OFFS, 22, 1);
  assert.equal(t, T789_OFFS[21] - T789_OFFS[21]); // to end (0 extra) => 0 wait... seq1==end
  // per implementation: toSeq===1 wrap yields end-start offset = full lap remainder
  assert.equal(t, 0); // seq 22 IS the loop end (same as seq 1)
});

// --- 5. From == To ---
test("From == To: ride is the full loop (T789 20 min)", () => {
  const t = loopRideSec(T789_OFFS, 4, 4);
  // wraps: to end then from start to seq 4
  const expected = (T789_OFFS[21] - T789_OFFS[3]) + T789_OFFS[3];
  assert.equal(t, expected); // = full loop time (1200 s)
  assert.equal(t, 1200);
});

// --- 6. stop not on the route: out-of-range sequences ---
test("off-route stop: out-of-range sequences return null", () => {
  assert.equal(loopRideSec(T789_OFFS, 0, 5), null);
  assert.equal(loopRideSec(T789_OFFS, 3, 99), null);
  assert.equal(loopRideSec(T789_OFFS, -1, 2), null);
});

// --- config sanity ---
test("featured config: both routes declared with correct ghost rules", () => {
  assert.equal(FEATURED_ROUTES.t815.ghostRule, "fixed-trip");
  assert.equal(FEATURED_ROUTES.t815.category, "rapid-bus-mrtfeeder");
  assert.equal(FEATURED_ROUTES.t815.liveRouteId, "T815");
  assert.equal(FEATURED_ROUTES.t789.ghostRule, "headway");
  assert.equal(FEATURED_ROUTES.t789.category, "rapid-bus-kl");
  assert.equal(FEATURED_ROUTES.t789.liveRouteId, "T7890");
  assert.equal(FEATURED_ROUTES.t789.chips.length, 3);
  // T789 has no fare profile (stays unverified)
  assert.equal(FEATURED_ROUTES.t789.fareProfile, null);
});

// --- chip ride times from the data (sanity report values) ---
test("chip pair ride times match the reported figures", () => {
  const t815offs = T815.trips[0].offsets;
  assert.equal(loopRideSec(t815offs, 14, 1), 2141); // KK10 -> Phileo 35m41s
  assert.equal(loopRideSec(t815offs, 1, 14), 1939); // Phileo -> KK10 32m19s
  assert.equal(loopRideSec(T789_OFFS, 1, 6), 274);  // LRT Univ -> Perpustakaan 4m34s
  assert.equal(loopRideSec(T789_OFFS, 1, 4), 146);  // LRT Univ -> KD Pertama 2m26s
  assert.equal(loopRideSec(T789_OFFS, 6, 1), 926);  // Perpustakaan -> LRT Univ 15m26s
});
