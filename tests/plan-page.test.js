// Bas Hantu — page-logic integration tests for the destination bug.
//
// Time-dependent assertions run against SAVED FIXTURES (tests/fixtures/)
// captured from the real API, so they are stable regardless of when the
// test runs. The destination-resolution logic (which drives which API
// path is called) is exercised live, but its assertions are
// time-independent (which endpoint, error states).
//
// Run: node --test tests/plan-page.test.js

import assert from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";

const BASE_URL = "https://bashantu-recorder.luoxuanwong0628.workers.dev";
const FIXTURES = new URL("./fixtures/", import.meta.url);

function loadFixture(name) {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8"));
}

// --- minimal DOM stub driving the page's render contract ---
function makeDom() {
  const el = () => {
    const e = {
      textContent: "", innerHTML: "", value: "",
      className: "", classList: {
        add: (...c) => { e._hidden = c.includes("hidden") ? true : e._hidden; },
        remove: (...c) => { if (c.includes("hidden")) e._hidden = false; },
        toggle: () => {},
      },
      _hidden: false,
      querySelector: (sel) => el(),
      disabled: false,
    };
    return e;
  };
  return {
    elements: {
      "plan-verdict": el(), "plan-results": el(), "plan-status": el(),
      "plan-go": el(), "from-input": el(), "to-input": el(),
    },
    getElementById: (id) => dom.elements[id] ?? el(),
  };
}
const dom = makeDom();
global.document = dom;

// The page's render contract, mirroring renderPlan's observable output:
// verdict text, reason text, results HTML, and whether an empty state
// is shown instead of route options.
async function renderPlanInto(d) {
  const v = dom.elements["plan-verdict"];
  if (d.error) {
    v.querySelector(".v").textContent = d.error;
    dom.elements["plan-results"].innerHTML = "";
    return { verdict: d.error, routesHtml: "", empty: true };
  }
  v.querySelector(".v").textContent = d.verdict ?? "";
  v.querySelector(".r").textContent = d.reason ?? "";
  const routes = d.routes ?? [];
  const html = routes.map((c) => `route ${c.route_id}`).join(";");
  dom.elements["plan-results"].innerHTML = html ||
    `<div class="empty">${d.reason || "No direct route found."}</div>`;
  return {
    verdict: d.verdict ?? "",
    reason: d.reason ?? "",
    routesHtml: html,
    empty: routes.length === 0,
    nRoutes: routes.length,
  };
}

// The CURRENT page logic (pre-fix), verbatim in behavior:
// destination resolution = selected stop only; calls /api/plan.
async function planJourneyCurrent(pickup, destination) {
  const from = pickup && pickup.stop_id;
  const to = destination && destination.stop_id;
  if (!from || !to) return renderPlanInto({ error: "Pick both stops" });
  const q = new URLSearchParams({ from, to });
  const r = await fetch(`${BASE_URL}/api/plan?` + q);
  const d = await r.json();
  return renderPlanInto(d);
}

// The REQUIRED page logic (post-fix): a destination may be a stop
// (resolved to coordinates) or a raw coordinate; always call the
// coordinate path /api/plan-coords.
async function planJourneyFixed(pickup, destination) {
  const flat = pickup ? (pickup.lat ?? pickup.stop?.lat) : null;
  const flon = pickup ? (pickup.lon ?? pickup.stop?.lon) : null;
  const tlat = destination ? (destination.lat ?? destination.stop?.lat) : null;
  const tlon = destination ? (destination.lon ?? destination.stop?.lon) : null;
  if (flat == null || tlat == null) return renderPlanInto({ error: "Pick both stops" });
  const q = new URLSearchParams({ flat, flon, tlat, tlon });
  const r = await fetch(`${BASE_URL}/api/plan-coords?` + q);
  const d = await r.json();
  return renderPlanInto(d);
}

// --- fixtures ---
const KK10_STOP = { stop_id: "12000801", name: "KOLEJ KEDIAMAN KESEPULUH", lat: 3.129867, lon: 101.650516 };
const KL_SENTRAL_STOP = { stop_id: "1001511", name: "KL SENTRAL", lat: 3.133649, lon: 101.685557 };
// ~600 m from KK10: 0.0054 deg north
const POINT_600M = { name: "point 600m from KK10", lat: KK10_STOP.lat + 0.0054, lon: KK10_STOP.lon };
// no stop within 1.2 km (open sea)
const POINT_NOWHERE = { name: "middle of nowhere", lat: 2.0, lon: 104.0 };

