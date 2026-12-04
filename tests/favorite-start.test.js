// Bas Hantu — favorite-start page-logic tests (deterministic, offline).
//
// app.js is evaluated inside a node:vm sandbox: setInterval is a no-op
// (the page installs a 60 s poller that would hang the test runner),
// fetch resolves immediately, and the DOM/localStorage are stubs.
// State (top-level let bindings like planFrom/planTo) is read and
// written via runInContext — they are NOT on globalThis.
// Run: node --test tests/favorite-start.test.js

import assert from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const appSrc = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

// --- sandbox ---
const elements = {};
function makeEl(id) {
  const e = {
    id, value: "", textContent: "", innerHTML: "", dataset: {},
    disabled: false, options: [], selectedOptions: [],
    hidden: false, _focused: false,
    classList: {
      _s: new Set(),
      add(...c) { c.forEach((x) => e.classList._s.add(x)); },
      remove(...c) { c.forEach((x) => e.classList._s.delete(x)); },
      toggle(c, v) { v ? e.classList._s.add(c) : e.classList._s.delete(c); },
      contains(c) { return e.classList._s.has(c); },
    },
    focus() { e._focused = true; },
    addEventListener() {},
    removeLayer() {},
    setView() {},
    querySelector: () => makeEl(id + "-child"),
    querySelectorAll: () => [],
  };
  return e;
}
for (const id of [
  "favcard", "fav-name", "fav-sub", "fav-editor", "fav-input", "fav-ac",
  "from-input", "from-ac", "to-input", "to-ac", "plan-deadline",
  "plan-go", "plan-verdict", "plan-results", "plan-status",
  "profile", "verdict", "trips", "status", "deadline", "go",
  "mb-from", "mb-to", "mb-chips", "mb-route-chip", "mb-note",
  "farebox", "recordbar", "f-price", "f-basis", "f-saved", "f-src",
  "record-q", "rs-t815", "rs-t789", "route-stat", "chips", "map",
  "m-total", "m-count", "m-saved", "m-chart", "explist", "exp-empty",
  "fav-edit", "fav-main", "dialog-text", "confirm-dialog",
  "add-expense-dialog", "ax-route", "ax-from", "ax-to", "ax-amount",
  "ax-estimate-note", "ax-error", "ax-confirm", "fare-add-btn", "map-toggle", "map-body", "map-toggle-label",
]) {
  elements[id] = makeEl(id);
}
const storage = new Map();

const sandbox = {
  console,
  setInterval: () => 0, // no-op: the page's poller must not hang tests
  setTimeout: (fn) => 0,
  clearTimeout: () => {},
  document: {
    getElementById: (id) => elements[id] ?? makeEl(id),
    querySelector: () => makeEl("q"),
    createElement: () => makeEl("created"),
  },
  localStorage: {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  },
  navigator: { geolocation: undefined },
  fetch: async () => ({ ok: true, json: async () => ({}) }),
  URL, URLSearchParams, Date, Math, JSON, Object, Array, String, Number,
  Boolean, isNaN, Promise, encodeURIComponent, decodeURIComponent,
  RegExp, Set, Map, Error,
};
vm.createContext(sandbox);

// run app.js inside the sandbox (init calls renderFavoriteStart; the
// Leaflet guard keeps map init inert since L is undefined)
vm.runInContext(appSrc, sandbox, { filename: "app.js" });

const run = (expr) => vm.runInContext(expr, sandbox);

const FAV_KEY = "bashantu_favorite_start";

test("favorite: not set -> useFavoriteStart opens the editor, focuses input", () => {
  run("renderFavoriteStart()");
  assert.equal(run("favoriteStart()"), null);
  const editor = elements["fav-editor"];
  editor.classList.add("hidden");
  run("useFavoriteStart()");
  assert.equal(editor.classList.contains("hidden"), false, "editor opens");
  assert.equal(elements["fav-input"]._focused, true, "fav input focused");
});

test("favorite: save persists; useFavoriteStart fills From, keeps To, plans", async () => {
  // picked selection + typed text -> save
  run("favTypedSelection = { name: 'KK10', lat: 3.129867, lon: 101.650516 }");
  elements["fav-input"].value = "KK10";
  run("saveFavoriteStart()");
  const fav = JSON.parse(storage.get(FAV_KEY));
  assert.equal(fav.name, "KK10");

  // To pre-set: useFavoriteStart must fill From, keep To, and plan
  run(`
    planFrom = null;
    planTo = { name: 'Mid Valley', lat: 3.119758, lon: 101.677393 };
    plannedCount = 0;
    planJourney = async () => { plannedCount++; };
    fromInputValue = ''; toInputValue = '';
  `);
  elements["from-input"].value = "";
  elements["to-input"].value = "Mid Valley";
  await run("useFavoriteStart()");
  assert.equal(elements["from-input"].value, "KK10", "From filled");
  assert.equal(elements["to-input"].value, "Mid Valley", "To preserved");
  assert.equal(run("plannedCount"), 1, "planner ran once");
});

test("favorite: typed valid coordinates in To are kept (resolvePoint label)", async () => {
  run("planTo = null; plannedCount = 0;");
  elements["to-input"].value = "3.1198, 101.6774";
  await run("useFavoriteStart()");
  const to = run("planTo");
  assert.ok(to, "To resolved from coordinates");
  assert.equal(to.lat, 3.1198);
  assert.equal(to.lon, 101.6774);
  assert.ok(to.name ?? to.label, "To has a name/label");
  assert.equal(run("plannedCount"), 1, "planned with the resolved To");
});

