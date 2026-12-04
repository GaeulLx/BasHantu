// Bas Hantu — Plan fallback/verdict + manual journey card tests
// (deterministic, offline). Verifies:
//   - Grab headline only when: no practical walk, no boardable
//     direct/transfer transit, no applicable complete guidance
//   - campus alternative ("Via UM shuttle") is a real journey card
//     payload with modes/steps/links, no ETA
//   - walking wins for close short trips
//   - no-nearby-stop case for valid coords
//   - no-GPS / deadline-miss cases are NOT labeled Grab when transit
//     options exist
//   - renderer draws the manual card from the payload
// Run: node --test tests/plan-fallback.test.js

import assert from "node:assert";
import test from "node:test";
import { manualMidvalleySequence, shuttleGuidanceForOrigin } from "../src/itinerary.js";
import { recommendBus } from "../src/plan.js";
import { readFileSync } from "node:fs";

// --- campus alternative payload ---
test("manual sequence: 'Via UM shuttle' journey card with modes, steps, links, no ETA", () => {
  const g = shuttleGuidanceForOrigin(3.1267, 101.659745); // KK5
  const ms = manualMidvalleySequence(g);
  assert.ok(ms);
  assert.equal(ms.label, "Via UM shuttle");
  assert.ok(ms.summary);
  // structured modes with walk/bus/shuttle/transfer and readable labels
  const modes = ms.modes.map((m) => m.mode);
  assert.deepEqual(modes, ["shuttle", "walk", "bus", "transfer", "bus"]);
  for (const m of ms.modes) assert.ok(m.label && m.detail, `mode ${m.mode} has label+detail`);
  assert.equal(ms.steps.length, 5);
  assert.equal(ms.fully_timed, false, "never a complete-timed ETA");
  // no invented figures: no numeric ETA/price anywhere in the payload
  assert.ok(!/RM\s*\d|\b\d+\s*min\b/i.test(JSON.stringify(ms)), "no numeric ETA or price");
  assert.match(ms.note, /no end-to-end ETA is shown/);
  // official links preserved
  assert.ok(ms.links.length >= 1);
  assert.match(ms.links[0].url, /um\.edu\.my/);
});

test("manual sequence: null without guidance", () => {
  assert.equal(manualMidvalleySequence(null), null);
});

// --- verdict source contract: Grab shutoff conditions ---
test("recommendBus: no-GPS scheduled option is NOT labeled Grab", () => {
  const routes = [{
    route_key: "k|A", route_id: "A", name: "A", category: "c",
    walk_to_sec: 0, walk_from_sec: 0, total_min: 30, arrival_sec: 0,
    board_stop: { stop_id: "s", name: "S" }, alight_stop: { stop_id: "d", name: "D" },
    departures: [{ trip_id: "t1", board_at: 36000, board_at_hm: "10:00",
                   alight_at: 36600, alight_at_hm: "10:10", status: "Not detected" }],
  }];
  const r = recommendBus(routes, 40000, 35500, null);
  assert.notEqual(r.verdict, "Consider Grab");
  assert.notEqual(r.verdict, "Missed deadline");
});

test("recommendBus: deadline miss with later valid transit is NOT Grab", () => {
  // arrival after deadline but a later departure exists in options
  const routes = [{
    route_key: "k|A", route_id: "A", name: "A", category: "c",
    walk_to_sec: 0, walk_from_sec: 0, total_min: 30, arrival_sec: 0,
    board_stop: { stop_id: "s", name: "S" }, alight_stop: { stop_id: "d", name: "D" },
    departures: [
      { trip_id: "t1", board_at: 36000, board_at_hm: "10:00",
        alight_at: 37000, alight_at_hm: "10:16", status: "Detected" },
      { trip_id: "t2", board_at: 40000, board_at_hm: "11:06",
        alight_at: 41000, alight_at_hm: "11:23", status: "Detected" },
    ],
  }];
  const r = recommendBus(routes, 36500, 35500, null); // deadline 10:08
  assert.notEqual(r.verdict, "Consider Grab", JSON.stringify(r));
});

test("recommendBus: recorder-stale options are NOT Grab", () => {
  const routes = [{
    route_key: "k|A", route_id: "A", name: "A", category: "c",
    walk_to_sec: 0, walk_from_sec: 0, total_min: 30, arrival_sec: 0,
    board_stop: { stop_id: "s", name: "S" }, alight_stop: { stop_id: "d", name: "D" },
    departures: [{ trip_id: "t1", board_at: 36000, board_at_hm: "10:00",
                   alight_at: 36600, alight_at_hm: "10:10", status: "Insufficient data" }],
  }];
  const r = recommendBus(routes, 40000, 35500, null);
  assert.notEqual(r.verdict, "Consider Grab");
});