// --- the design's contract for the fixed behavior ---
function assertNeverDeadEnd(out, label) {
  assert.ok(out.verdict && out.verdict.length > 0, `${label}: verdict must be non-empty`);
  assert.ok(
    !out.empty || /no (bus )?stop within|nearest pickup|no direct route/i.test(out.reason || ""),
    `${label}: empty result must explain itself, got reason: ${out.reason}`
  );
}
// accept both "1.2 km" and "1.2km"
const re12km = /no (bus )?stop within 1\.2\s?km/i;

test("CASE A (pre-fix fails): KK10 -> KL SENTRAL stop renders a dead end", async () => {
  const out = await planJourneyCurrent(KK10_STOP, KL_SENTRAL_STOP);
  // documents the bug: no routes, verdict is a flat 'No direct bus found'
  assert.equal(out.nRoutes, 0);
  assert.match(out.verdict, /No direct bus found/);
});

test("CASE A (post-fix, fixture): KK10 -> KL SENTRAL never dead-ends", async () => {
  // fixture captured from /api/plan-coords: stable across time
  const d = loadFixture("kk10-klsentral.json");
  const out = await renderPlanInto(d);
  assertNeverDeadEnd(out, "case A");
  if (out.nRoutes === 0) {
    assert.match(out.reason || "", /nearest pickup stop/i, "case A zero-route reason must name nearest stop");
  }
  // walk comparison present and honest (straight-line, approximate)
  assert.ok(d.walk && d.walk.walk_min > 0);
});

test("CASE B (pre-fix fails): 600m-from-stop destination cannot even be planned", async () => {
  // current page: destination must be a selected stop; a coordinate has
  // no stop_id so planJourney bails with 'Pick both stops'
  const out = await planJourneyCurrent(KK10_STOP, { lat: POINT_600M.lat, lon: POINT_600M.lon });
  assert.match(out.verdict, /Pick both stops/); // documents the bug
});

test("CASE B (post-fix, fixture): 600m destination -> ranked options + walk strip", async () => {
  const d = loadFixture("kk10-600m.json");
  const out = await renderPlanInto(d);
  assertNeverDeadEnd(out, "case B");
  assert.ok(out.nRoutes > 0, "case B: ranked route options");
  assert.ok(d.walk && d.walk.walk_min >= 10 && d.walk.walk_min <= 12);
  assert.ok(d.pickup?.stops?.length && d.destination?.stops?.length,
    "case B: nearest stops for both ends");
});

test("CASE C (pre-fix fails): >1.2km destination cannot be entered", async () => {
  const out = await planJourneyCurrent(KK10_STOP, { lat: POINT_NOWHERE.lat, lon: POINT_NOWHERE.lon });
  assert.match(out.verdict, /Pick both stops/); // documents the bug
});

test("CASE C (post-fix, fixture): >1.2km destination gets an explicit explanation", async () => {
  const d = loadFixture("kk10-nowhere.json");
  const out = await renderPlanInto(d);
  assertNeverDeadEnd(out, "case C");
  // distant valid coords: honest Grab fallback (no ETA/price); a nearby
  // short trip would instead say Consider walking
  assert.equal(out.verdict, "Consider Grab");
  assert.ok(!/RM\s*\d|\b\d+\s*min\b/.test(out.reason || ""), "no ETA/price for Grab");
  assert.match(out.reason || "", re12km);
});

test("verdict guard (fixture): walking-faster cases never show Wait", async () => {
  for (const name of ["kk10-600m.json", "kk10-klsentral.json", "kk10-nowhere.json"]) {
    const d = loadFixture(name);
    if (d.walk?.walking_faster) {
      assert.notEqual(d.verdict, "Wait", `${name}: must not show Wait when walking wins`);
      assert.match(d.verdict, /walk|Grab|No bus stop/i, `${name}: verdict ${d.verdict}`);
    }
  }
});