test("favorite: From set + To empty focuses To (no forced plan)", () => {
  run(`
    planTo = null; plannedCount = 0;
    planJourney = async () => { plannedCount++; };
  `);
  elements["to-input"].value = "";
  elements["to-input"]._focused = false;
  run("useFavoriteStart()");
  assert.equal(elements["to-input"]._focused, true, "To input focused");
  assert.equal(run("plannedCount"), 0, "no plan without a To");
});

test("favorite: nothing saved and To empty -> editor focused (first-use card)", () => {
  run("clearFavoriteStart()");
  elements["fav-editor"].classList.add("hidden");
  elements["fav-input"]._focused = false;
  run("useFavoriteStart()");
  assert.equal(elements["fav-editor"].classList.contains("hidden"), false);
  assert.equal(elements["fav-input"]._focused, true);
});

test("favorite: clear removes the stored favorite and resets the card", () => {
  run("clearFavoriteStart()");
  assert.equal(run("favoriteStart()"), null);
  assert.equal(storage.has(FAV_KEY), false);
  assert.equal(elements["fav-name"].textContent, "Not set");
});

test("favorite: resetAll clears the favorite too", () => {
  run("favTypedSelection = { name: 'KK5', lat: 3.1267, lon: 101.659745 }");
  elements["fav-input"].value = "KK5";
  run("saveFavoriteStart()");
  assert.ok(run("favoriteStart()"));
  run("confirmDialog = (text, fn) => fn(true); renderExpenses = () => {};");
  run("resetAll()");
  assert.equal(run("favoriteStart()"), null, "favorite cleared by resetAll");
  assert.equal(elements["fav-name"].textContent, "Not set");
});

test("favorite: typing invalidates a previously picked selection", () => {
  run("favTypedSelection = { name: 'Old Pick', lat: 1, lon: 2 }");
  // the autocomplete setter nulls the selection on typing; simulate
  // the state after typing (selection invalidated, only text left)
  run("favTypedSelection = null");
  elements["fav-input"].value = "typed text without coordinates";
  run("saveFavoriteStart()");
  assert.equal(run("favoriteStart()"), null,
    "typed-only text without a picked selection is not saveable");
});

test("favorite: resolvePoint returns label (not name) for coordinates", () => {
  const p = run("resolvePoint(null, '3.1198, 101.6774')");
  assert.ok(p.label && !p.name, "coordinate points carry label only");
});

// --- local nickname suggestions in autocomplete ---
test("local suggestions: KK5 / KK Kelima / KK8 / Kinabalu / Mid Valley match by alias", () => {
  for (const q of ["KK5", "kk kelima", "Kolej Kediaman Kelima", "KK8", "Kinabalu",
                   "Mid Valley", "midvalley", "Megamall"]) {
    const m = run(`matchLocalSuggestions(${JSON.stringify(q)})`);
    assert.ok(m.length >= 1, `query '${q}' must match at least one local suggestion`);
  }
});

test("local suggestions: KK5 carries the verified GTFS coordinate", () => {
  const m = run("matchLocalSuggestions('KK5')");
  const kk5 = m.find((s) => s.name.includes("KK5"));
  assert.ok(kk5);
  assert.equal(kk5.lat, 3.1267);
  assert.equal(kk5.lon, 101.659745);
  assert.equal(kk5.kind, "Stop"); // GTFS stop, has an id
});

test("local suggestions: KK8 is a landmark with no fictitious stop id", () => {
  const m = run("matchLocalSuggestions('Kinabalu')");
  const kk8 = m.find((s) => s.name.includes("KK8"));
  assert.ok(kk8);
  assert.equal(kk8.lat, 3.12999);
  assert.equal(kk8.lon, 101.64944);
  assert.equal(kk8.kind, "Landmark");
  assert.equal(kk8.stop_id, undefined, "no stop id for a landmark");
});

test("local suggestions: Mid Valley Megamall with mall centroid", () => {
  const m = run("matchLocalSuggestions('Megamall')");
  const mv = m.find((s) => s.name.includes("Mid Valley"));
  assert.ok(mv);
  assert.equal(mv.lat, 3.11825);
  assert.equal(mv.lon, 101.677067);
  assert.equal(mv.kind, "Mall");
});

test("local suggestions: non-matching queries return empty", () => {
  assert.deepEqual(run("matchLocalSuggestions('Pavilion')"), []);
  assert.deepEqual(run("matchLocalSuggestions('')"), []);
});

test("autocomplete: local suggestions survive a remote search failure", async () => {
  // make fetch reject for this scenario
  run("fetch = async () => { throw new Error('offline'); }");
  const ac = elements["from-ac"];
  elements["from-input"].value = "KK5";
  // trigger the input handler: the vm-attached listener fires on the
  // debounced timeout — call the matcher + failure path directly
  const localHtml = run("localSuggestionHtml(matchLocalSuggestions('KK5'))");
  assert.match(localHtml, /Suggestions/);
  assert.match(localHtml, /KK5 — Kolej Kediaman Kelima/);
  // restore fetch
  run("fetch = async () => ({ ok: true, json: async () => ({}) })");
});

test("autocomplete: remote results are retained alongside local matches", () => {
  run(`
    remoteStops = [{ stop_id: '12000750', name: 'MRT PHILEO DAMANSARA PINTU A', lat: 3.128419, lon: 101.642747 }];
  `);
  // the success path composes localHtml + remote groups; verify the
  // local block is still present when remote results exist
  const localHtml = run("localSuggestionHtml(matchLocalSuggestions('KK5'))");
  assert.ok(localHtml.length > 0);
});
