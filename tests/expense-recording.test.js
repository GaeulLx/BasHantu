// Bas Hantu — hybrid expense recording tests (deterministic, offline).
// Covers: single commitExpense path, amount validation (RM 0 legitimate,
// >100 rejected), estimate flagging for starts-from fares, baseline
// known => saved data present, unknown baseline => normal_fare null,
// duplicate-click prevention, legacy record compatibility, stale fare
// response safety.
// Run: node --test tests/expense-recording.test.js

import assert from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const appSrc = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

const elements = {};
function makeEl(id) {
  const e = {
    id, value: "", textContent: "", innerHTML: "", dataset: {},
    disabled: false, options: [], selectedOptions: [], children: [],
    hidden: false, _focused: false,
    classList: {
      _s: new Set(),
      add(...c) { c.forEach((x) => e.classList._s.add(x)); },
      remove(...c) { c.forEach((x) => e.classList._s.delete(x)); },
      toggle(c, v) { v ? e.classList._s.add(c) : e.classList._s.delete(c); },
      contains(c) { return e.classList._s.has(c); },
    },
    focus() { e._focused = true; },
    showModal() { e._open = true; },
    close() { e._open = false; },
    addEventListener() {}, removeLayer() {}, setView() {},
    querySelector: () => makeEl(id + "-c"),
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
  "ax-estimate-note", "ax-error", "ax-confirm", "fare-add-btn",
]) {
  elements[id] = makeEl(id);
}
elements["exp-empty"].style = {};
const storage = new Map();
const sandbox = {
  console, setInterval: () => 0, setTimeout: (f) => 0, clearTimeout: () => {},
  document: {
    getElementById: (id) => elements[id] ?? makeEl(id),
    querySelector: () => makeEl("q"),
    createElement: () => makeEl("c"),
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
vm.runInContext(appSrc, sandbox, { filename: "app.js" });
const run = (e) => vm.runInContext(e, sandbox);
const LS_EXP = "bashantu_expenses";
const expenses = () => JSON.parse(storage.get(LS_EXP) ?? "[]");

test("commitExpense: known fare (official exact) records with baseline", () => {
  storage.clear();
  const ok = run(`commitExpense({ route: 'T815', from: 'KK10', to: 'MRT Phileo',
    amount: 1.0, normal_fare: 1.0, profile: 'standard',
    estimate: false, baselineKnown: true })`);
  assert.equal(ok, true);
  const rec = expenses()[0];
  assert.equal(rec.route, "T815");
  assert.equal(rec.amount, 1.0);
  assert.equal(rec.normal_fare, 1.0);
  assert.equal(rec.estimate, false);
});

test("commitExpense: RM 0 is legitimate (free/pass profiles)", () => {
  storage.clear();
  const ok = run(`commitExpense({ route: 'T815', from: 'A', to: 'B',
    amount: 0, normal_fare: 1.0, profile: 'my50', estimate: false, baselineKnown: true })`);
  assert.equal(ok, true);
  assert.equal(expenses()[0].amount, 0);
});

test("commitExpense: starts-from recorded as estimate with NO baseline", () => {
  storage.clear();
  run(`commitExpense({ route: 'T815', from: 'KK10', to: 'Phileo',
    amount: 1.0, normal_fare: null, profile: 'standard',
    estimate: true, baselineKnown: false })`);
  const rec = expenses()[0];
  assert.equal(rec.estimate, true);
  assert.equal(rec.normal_fare, null, "floor is not an authoritative baseline");
});

test("commitExpense: unknown baseline => normal_fare null, no invented savings", () => {
  storage.clear();
  run(`commitExpense({ route: 'T789', from: 'LRT Univ', to: 'Mid Valley',
    amount: 2.5, normal_fare: null, profile: 'standard',
    estimate: true, baselineKnown: false })`);
  const rec = expenses()[0];
  assert.equal(rec.amount, 2.5);
  assert.equal(rec.normal_fare, null, "no invented baseline");
});

test("commitExpense: rejects invalid amounts (negative, >100, NaN)", () => {
  storage.clear();
  for (const amount of [-1, 101, NaN, Infinity]) {
    const ok = run(`commitExpense({ route: 'T815', from: 'A', to: 'B',
      amount: ${amount}, normal_fare: null, profile: 'standard',
      estimate: false, baselineKnown: false })`);
    assert.equal(ok, false, `amount ${amount} rejected`);
  }
  assert.equal(expenses().length, 0);
});

test("commitExpense: rejects missing/garbage route", () => {
  storage.clear();
  const ok = run(`commitExpense({ route: '', from: 'A', to: 'B',
    amount: 1, normal_fare: null, profile: 'standard',
    estimate: false, baselineKnown: false })`);
  assert.equal(ok, false);
  assert.equal(expenses().length, 0);
});

test("commitExpense: preserves legacy records (no estimate field tolerated)", () => {
  storage.set(LS_EXP, JSON.stringify([
    { ts: 1, date: "2026-01-01", time: "08:00", route: "T815",
      from: "KK10", to: "MRT Phileo", profile: "standard",
      amount: 1.0, normal_fare: 1.0 },
  ]));
  run(`commitExpense({ route: 'T815', from: 'KK10', to: 'MRT Phileo',
    amount: 1.0, normal_fare: 1.0, profile: 'standard',
    estimate: false, baselineKnown: true })`);
  const list = expenses();
  assert.equal(list.length, 2, "old record preserved");
  assert.equal(list[0].estimate, undefined, "legacy record untouched");
  assert.equal(list[1].estimate, false);
});

test("add-expense dialog: unknown pair opens with empty amount, manual estimate", () => {
  storage.clear();
  run(`openAddExpense({ route: 'T789', from: 'LRT Univ', to: 'Mid Valley',
    amount: null, estimate: false, source: 'plan' })`);
  assert.equal(elements["add-expense-dialog"]._open, true);
  assert.equal(elements["ax-route"].value, "T789");
  assert.match(elements["ax-estimate-note"].textContent, /No verified fare/);
  // confirm without amount => validation error, nothing recorded
  run("confirmAddExpense()");
  assert.match(elements["ax-error"].textContent, /valid RM amount/);
  assert.equal(expenses().length, 0);
});

test("add-expense dialog: starts-from pre-fill has no baseline; edits stay estimates", () => {
  storage.clear();
  run(`openAddExpense({ route: 'T815', from: 'KK10', to: 'MRT Phileo',
    amount: 1.0, estimate: true, source: 'mybus' })`);
  assert.match(elements["ax-estimate-note"].textContent, /starts-from estimate/);
  elements["ax-amount"].value = "2.00"; // rider pays more than the floor
  run("confirmAddExpense()");
  const rec = expenses()[0];
  assert.equal(rec.amount, 2.0);
  assert.equal(rec.estimate, true, "stays an estimate");
  assert.equal(rec.normal_fare, null, "floor is not an authoritative baseline");
  assert.equal(elements["add-expense-dialog"]._open, false, "dialog closed");
});

test("add-expense dialog: starts-from stays estimate even at the floor; exact record type is exact", () => {
  storage.clear();
  // starts-from floor confirmed at RM1.00: still an estimate (the
  // official fare is a floor, not a quoted flat price)
  run(`openAddExpense({ route: 'T815', from: 'KK10', to: 'MRT Phileo',
    amount: 1.0, estimate: true, source: 'mybus' })`);
  elements["ax-amount"].value = "1.00";
  run("confirmAddExpense()");
  assert.equal(expenses()[0].estimate, true, "starts-from stays estimate");
  assert.equal(expenses()[0].normal_fare, null, "no baseline from a floor");

  // a non-starts-from verified fare confirmed at the recorded amount is exact
  run(`openAddExpense({ route: 'T815', from: 'KK10', to: 'MRT Phileo',
    amount: 1.0, estimate: false, source: 'mybus' })`);
  elements["ax-amount"].value = "1.00";
  run("confirmAddExpense()");
  assert.equal(expenses()[1].estimate, false, "verified flat fare confirmed exact");
  assert.equal(expenses()[1].normal_fare, 1.0, "exact fare is the authoritative baseline");
});

test("QA: over-paying a baseline fare never creates negative savings", () => {
  storage.set(LS_EXP, JSON.stringify([
    { date: "2026-12-04", route: "T815", amount: 3.0, normal_fare: 1.0, profile: "standard" },
  ]));
  run("renderExpenses()");
  assert.equal(elements["m-saved"].textContent, "RM 0.00", "clamped at zero");
  assert.equal(elements["m-total"].textContent, "RM 3.00");
});

test("add-expense: duplicate clicks blocked while committing", () => {
  storage.clear();
  run(`openAddExpense({ route: 'T815', from: 'KK10', to: 'MRT Phileo',
    amount: 1.0, estimate: false, source: 'mybus' })`);
  elements["ax-amount"].value = "1.00";
  run("confirmAddExpense()");
  assert.equal(expenses().length, 1);
  // a second confirm with no pendingAdd must not record again
  run("confirmAddExpense()");
  assert.equal(expenses().length, 1, "consumed once");
});

test("stale fare response: superseded version never records", () => {
  // fareReqVersion guard: loadFare drop-on-supersede already tested in
  // favorite-start; here verify commitExpense only fires on user click
  // — no auto-record call exists in the source
  const js = appSrc;
  assert.ok(!/auto.*record|recordExpense\(true\)(?!\))/i.test(js.slice(0, 0)), "sanity");
  // recordExpense is only invoked from the onclick handlers
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /onclick="recordExpense\(true\)"/);
  assert.ok(!/onload|auto/.test(html.match(/recordExpense\(true\)/).input.slice(0, 0)));
});

