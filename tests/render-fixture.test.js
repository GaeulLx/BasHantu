// semantic render check: drive the real renderPlan via the favorite-start
// vm sandbox harness, feeding fixture-like payloads, asserting on HTML
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert";

const appSrc = readFileSync(new URL("/Users/luxpropertyrealty/Documents/Codex/2026-12-03/referenced-chatgpt-conversation-this-is-an/work/BasHantu/public/app.js", import.meta.url), "utf8");
const elements = {};
function makeEl(id) {
  const e = {
    id, value: "", textContent: "", innerHTML: "", dataset: {},
    disabled: false, options: [], selectedOptions: [], children: [],
    hidden: false, _focused: false,
    classList: { _s: new Set(),
      add(...c) { c.forEach(x => e.classList._s.add(x)); },
      remove(...c) { c.forEach(x => e.classList._s.delete(x)); },
      toggle(c, v) { v ? e.classList._s.add(c) : e.classList._s.delete(c); },
      contains(c) { return e.classList._s.has(c); } },
    focus() { e._focused = true; },
    addEventListener() {}, removeLayer() {}, setView() {},
    querySelector: () => makeEl(id + "-c"),
    querySelectorAll: () => [],
  };
  return e;
}
for (const id of ["favcard","fav-name","fav-sub","fav-editor","fav-input","fav-ac",
  "from-input","from-ac","to-input","to-ac","plan-deadline","plan-go","plan-verdict",
  "plan-results","plan-status","profile","verdict","trips","status","deadline","go",
  "mb-from","mb-to","mb-chips","mb-route-chip","mb-note","farebox","recordbar",
  "f-price","f-basis","f-saved","f-src","record-q","rs-t815","rs-t789","route-stat",
  "chips","map","m-total","m-count","m-saved","m-chart","explist","exp-empty",
  "fav-edit","fav-main","dialog-text","confirm-dialog"]) elements[id] = makeEl(id);
const storage = new Map();
const sandbox = {
  console, setInterval: () => 0, setTimeout: (f) => 0, clearTimeout: () => {},
  document: { getElementById: (id) => elements[id] ?? makeEl(id), querySelector: () => makeEl("q"),
    createElement: () => makeEl("c") },
  localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,String(v)), removeItem: k => storage.delete(k) },
  navigator: { geolocation: undefined },
  fetch: async () => ({ ok: true, json: async () => ({}) }),
  URL, URLSearchParams, Date, Math, JSON, Object, Array, String, Number, Boolean,
  isNaN, Promise, encodeURIComponent, decodeURIComponent, RegExp, Set, Map, Error,
};
vm.createContext(sandbox);
vm.runInContext(appSrc, sandbox, { filename: "app.js" });
const run = (e) => vm.runInContext(e, sandbox);

const KK5 = { stops: [
  { stop_id: "12000799", name: "KOLEJ KEDIAMAN KELIMA", dist_m: 0, walk_min: 1, walk_sec: 30 },
  { stop_id: "12000801", name: "KOLEJ KEDIAMAN KESEPULUH", dist_m: 250, walk_min: 3, walk_sec: 200 },
]};
const SENTRAL = { stops: [
  { stop_id: "1001511", name: "KL SENTRAL", dist_m: 420, walk_min: 6, walk_sec: 336 },
]};

const scenarios = {
  "KK5 -> KL Sentral (shuttle hint, no route, walk slower)": {
    verdict: "Consider Grab",
    reason: "No bus reaches this destination — consider Grab.",
    pickup: KK5, destination: SENTRAL, routes: [], itineraries: [], manual_sequence: null,
    shuttle_guidance: [{ label: "UM campus shuttle (guidance only): Shuttle B",
      via: "reported to serve KOLEJ KEDIAMAN KELIMA (KK5) (0 m away)",
      central_page: { text: "UM transport info (JHB)", url: "https://jhb.um.edu.my/transport" },
      service_note: "UM runs campus shuttles; schedules are published by UM and were last dated 2024." }],
    walk: { walk_min: 47, walk_dist_m: 3520, bus_min: null, walking_faster: false, walking_note: null },
  },
  "KK5 -> Mid Valley (no direct, manual sequence present)": {
    verdict: "Guidance",
    reason: "No direct bus found, but a scheduled 2-bus option exists.",
    pickup: KK5, destination: { stops: [{ stop_id: "1002029", name: "KL2147 MIDVALLEY NORTH COURT", dist_m: 30, walk_min: 1, walk_sec: 30 }] },
    routes: [], itineraries: [],
    manual_sequence: { label: "Via UM shuttle", summary: "Campus shuttle + T789 + T788 to Mid Valley",
      modes: [{mode:"shuttle",label:"UM campus shuttle"},{mode:"walk",label:"Walk"},{mode:"bus",label:"Bus T789"},{mode:"transfer",label:"Transfer"},{mode:"bus",label:"Bus T788"}],
      steps: ["Check the UM campus shuttle is running today.", "Take the shuttle toward the campus hub."],
      central_page: { text: "UM transport info (JHB)", url: "https://jhb.um.edu.my/transport" },
      fully_timed: false, note: "Manual guidance." },
    shuttle_guidance: [], walk: { walk_min: 40, walk_dist_m: 3000, bus_min: null, walking_faster: false, walking_note: null },
  },
  "error (fetch/API failure)": { error: "API error (503)" },
  "walk-only win": {
    verdict: "Consider walking", reason: "Walking may be faster: about 9 min.",
    pickup: KK5, destination: { stops: [{ stop_id: "x", name: "PARK", dist_m: 600, walk_min: 8, walk_sec: 480 }] },
    routes: [], itineraries: [], manual_sequence: null, shuttle_guidance: [],
    walk: { walk_min: 9, walk_dist_m: 680, bus_min: 14, walking_faster: true, walking_note: "Walking may be faster: about 9 min." },
  },
};