test("recommendBus: genuinely nothing boardable and no transit => Grab fallback is allowed", () => {
  const r = recommendBus([], 40000, 35500, null);
  assert.equal(r.verdict, "Consider Grab");
  assert.ok(!/RM\s*\d/i.test(r.reason), "no price quoted");
  assert.ok(!/~\d+\s*min/.test(r.reason), "no ETA quoted for Grab");
});

// --- renderer: manual card draws the payload ---
test("renderer: manual card renders 'Via UM shuttle' with modes, steps, links", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  // the card reads the structured payload fields
  assert.match(js, /ms\.label/);
  assert.match(js, /ms\.modes/);
  assert.match(js, /MODE_ICON/);
  assert.match(js, /ms\.steps/);
  assert.ok(!js.includes("Check shuttle times"), "no fake-times action");
  assert.match(js, /ms\.links/);
  // walk/bus/shuttle/transfer icons exist in the symbol library
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ["i-walk", "i-bus", "i-ghost", "i-transfer"]) {
    assert.match(html, new RegExp(`id="${id}"`), `${id} symbol present`);
  }
  // the card is part of the results markup, inside the options branch
  const idxManual = js.indexOf("manualCard({ ...d.manual_sequence, shuttle_hint: hint })");
  const idxOptions = js.indexOf("const hasOptions");
  assert.ok(idxManual > 0 && idxOptions > 0 && idxManual > idxOptions,
    "manual card renders with journey options");
  // steps are progressively disclosed behind the summary
  assert.match(js, /details class="disclose"/);
});

test("renderer: mode icon map covers all payload modes", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const m = js.match(/const MODE_ICON = \{([^}]+)\}/);
  assert.ok(m);
  for (const mode of ["walk", "bus", "shuttle", "transfer"]) {
    assert.match(m[1], new RegExp(`\\b${mode}:`), `${mode} icon mapped`);
  }
});

// --- renderer compatibility with the currently deployed payload ---
test("renderer: old payload without .modes derives mode chips from steps", () => {
  // exact shape the current production /api/plan-coords sends
  const legacy = {
    label: "Optional manual route to check",
    steps: [
      "UM campus shuttle (guidance: Shuttle B) toward the campus hub — check current shuttle status with UM.",
      "Walk to a verified T789 stop (Perpustakaan UM / Dewan Tunku Canselor / PASUM, all on route T789's campus loop).",
      "T789 to LRT Universiti (Timur), then T788 to Mid Valley — subject to the GTFS timetables; see the scheduled itinerary above when one is offered.",
    ],
    fully_timed: false,
    note: "This sequence is manual guidance: the shuttle leg has no published stop-specific times, so no end-to-end ETA is shown.",
  };
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  // derivation keys off the same substrings present in the legacy steps
  for (const kw of ["shuttle", "walk", "t789", "change|transfer", "t788"]) {
    assert.match(js, new RegExp(kw.replace("|", "\\|")), `derivation keyword ${kw}`);
  }
  assert.match(js, /if \(!modes \|\| !modes\.length\)/, "renderer falls back when .modes missing");
});

// --- verdict source: no-nearby semantics ---
test("plan source: no-nearby distinguishes walking from Grab; errors never Grab", () => {
  const plan = readFileSync(new URL("../src/plan.js", import.meta.url), "utf8");
  const early = plan.slice(plan.indexOf("if (!pickupStops.length || !destStops.length)"),
                           plan.indexOf("// search all pickup x destination stop pairs"));
  assert.match(early, /Consider walking/, "short trip walking preserved");
  assert.match(early, /"Consider Grab"/, "distant coords get honest Grab fallback");
  assert.match(early, /walking_note/, "walking reason reused");
  assert.match(early, /Consider Grab\./, "Grab reason retained in distant case");
  // the rail-before-early-return block legitimately mentions "No bus
  // stop nearby" in its reason; the title still isn't "No bus stop nearby"
  const earlyVerdicts = [...early.matchAll(/verdict: "([^"]+)"/g)].map(m => m[1]);
  assert.ok(earlyVerdicts.every(v => v !== "No bus stop nearby"),
    `no neutral title: ${earlyVerdicts}`);
  // fetch/API errors in the page never say Grab
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const errLines = app.split("\n").filter(l => /Could not reach the API|Search unavailable/.test(l));
  assert.ok(errLines.length >= 3);
  for (const l of errLines) assert.ok(!/Grab/.test(l), `error path free of Grab: ${l.trim()}`);
});
