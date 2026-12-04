// Bas Hantu — Plan rail fallback tests (deterministic, offline).
// Source data: official Prasarana Rapid Rail static GTFS
// (https://api.data.gov.my/gtfs-static/prasarana?category=rapid-rail-kl),
// embedded verbatim in src/rail-data.json. Verified membership:
//   TRX (KG20) + Phileo Damansara (KG12) = Kajang Line
//   KL Sentral (KJ15) + Pasar Seni (KJ14) = Kelana Jaya Line
// Covers: both examples in both orders, interchange stations, unrelated
// points, renderer output, and Grab suppression.
// Run: node --test tests/rail-fallback.test.js

import assert from "node:assert";
import test from "node:test";
import { railSuggestion, railStopsNear, RAIL_LINES } from "../src/rail.js";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// official GTFS coordinates for the examples
const TRX = { flat: 3.142403, flon: 101.720156 };       // KG20 Kajang line
const PHILEO = { flat: 3.129864, flon: 101.642471 };    // KG12 Kajang line
const KL_SENTRAL = { flat: 3.133649, flon: 101.685557 };// KJ15 + MR1
const PASAR_SENI = { flat: 3.142439, flon: 101.69531 }; // KJ14 + KG16

test("both examples: TRX → Phileo via Kajang Line, both orders", () => {
  for (const [a, b, fromName, toName] of [
    [TRX, PHILEO, "TUN RAZAK EXCHANGE", "PHILEO DAMANSARA"],
    [PHILEO, TRX, "PHILEO DAMANSARA", "TUN RAZAK EXCHANGE"],
  ]) {
    const r = railSuggestion({ flat: a.flat, flon: a.flon, tlat: b.flat, tlon: b.flon });
    assert.ok(r, "suggestion present");
    assert.equal(r.line.name, "Kajang Line");
    assert.equal(r.line.short, "KGL");
    assert.equal(r.boarding.name, fromName);
    assert.equal(r.alight.name, toName);
    assert.ok(r.boarding.walk_min >= 1);
    assert.match(r.note, /no rail fares or times/);
  }
});

test("both examples: KL Sentral → Pasar Seni via Kelana Jaya Line, both orders", () => {
  for (const [a, b, fromName, toName] of [
    [KL_SENTRAL, PASAR_SENI, "KL SENTRAL - REDONE", "PASAR SENI"],
    [PASAR_SENI, KL_SENTRAL, "PASAR SENI", "KL SENTRAL - REDONE"],
  ]) {
    const r = railSuggestion({ flat: a.flat, flon: a.flon, tlat: b.flat, tlon: b.flon });
    assert.ok(r, "suggestion present");
    assert.equal(r.line.name, "Kelana Jaya Line");
    assert.equal(r.line.short, "KJL");
    assert.equal(r.boarding.name, fromName);
    assert.equal(r.alight.name, toName);
  }
});

test("interchange stations resolve on every line they serve", () => {
  // Titiwangsa serves AG + PH + PYL + MR
  const stops = railStopsNear(3.172876, 101.695705); // LRT Titiwangsa area
  const lines = new Set(stops.map((s) => s.lineId));
  assert.ok(lines.has("AG") && lines.has("PH") && lines.has("PYL") && lines.has("MR"),
    `Titiwangsa lines: ${[...lines].join(",")}`);
  // Masjid Jamek serves AG + KJ + PH
  const mj = railStopsNear(3.1495093326694, 101.69651785383);
  const mjLines = new Set(mj.map((s) => s.lineId));
  assert.ok(mjLines.has("KJ") && mjLines.has("AG"), "Masjid Jamek KJ+AG");
});

test("unrelated points: no rail suggestion, no invention", () => {
  // KK5 area to the middle of nowhere
  assert.equal(railSuggestion({ flat: 3.1267, flon: 101.659745, tlat: 2.0, tlon: 104.0 }), null);
  // both points far from any rail station
  assert.equal(railSuggestion({ flat: 2.0, flon: 104.0, tlat: 2.1, tlon: 104.1 }), null);
  // invalid coords
  assert.equal(railSuggestion({ flat: NaN, flon: 101.7, tlat: 3.1, tlon: 101.7 }), null);
});

test("same station both ends: not a rail journey", () => {
  // TRX to TRX: direct() branch returns null
  assert.equal(railSuggestion({ flat: TRX.flat, flon: TRX.flon, tlat: TRX.flat + 0.0001, tlon: TRX.flon }), null);
});