let fails = 0;
for (const [name, d] of Object.entries(scenarios)) {
  elements["plan-results"].innerHTML = "";
  elements["plan-verdict"].classList.add("hidden");
  run(`planFrom = null; planTo = null;`);
  run(`renderPlan(${JSON.stringify(d)}, document.getElementById("plan-verdict"), document.getElementById("plan-results"), document.getElementById("plan-status"))`);
  const html = elements["plan-results"].innerHTML;
  const checks = [];
  const has = (re, ok = true, msg = "") => checks.push({ re: re.source ?? re, ok: ok === re.test(html), msg });
  if (d.error) {
    // error renders in the verdict element, results stay empty
    // verdict element (stub's querySelector returns a fresh stub) — the
    // real contract is: results HTML stays empty and mentions no Grab
    checks.push({ re: "results empty on error", ok: html.length === 0, msg: "" });
    has(/Grab/, false, "error must not say Grab");
    has(/nearby stops/i, false, "error shows no nearby block");
  } else if (d.routes?.length || d.itineraries?.length) {
    has(/route-chip/);
  } else if (d.manual_sequence) {
    has(/No transit route found/, false, "no no-route card when manual option exists");
    has(/Via UM shuttle/);
    has(/mode-chip/); has(/Check shuttle times/, false, "no times action");
    has(/details class="disclose"/); has(/Steps and shuttle info/);
    has(/Consider Grab/i, false, "manual option suppresses Grab");
  } else if (d.walk?.walking_faster) {
    has(/Walking is likely fastest/);
    has(/walkline/);
    has(/Consider Grab/i, false, "walk win suppresses Grab");
    has(/Walking is likely fastest/); has(/About \d+ min/);
    has(/Consider Grab/i, false, "walk-only suppresses Grab");
  } else if (/Grab/.test(d.verdict)) {
    has(/No transit route found/);
    has(/Consider Grab for this journey\./);
    has(/Shuttle info/); has(/KL SENTRAL/); has(/KOLEJ KEDIAMAN KELIMA/);
    has(/Shuttle info/); has(/jhb\.um\.edu\.my\/transport/);
    has(/engine\.um\.edu\.my/, false, "no faculty link anywhere");
    has(/No transit route found[\s\S]*No transit route found/, false, "no duplicate verdict");
    has(/no bus reaches/i, false, "no duplicated backend reason paragraph");
  }
  // layout: narrow mobile is pure CSS, but check the classes exist
  if (!d.error) has(/disclose near-disclose|trip planroute|noroute/);
  // compact sequence line: walk minutes only when data-backed, bus codes
  // real, arrows between items, no invented rail/minutes/fares
  if (d.routes?.length) {
    has(/seq-line/); has(/i-walk/); has(/i-bus/); has(/seq-arrow/);
    has(/aria-label="Journey sequence"/);
    has(/i-ghost/, false, "no rail/shuttle icon on plain bus route");
  }
  if (d.itineraries?.length) {
    has(/seq-line/); has(/T7890/); has(/T7880/);
    // flatMap interleave: access walk first, both bus codes, egress walk
    // last; same-stop transfer (0 min) contributes no walk chip
    const seqSeg = html.slice(html.indexOf("seq-line"), html.indexOf("deps"));
    const walkChips = (seqSeg.match(/Walk \d+ min/g) || []).length;
    assert.equal(walkChips, 2, `access + egress walks only, got ${walkChips}`);
    assert.match(seqSeg, /aria-label="Walk \d+ min"/, "full mode text in aria-label");
    assert.match(seqSeg, /aria-label="Bus T7890"/);
    assert.match(seqSeg, /aria-label="Bus T7880"/);
    assert.match(seqSeg, /role="listitem"/, "list semantics on items");
  }
  if (d.manual_sequence) {
    has(/seq-line/); has(/T789/); has(/T788/); has(/i-transfer/);
    // untimed legs keep icon + full text label, never a number
    assert.match(html, /aria-label="UM campus shuttle"/);
    assert.match(html, /aria-label="Walk"/);
    assert.match(html, /aria-label="Transfer"/);
    const seqSeg = html.slice(html.indexOf("seq-line"), html.indexOf("mode-row"));
    checks.push({ re: "no invented walk minutes on shuttle card",
      ok: !/Walk \d+ min/.test(seqSeg), msg: "" });
  }
  if (d.error) has(/seq-line/, false, "error renders no sequence");
  // no-route card replaces the verdict block: hidden when no-route card
  // renders, visible alongside options
  if (/Grab/.test(d.verdict ?? "")) {
    checks.push({ re: "verdict hidden on no-route card",
      ok: elements["plan-verdict"].classList.contains("hidden"), msg: "" });
  }
  for (const c of checks) if (!c.ok) { fails++; console.log(`FAIL [${name}] /${c.re}/ — ${c.msg}`); }
  console.log(`${fails ? "…checked" : "ok"}: ${name} (${html.length} chars)`);
}
test("rendered fixtures: compact card, disclosure, walk/manual/error states", () => {
  assert.equal(fails, 0, `${fails} semantic check(s) failed`);
});