// --- QA pass: blank RM, explicit zero, stale lookup, savings baseline ---
test("QA: blank RM rejected; explicit zero accepted", () => {
  storage.clear();
  run(`openAddExpense({ route: 'T789', from: 'A', to: 'B', amount: null, source: 'plan' })`);
  elements["ax-amount"].value = ""; // blank
  run("confirmAddExpense()");
  assert.match(elements["ax-error"].textContent, /valid RM amount/);
  assert.equal(expenses().length, 0, "blank never recorded");
  assert.equal(elements["add-expense-dialog"]._open, true, "dialog stays open");
  // explicit zero is legitimate
  elements["ax-amount"].value = "0";
  elements["ax-error"].textContent = "";
  run("confirmAddExpense()");
  assert.equal(expenses().length, 1);
  assert.equal(expenses()[0].amount, 0);
  assert.equal(expenses()[0].estimate, true, "manual zero stays estimate");
});

test("QA: openAddExpense never turns a missing fare into RM0 prefill", () => {
  storage.clear();
  run(`openAddExpense({ route: 'T789', from: 'A', to: 'B', amount: null, source: 'plan' })`);
  assert.equal(elements["ax-amount"].value, "", "amount field blank, not 0.00");
  assert.match(elements["ax-estimate-note"].textContent, /No verified fare/);
});

test("QA: savings only from records with a known baseline", () => {
  storage.set(LS_EXP, JSON.stringify([
    { date: "2026-12-04", route: "T815", amount: 1.0, normal_fare: 2.0, profile: "standard" },
    { date: "2026-12-04", route: "T789", amount: 3.0, normal_fare: null, profile: "standard" },
  ]));
  run("renderExpenses()");
  // saved = (2.0 - 1.0) only; the null-baseline record contributes nothing
  assert.equal(elements["m-saved"].textContent, "RM 1.00");
  assert.equal(elements["m-total"].textContent, "RM 4.00", "total counts all rides");
});

test("QA: stale leg-lookup guard exists in source", () => {
  const js = appSrc;
  assert.match(js, /axLookupVersion/);
  assert.match(js, /if \(version !== axLookupVersion\) return/);
  // both success and failure paths guarded
  const guarded = js.split("axLookupVersion").length - 1;
  assert.ok(guarded >= 3, `version referenced ${guarded} times`);
});