test("verified line list: 8 official lines present", () => {
  const ids = RAIL_LINES.map((l) => l.id).sort();
  assert.deepEqual(ids, ["AG", "BRT", "KGL", "KJ", "MR", "PH", "PYL", "SA"].sort());
  const kj = RAIL_LINES.find((l) => l.id === "KGL");
  assert.equal(kj.name, "Kajang Line");
  assert.equal(kj.category, "MRT");
});

// --- renderer contract ---
test("renderer: rail card names line + stations, suppresses Grab", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(js, /railCard\(d\.rail/);
  assert.match(js, /i-rail/);
  assert.match(html, /id="i-rail"/);
  assert.match(js, /d\.rail \? railCard/);
  // no-route card's Grab check keys on the explicit verdict, so
  // "Rail available" never shows Grab
  const noRouteGrab = js.match(/const grabApplies = ([^;]+);/)[1];
  assert.equal(noRouteGrab.includes("Rail"), false);
});

// --- user flow: autocomplete selection -> planJourney (not raw coords) ---
test("autocomplete: official rail stations selectable with exact aliases", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  // each example station is a local suggestion with aliases matching the
  // official feed names/ids
  for (const [q, expect] of [
    ["TRX", "MRT Tun Razak Exchange (TRX)"],
    ["Phileo", "MRT Phileo Damansara"],
    ["Pasar Seni", "Pasar Seni (MRT/LRT)"],
    ["KL Sentral", "KL Sentral (rail)"],
  ]) {
    const re = new RegExp(`name: "${expect.replace(/[()()/]/g, "\\$&")}"`);
    assert.match(js, re, `suggestion for ${q}`);
  }
  // aliases cover the names users type
  for (const alias of ["trx", "tun razak exchange", "phileo", "pasar seni", "kl sentral", "sentral"]) {
    assert.match(js, new RegExp(`"${alias}"`), `alias ${alias}`);
  }
  // selecting a suggestion feeds planFrom/planTo with lat/lon, which
  // planJourney passes to /api/plan-coords — the rail lookup runs there
  assert.match(js, /planFrom = v;/);
  assert.match(js, /planTo = v;/);
});

test("plan source: rail lookup runs before the no-nearby-bus-stop early return", () => {
  const plan = readFileSync(new URL("../src/plan.js", import.meta.url), "utf8");
  const railIdx = plan.indexOf("railSuggestion({ flat, flon, tlat, tlon })");
  const earlyIdx = plan.indexOf("if (!pickupStops.length || !destStops.length)");
  assert.ok(railIdx > 0 && earlyIdx > railIdx, "rail computed before early return");
  // early-return rail response present (no nearby bus stops but rail known)
  assert.match(plan, /No bus stop nearby, but/);
  // unreachable duplicate branch removed
  assert.equal((plan.match(/} else if \(rail\) \{/g) || []).length, 1);
});

test("plan flow: rail suggestion suppresses Grab and shows no no-route card", () => {
  // simulate renderPlan with a Rail available payload (as the flow returns)
  const d = {
    verdict: "Rail available",
    reason: "No direct bus found, but Kajang Line connects TUN RAZAK EXCHANGE and PHILEO DAMANSARA.",
    rail: {
      line: { id: "KGL", name: "Kajang Line", short: "KGL", category: "MRT" },
      boarding: { station_id: "KG20", name: "TUN RAZAK EXCHANGE", walk_min: 3 },
      alight: { station_id: "KG12", name: "PHILEO DAMANSARA", walk_min: 4 },
      note: "Both stations are on this line — check current rail operating times with the operator; BasHantu shows no rail fares or times.",
    },
    pickup: { stops: [{ stop_id: "a", name: "A", dist_m: 1, walk_min: 1 }] },
    destination: { stops: [{ stop_id: "b", name: "B", dist_m: 1, walk_min: 1 }] },
    routes: [], itineraries: [], manual_sequence: null, shuttle_guidance: [],
    walk: { walking_faster: false, walk_min: 40, walk_dist_m: 3000 },
  };
  // feed through the vm sandbox like other renderer tests
  const html = renderViaSandbox(d);
  assert.match(html, /i-rail/, "rail icon rendered");
  assert.match(html, /Kajang Line/);
  assert.match(html, /TUN RAZAK EXCHANGE/);
  assert.match(html, /PHILEO DAMANSARA/);
  assert.ok(!/Grab/i.test(html), "no Grab when rail known");
  assert.ok(!/No transit route found/.test(html), "no misleading no-transit");
});

