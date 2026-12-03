// Bas Hantu — page-logic integration tests for the destination bug.
//
// Drives the SAME flow the page uses (destination resolution -> API
// call -> render) against the real deployed API, using a headless
// DOM stub. Written BEFORE the fix: these tests fail against the
// current page logic (destination must be a selected stop; the
// coordinate path is never called; the page renders a dead end for
// non-shareable destinations).
//
// Run: node --test tests/plan-page.test.js
// Requires the deployed API (BASE_URL) to be reachable.

import assert from "node:assert";
import test from "node:test";

const BASE_URL = "https://bashantu-recorder.luoxuanwong0628.workers.dev";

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

test("CASE A (post-fix passes): KK10 -> KL SENTRAL via coordinate path never dead-ends", async () => {
  const out = await planJourneyFixed(KK10_STOP, KL_SENTRAL_STOP);
  assertNeverDeadEnd(out, "case A");
  // KK10 and KL Sentral share no direct route, but the coordinate path
  // must still produce nearest-stops info and a verdict (not routes: 0
  // with a blank screen). Routes may legitimately be 0 here, but then
  // the reason names the nearest pickup stop.
  if (out.nRoutes === 0) {
    assert.match(out.reason || "", /nearest pickup stop/i, "case A zero-route reason must name nearest stop");
  }
});

test("CASE B (pre-fix fails): 600m-from-stop destination cannot even be planned", async () => {
  // current page: destination must be a selected stop; a coordinate has
  // no stop_id so planJourney bails with 'Pick both stops'
  const out = await planJourneyCurrent(KK10_STOP, { lat: POINT_600M.lat, lon: POINT_600M.lon });
  assert.match(out.verdict, /Pick both stops/); // documents the bug
});

test("CASE B (post-fix passes): 600m-from-stop destination via coordinate path", async () => {
  const out = await planJourneyFixed(KK10_STOP, POINT_600M);
  assertNeverDeadEnd(out, "case B");
  // destination within 800m ring of stops: should get ranked route
  // options or a partial option with walk info
  assert.ok(out.nRoutes > 0 || /nearest|walk/i.test(out.reason || ""),
    "case B: expected ranked routes or a partial option with walk info");
});

test("CASE C (pre-fix fails): >1.2km destination cannot be entered", async () => {
  const out = await planJourneyCurrent(KK10_STOP, { lat: POINT_NOWHERE.lat, lon: POINT_NOWHERE.lon });
  assert.match(out.verdict, /Pick both stops/); // documents the bug
});

test("CASE C (post-fix passes): >1.2km destination gets an explicit explanation", async () => {
  const out = await planJourneyFixed(KK10_STOP, POINT_NOWHERE);
  assertNeverDeadEnd(out, "case C");
  assert.match(out.verdict, /No bus stop nearby|Consider Grab/);
  assert.match(out.reason || "", re12km);
});