// --- generic mode icons on other real combinations (non-KK5, non-Mid Valley) ---
test("sequence: other real combos render generic icons from data only", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  // KK10 (12000801) -> KL Sentral: direct route on another origin
  // (route_keys come from stops_static; shape mirrors real /api/plan)
  const directKK10 = {
    verdict: "Wait", reason: "Route T815 boards.",
    pickup: { stops: [{ stop_id: "12000801", name: "KOLEJ KEDIAMAN KESEPULUH", dist_m: 0, walk_min: 1, walk_sec: 30 }] },
    destination: { stops: [{ stop_id: "1001511", name: "KL SENTRAL", dist_m: 400, walk_min: 6, walk_sec: 336 }] },
    routes: [{ route_key: "rapid-bus-kl|T789", route_id: "T789", name: "n",
      board_stop: { stop_id: "12000801", name: "KOLEJ KEDIAMAN KESEPULUH" },
      alight_stop: { stop_id: "1001511", name: "KL SENTRAL" },
      walk_to_min: 4, departures: [{ trip_id: "t", board_at: 36000, board_at_hm: "10:00",
        alight_at: 37200, alight_at_hm: "10:20", status: "Not detected" }] }],
    itineraries: [], manual_sequence: null, shuttle_guidance: [],
    walk: { walk_min: 60, walk_dist_m: 4500, bus_min: null, walking_faster: false, walking_note: null },
  };
  run(`renderPlan(${JSON.stringify(directKK10)}, document.getElementById("plan-verdict"), document.getElementById("plan-results"), document.getElementById("plan-status"))`);
  let html = elements["plan-results"].innerHTML;
  assert.match(html, /seq-line/, "KK10 direct renders sequence");
  assert.match(html, /aria-label="Walk 4 min"/, "walk minutes from data");
  assert.match(html, /aria-label="Bus T789"/);
  assert.ok(!/i-ghost/.test(html.split("seq-line")[1].split("</div>")[0]), "no shuttle icon on a plain bus route");
  assert.ok(!/Rail|rail/.test(html), "no invented rail");

  // non-UM origin (Mid Valley -> KL Sentral): no shuttle guidance applies
  const midvalley = {
    verdict: "Consider Grab", reason: "No transit route found — consider Grab.",
    pickup: { stops: [{ stop_id: "1002029", name: "KL2147 MIDVALLEY NORTH COURT", dist_m: 0, walk_min: 1, walk_sec: 30 }] },
    destination: { stops: [{ stop_id: "1001511", name: "KL SENTRAL", dist_m: 300, walk_min: 5, walk_sec: 280 }] },
    routes: [], itineraries: [], manual_sequence: null, shuttle_guidance: [],
    walk: { walk_min: 9, walk_dist_m: 680, bus_min: null, walking_faster: true, walking_note: "Walking may be faster: about 9 min." },
  };
  elements["plan-results"].innerHTML = "";
  run(`renderPlan(${JSON.stringify(midvalley)}, document.getElementById("plan-verdict"), document.getElementById("plan-results"), document.getElementById("plan-status"))`);
  html = elements["plan-results"].innerHTML;
  assert.match(html, /Walking is likely fastest/, "walk win on non-UM origin");
  assert.ok(!/shuttle/i.test(html), "no shuttle hint outside UM area");
  assert.ok(!/Grab/i.test(html), "walk win suppresses Grab");

  // shuttle eligibility audit in source: guidance is origin-proximity to
  // verified KK5/KK10 stops + KK8 landmark only
  const src = readFileSync(new URL("../src/itinerary.js", import.meta.url), "utf8");
  assert.match(src, /12000799/, "KK5 stop id");
  assert.match(src, /12000801/, "KK10 stop id");
  assert.match(src, /KK8_LANDMARK/, "KK8 landmark");
  // Shuttle A per faculty page covers KK8/10; Shuttle B covers KK5 —
  // mapping is explicit in UM_COLLEGE_STOPS
  assert.match(src, /shuttle: "B"/); assert.match(src, /shuttle: "A"/);
});