// minimal vm harness driving the real renderPlan
function renderViaSandbox(d) {
  const appSrc = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const elements = {};
  function makeEl(id) {
    const e = { id, value: "", textContent: "", innerHTML: "", dataset: {},
      disabled: false, options: [], selectedOptions: [], children: [], hidden: false,
      style: {},
      classList: { _s: new Set(),
        add(...c) { c.forEach(x => e.classList._s.add(x)); },
        remove(...c) { c.forEach(x => e.classList._s.delete(x)); },
        toggle(c, v) { v ? e.classList._s.add(c) : e.classList._s.delete(c); },
        contains(c) { return e.classList._s.has(c); } },
      focus() {}, showModal() {}, close() {}, addEventListener() {},
      removeLayer() {}, setView() {}, invalidateSize() {},
      querySelector: () => makeEl(id + "-c"), querySelectorAll: () => [] };
    return e;
  }
  for (const id of ["favcard","fav-name","fav-sub","fav-editor","fav-input","fav-ac",
    "from-input","from-ac","to-input","to-ac","plan-deadline","plan-go","plan-verdict",
    "plan-results","plan-status","profile","verdict","trips","status","deadline","go",
    "mb-from","mb-to","mb-chips","mb-route-chip","mb-note","farebox","recordbar",
    "f-price","f-basis","f-saved","f-src","record-q","rs-t815","rs-t789","route-stat",
    "chips","map","m-total","m-count","m-saved","m-chart","explist","exp-empty",
    "fav-edit","fav-main","dialog-text","confirm-dialog","add-expense-dialog",
    "ax-route","ax-from","ax-to","ax-amount","ax-estimate-note","ax-error",
    "ax-confirm","fare-add-btn"]) elements[id] = makeEl(id);
  const storage = new Map();
  const sandbox = {
    console, setInterval: () => 0, setTimeout: () => 0, clearTimeout: () => {},
    document: { getElementById: (id) => elements[id] ?? makeEl(id),
      querySelector: () => makeEl("q"), createElement: () => makeEl("c") },
    localStorage: { getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) },
    navigator: { geolocation: undefined },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    URL, URLSearchParams, Date, Math, JSON, Object, Array, String, Number,
    Boolean, isNaN, Promise, encodeURIComponent, decodeURIComponent,
    RegExp, Set, Map, Error,
  };
  vm.createContext(sandbox);
  vm.runInContext(appSrc, sandbox, { filename: "app.js" });
  vm.runInContext(
    `renderPlan(${JSON.stringify(d)}, document.getElementById("plan-verdict"), document.getElementById("plan-results"), document.getElementById("plan-status"))`,
    sandbox);
  return elements["plan-results"].innerHTML;
}

// --- acceptance: real autocomplete flow — remote empty, local fills ---
test("autocomplete: TRX/Phileo/Pasar Seni/KL Sentral found via local suggestions when remote APIs return zero", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  // the matcher must hit each official station query exactly as a rider types
  const probes = {
    "TRX": "MRT Tun Razak Exchange (TRX)",
    "Tun Razak": "MRT Tun Razak Exchange (TRX)",
    "Phileo": "MRT Phileo Damansara",
    "Pasar Seni": "Pasar Seni (MRT/LRT)",
    "KL Sentral": "KL Sentral (rail)",
    "Sentral": "KL Sentral (rail)",
  };
  // eval the real matcher against the real list (no stubbing)
  const script = new vm.Script(
    js.slice(js.indexOf("const LOCAL_SUGGESTIONS = ["),
            js.indexOf("function localSuggestionHtml"))
    + "\nmatchLocalSuggestions(JSON.parse(process.env.Q));\n" +
    "matchLocalSuggestions.name;");
  // simpler: extract and eval in this module scope
  const src = js.slice(js.indexOf("const LOCAL_SUGGESTIONS = ["),
    js.indexOf("// Combined autocomplete") === -1
      ? js.indexOf("function localSuggestionHtml")
      : js.indexOf("// Combined autocomplete"));
  const fn = new Function(src + "\nreturn matchLocalSuggestions(process.env.Q);");
  for (const [q, expect] of Object.entries(probes)) {
    process.env.Q = q;
    const matches = fn();
    process.env.Q = "";
    assert.ok(matches.length >= 1, `query '${q}' matched a local suggestion`);
    assert.ok(matches.some(m => m.name === expect), `'${q}' -> '${expect}'`);
    assert.equal(matches[0].kind, "Rail", "rail kind for station suggestions");
  }
});
