// Bas Hantu — place-search tests over the bundled dataset.
// Required cases: 'KL Sentral', 'Pavilion', 'Perpustakaan UM', a typo,
// a BM alias, and a no-results case. Pure functions — time-independent.
import assert from "node:assert";
import test from "node:test";
import { searchPlaces } from "../src/places.js";

test("'KL Sentral' finds the station", () => {
  const r = searchPlaces("KL Sentral");
  assert.ok(r.length >= 1);
  assert.match(r[0].name, /KL Sentral/);
  // coordinates match OSM's KJ15 KL Sentral node (verified in build)
  assert.ok(Math.abs(r[0].lat - 3.134111) < 0.001);
  assert.ok(Math.abs(r[0].lon - 101.686515) < 0.001);
});

test("'Pavilion' finds the mall, best match first", () => {
  const r = searchPlaces("Pavilion");
  assert.ok(r.length >= 1);
  assert.equal(r[0].name, "Pavilion Kuala Lumpur");
  // verified in build against known Bukit Bintang location
  assert.ok(Math.abs(r[0].lat - 3.149116) < 0.001);
});

test("'Perpustakaan UM' finds the library (GTFS-verified coordinate)", () => {
  const r = searchPlaces("Perpustakaan UM");
  assert.ok(r.length >= 1);
  assert.equal(r[0].name, "Perpustakaan UM");
  // exact stops.txt coordinate for stop 12000797
  assert.ok(Math.abs(r[0].lat - 3.12112) < 0.0001);
  assert.ok(Math.abs(r[0].lon - 101.65358) < 0.0001);
});

test("typo still matches: 'Pavillion' (double L) finds Pavilion", () => {
  const r = searchPlaces("Pavillion");
  assert.ok(r.length >= 1, "expected fuzzy match for typo");
  assert.match(r[0].name, /Pavilion/);
});

test("BM alias 'Stesen KL Sentral' finds the station", () => {
  const r = searchPlaces("Stesen KL Sentral");
  assert.ok(r.length >= 1);
  assert.match(r[0].name, /KL Sentral/);
});

test("no-results returns empty (not an error)", () => {
  const r = searchPlaces("Zzzqxv NotAPlace");
  assert.equal(r.length, 0);
});

test("multi-token AND: 'Sunway Pyramid' hits the mall, not just any Sunway", () => {
  const r = searchPlaces("Sunway Pyramid");
  assert.ok(r.length >= 1);
  assert.equal(r[0].name, "Sunway Pyramid");
});

test("short queries (<2 chars) return empty", () => {
  assert.equal(searchPlaces("P").length, 0);
  assert.equal(searchPlaces("").length, 0);
});
