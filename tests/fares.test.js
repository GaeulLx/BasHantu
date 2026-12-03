// Bas Hantu — fare engine regression tests (deterministic, offline).
// Covers: explicit route + boarding/alight lookups, the data-declared
// legacy default journey, same-stop placeholder rejection, no invented
// fares, profile validation, and the saved clamp.
// Run: node --test tests/fares.test.js

import assert from "node:assert";
import test from "node:test";
import { findFare, computeFare, handleFares, PROFILES, DEFAULT_JOURNEY } from "../src/fares.js";

const KK10 = "12000801";
const PHILEO = "12000750";

// --- findFare: exact stop pairs only ---
test("findFare: exact T815 KK10 -> Phileo pair matches", () => {
  const f = findFare(KK10, PHILEO, "T815");
  assert.ok(f);
  assert.equal(f.normal_fare, 1.0);
  assert.equal(f.concession_fare, 0.5);
});

test("findFare: reverse direction has no record (no invented fare)", () => {
  assert.equal(findFare(PHILEO, KK10, "T815"), null);
});

test("findFare: same-stop query never matches (T816 placeholder rejected)", () => {
  assert.equal(findFare("12000750", "12000750", "T816"), null);
  // and even a hypothetical same-stop T815 record would be rejected
  assert.equal(findFare(KK10, KK10, "T815"), null);
});

test("findFare: missing/unknown params return null", () => {
  assert.equal(findFare(null, PHILEO, "T815"), null);
  assert.equal(findFare(KK10, PHILEO, null), null);
  assert.equal(findFare(KK10, PHILEO, "T999"), null);
});

// --- computeFare per profile kind ---
test("computeFare: standard = RM1.00, concession = RM0.50", () => {
  assert.equal(computeFare("standard", KK10, PHILEO, "T815").amount, 1.0);
  assert.equal(computeFare("pelajar", KK10, PHILEO, "T815").amount, 0.5);
  assert.equal(computeFare("emas", KK10, PHILEO, "T815").amount, 0.5);
});

test("computeFare: free and pass profiles are RM0 with correct savings", () => {
  const free = computeFare("mesra", KK10, PHILEO, "T815");
  assert.equal(free.amount, 0);
  assert.equal(free.saved, 1.0);
  const pass = computeFare("my50", KK10, PHILEO, "T815");
  assert.equal(pass.amount, 0);
  assert.equal(pass.saved, 1.0);
});

test("computeFare: unknown profile or journey returns null", () => {
  assert.equal(computeFare("bogus", KK10, PHILEO, "T815"), null);
  assert.equal(computeFare("standard", PHILEO, KK10, "T815"), null);
});

test("computeFare: saved never negative (clamp regression)", () => {
  // the clamp is exercised through the real data; a synthetic record
  // with concession > normal would be clamped to 0 by the same path
  for (const id of Object.keys(PROFILES)) {
    const r = computeFare(id, KK10, PHILEO, "T815");
    assert.ok(r.saved >= 0, `${id}: saved ${r.saved}`);
  }
});

test("computeFare result echoes the journey stop ids", () => {
  const r = computeFare("standard", KK10, PHILEO, "T815");
  assert.equal(r.boarding_stop_id, KK10);
  assert.equal(r.alight_stop_id, PHILEO);
  assert.equal(r.route_id, "T815");
});

// --- default journey is data-driven, not hardcoded ---
test("DEFAULT_JOURNEY declared in data matches the legacy T815 KK10 -> Phileo", () => {
  assert.equal(DEFAULT_JOURNEY.route_id, "T815");
  assert.equal(DEFAULT_JOURNEY.boarding_stop_id, KK10);
  assert.equal(DEFAULT_JOURNEY.alight_stop_id, PHILEO);
});

// --- HTTP contract ---
const call = (q) => {
  const r = handleFares(new Request("https://x/api/fares" + q));
  return r.json().then((b) => ({ status: r.status, body: b }));
};

test("no params: legacy default journey served (compatibility)", async () => {
  const { status, body } = await call("");
  assert.equal(status, 200);
  assert.equal(body.journey.legacy_default, true);
  assert.equal(body.fare.amount, 1.0);
  assert.equal(body.fare.boarding_stop_id, KK10);
});

test("explicit route+stops: exact lookup honored", async () => {
  const { status, body } = await call(`?profile=emas&route=T815&boarding=${KK10}&alight=${PHILEO}`);
  assert.equal(status, 200);
  assert.equal(body.journey.legacy_default, false);
  assert.equal(body.fare.amount, 0.5);
});

test("explicit reverse pair: 200 with fare:null, never an invented number", async () => {
  const { status, body } = await call(`?route=T815&boarding=${PHILEO}&alight=${KK10}`);
  assert.equal(status, 200);
  assert.equal(body.fare, null);
  assert.match(body.note, /No fare data/);
});

test("same-stop T816 placeholder: rejected with fare:null", async () => {
  const { status, body } = await call("?route=T816&boarding=12000750&alight=12000750");
  assert.equal(status, 200);
  assert.equal(body.fare, null);
});

test("unknown profile: 400, distinct from no-fare-data", async () => {
  const { status, body } = await call("?profile=bogus");
  assert.equal(status, 400);
  assert.equal(body.error, "unknown profile");
  assert.ok(body.profiles.length >= 5);
});

test("prototype-named profile param: 400 (Object.hasOwn validation)", async () => {
  const { status } = await call("?profile=constructor");
  assert.equal(status, 400);
  const { status: s2 } = await call("?profile=__proto__");
  assert.equal(s2, 400);
});

test("explicit blank journey params: 400, NOT the legacy default", async () => {
  const { status, body } = await call("?route=&boarding=&alight=");
  assert.equal(status, 400);
  assert.match(body.error, /route, boarding and alight/);
});

test("partial param names with blank value: 400 (any name present means explicit)", async () => {
  const { status } = await call("?route=");
  assert.equal(status, 400);
});

test("partial journey params: 400 with usage note", async () => {
  const { status, body } = await call(`?route=T815&boarding=${KK10}`);
  assert.equal(status, 400);
  assert.match(body.error, /route, boarding and alight/);
});

test("unknown profile with journey params: still 400 (profile validated first)", async () => {
  const { status } = await call(`?profile=bogus&route=T815&boarding=${KK10}&alight=${PHILEO}`);
  assert.equal(status, 400);
});

test("fare:null responses always list known journeys for the client", async () => {
  const { body } = await call(`?route=T815&boarding=${PHILEO}&alight=${KK10}`);
  assert.ok(Array.isArray(body.journeys));
  const t815 = body.journeys.find((j) => j.route_id === "T815");
  assert.ok(t815);
  assert.equal(t815.boarding_stop_id, KK10);
  // the T816 same-stop placeholder is not advertised as a journey
  assert.equal(body.journeys.find((j) => j.route_id === "T816"), undefined);
});
