// Bas Hantu — error-path tests (fixture/mock only, never live API).
//
// Circuit-breaker contract:
// 1. D1 read error (incl. daily read limit) -> "Insufficient data" with
//    a clear "temporarily unavailable" reason — NEVER "Not detected",
//    because a ghost verdict needs live data behind it.
// 2. Stale precompute row (>3 min) -> degraded, stale-labelled response.
// 3. Recorder gap -> Insufficient data (existing contract, re-pinned).
// 4. safeRead trips the breaker on limit-class errors; subsequent reads
//    skip D1 entirely for 60 s.
import assert from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { safeRead, isLimitError, breakerOpen, resetBreaker } from "../src/db.js";
import { handleT815 } from "../src/api.js";
import { handleFeaturedRoute } from "../src/route.js";

const T815 = JSON.parse(readFileSync("snapshots/t815_compact.json", "utf8"));
const T789 = JSON.parse(readFileSync("snapshots/t789_compact.json", "utf8"));
const NOW = Math.floor(Date.now() / 1000);

/** D1 mock: supports prepare(sql).first() and prepare(sql).bind(...).first(). */
function makeDb({ rows = {}, fail = null } = {}) {
  const run = async () => {
    if (fail) throw new Error(fail);
    if (/FROM app_config/.test(sql)) return rows.app_config ?? null;
    if (/FROM route_status/.test(sql)) return rows.route_status ?? null;
    if (/FROM polls/.test(sql)) return rows.polls ?? null;
    if (/FROM network_calendars/.test(sql)) return rows.network_calendars ?? null;
    if (/FROM poll_snapshots/.test(sql)) return rows.poll_snapshots ?? null;
    return null;
  };
  let sql = "";
  return {
    prepare(s) {
      sql = s;
      const bound = { first: run, all: async () => ({ results: [] }) };
      return { first: run, all: bound.all, bind: () => bound };
    },
  };
}

function makeEnv(db) {
  return { DB: db };
}

function req(path, params = {}) {
  const q = new URLSearchParams(params).toString();
  return new Request(`https://x/${path}${q ? "?" + q : ""}`);
}

function t815StatusRow(live, ageSec = 30) {
  return {
    status: JSON.stringify({
      computed_ts: NOW - ageSec,
      rule: "fixed-trip",
      live,
      recorder_live: true,
    }),
  };
}

const aSighting = (tripId, seq) => ({
  status: "Detected",
  delay_sec: 0,
  seq,
  near: "SOMEWHERE",
  next: "NEXT STOP",
  age: 20,
});

// ---------- safeRead / breaker ----------

test("safeRead: returns null on error and trips the breaker for limit-class errors", async () => {
  resetBreaker();
  const failing = () => { throw new Error("D1_ERROR: daily limit exceeded"); };
  const out = await safeRead(failing);
  assert.equal(out, null);
  assert.ok(breakerOpen(), "breaker tripped");
  // while open, safeRead skips D1 entirely (the fn must not run)
  let ran = false;
  const out2 = await safeRead(() => { ran = true; return "x"; });
  assert.equal(out2, null);
  assert.equal(ran, false, "breaker open: D1 not called");
  resetBreaker();
});

test("safeRead: non-limit errors return null but do not trip the breaker", async () => {
  resetBreaker();
  const out = await safeRead(() => { throw new Error("network hiccup"); });
  assert.equal(out, null);
  assert.equal(breakerOpen(), false);
});

test("isLimitError recognizes the limit/quota error class", () => {
  assert.ok(isLimitError(new Error("D1_ERROR: limit of 5000000 rows read exceeded")));
  assert.ok(isLimitError(new Error("quota exceeded")));
  assert.ok(!isLimitError(new Error("no such table")));
  assert.ok(!isLimitError(null));
});

// ---------- /api/t815 error paths ----------

test("/api/t815: D1 read error -> 503 with unavailable message, never a verdict", async () => {
  resetBreaker();
  const env = makeEnv(makeDb({ fail: "D1_ERROR: daily limit exceeded" }));
  const r = await handleT815(req("api/t815"), env);
  assert.equal(r.status, 503);
  const d = await r.json();
  assert.match(d.error, /temporarily unavailable/i);
  resetBreaker();
});

test("/api/t815: stale precompute row -> every trip Insufficient data + stale reason", async () => {
  resetBreaker();
  const env = makeEnv(makeDb({
    rows: {
      app_config: { value: JSON.stringify(T815), updated_ts: NOW - 86400 },
      route_status: t815StatusRow({ "TRIP_OLD": aSighting("TRIP_OLD", 3) }, 600), // 10 min stale
      polls: { t: NOW - 30 },
    },
  }));
  const r = await handleT815(req("api/t815", { deadline: "23:30" }), env);
  const d = await r.json();
  assert.equal(d.data.stale_reason != null, true, "stale reason present");
  assert.match(d.data.stale_reason, /temporarily unavailable/i);
  for (const t of d.trips) {
    assert.notEqual(t.status, "Not detected", "no ghost verdicts while stale");
    assert.equal(t.status, "Insufficient data");
  }
  assert.notEqual(d.verdict, "Wait", "no confident Wait while stale");
  resetBreaker();
});

test("/api/t815: recorder gap (no recent poll) -> Insufficient data trips, no ghost", async () => {
  resetBreaker();
  const env = makeEnv(makeDb({
    rows: {
      app_config: { value: JSON.stringify(T815), updated_ts: NOW - 86400 },
      route_status: t815StatusRow({}), // fresh row, nothing live
      polls: { t: NOW - 400 }, // recorder gap > 5 min
    },
  }));
  const r = await handleT815(req("api/t815"), env);
  const d = await r.json();
  for (const t of d.trips) assert.notEqual(t.status, "Not detected");
  assert.equal(d.data.recorder_live, false);
  resetBreaker();
});

test("/api/t815: missing route_status row entirely -> Insufficient data, not ghosts", async () => {
  resetBreaker();
  const env = makeEnv(makeDb({
    rows: {
      app_config: { value: JSON.stringify(T815), updated_ts: NOW - 86400 },
      polls: { t: NOW - 30 },
      // no route_status row (cron never ran / table empty)
    },
  }));
  const r = await handleT815(req("api/t815"), env);
  const d = await r.json();
  for (const t of d.trips) assert.equal(t.status, "Insufficient data");
  resetBreaker();
});

// ---------- /api/route/:key error paths ----------

const T789_REQ_PARAMS = {
  from_id: String(T789.pattern[0].stop_id),
  to_id: String(T789.pattern[3].stop_id),
};

test("/api/route/t789: D1 error -> 503 unavailable, never 'Not detected'", async () => {
  resetBreaker();
  const env = makeEnv(makeDb({ fail: "D1_ERROR: rows read limit exceeded" }));
  const r = await handleFeaturedRoute(req("api/route/t789", T789_REQ_PARAMS), env);
  assert.equal(r.status, 503);
  const d = await r.json();
  assert.match(d.error, /temporarily unavailable/i);
  resetBreaker();
});

function t789StatusRow(ageSec = 30) {
  return {
    status: JSON.stringify({
      computed_ts: NOW - ageSec,
      rule: "gap",
      last_pass: { [String(T789.pattern[0].stop_id)]: NOW - 200 },
      observed_vehicles_now: 2,
      recorder_fresh: true,
      recorder_live: true,
    }),
  };
}

test("/api/route/t789: stale row -> route_status Insufficient data with stale note", async () => {
  resetBreaker();
  const env = makeEnv(makeDb({
    rows: {
      app_config: { value: JSON.stringify(T789), updated_ts: NOW - 86400 },
      network_calendars: { data: JSON.stringify({ calendar: [], calendar_dates: [] }) },
      route_status: t789StatusRow(600), // 10 min old
      polls: { t: NOW - 30 },
    },
  }));
  const r = await handleFeaturedRoute(req("api/route/t789", { ...T789_REQ_PARAMS, deadline: "23:30" }), env);
  const d = await r.json();
  assert.equal(d.route_status, "Insufficient data");
  assert.match(d.data.stale_reason, /temporarily unavailable/i);
  // whatever the verdict, a ghost verdict must not appear while stale
  assert.notEqual(d.route_status, "Not detected");
  resetBreaker();
});

test("/api/route/t789: fresh row classifies normally (control case)", async () => {
  resetBreaker();
  const env = makeEnv(makeDb({
    rows: {
      app_config: { value: JSON.stringify(T789), updated_ts: NOW - 86400 },
      network_calendars: { data: JSON.stringify({ calendar: [], calendar_dates: [] }) },
      route_status: t789StatusRow(30),
      polls: { t: NOW - 30 },
    },
  }));
  const r = await handleFeaturedRoute(req("api/route/t789", T789_REQ_PARAMS), env);
  const d = await r.json();
  assert.notEqual(d.route_status, "Insufficient data");
  assert.equal(d.data.stale_reason, null);
  assert.ok(d.route_detail && d.route_detail.minutes_since_bus_passed_boarding != null);
  resetBreaker();
});

// ---------- tomorrow mode (day=tomorrow: timetable-only, labelled) ----------

test("/api/t815?day=tomorrow: timetable-only trips, labelled, no live claims", async () => {
  resetBreaker();
  const env = makeEnv(makeDb({
    rows: {
      app_config: { value: JSON.stringify(T815), updated_ts: NOW - 86400 },
      route_status: t815StatusRow({}, 30),
      polls: { t: NOW - 30 },
    },
  }));
  const r = await handleT815(req("api/t815", { day: "tomorrow", deadline: "23:30" }), env);
  const d = await r.json();
  assert.equal(d.day, "tomorrow");
  assert.equal(d.data.timetable_only, true);
  assert.match(d.verdict, /tomorrow/i);
  for (const t of d.trips) {
    assert.equal(t.status, "Scheduled (timetable only)");
    assert.equal(t.bus_near, null);
    assert.equal(t.bus_seen_age_sec, null);
  }
  resetBreaker();
});

test("/api/route/t815?day=tomorrow: labelled response, timetable-only verdict", async () => {
  resetBreaker();
  const env = makeEnv(makeDb({
    rows: {
      app_config: { value: JSON.stringify(T815), updated_ts: NOW - 86400 },
      route_status: t815StatusRow({}, 30),
      polls: { t: NOW - 30 },
    },
  }));
  const r = await handleFeaturedRoute(
    req("api/route/t815", { from_id: "12000801", to_id: "12000750", day: "tomorrow", deadline: "23:30" }),
    env
  );
  const d = await r.json();
  assert.equal(d.day, "tomorrow");
  assert.equal(d.data.tomorrow, true);
  assert.match(d.verdict, /tomorrow/i);
  for (const t of d.trips) {
    assert.notEqual(t.status, "Detected");
    assert.notEqual(t.status, "Not detected");
  }
  resetBreaker();
});

test("past-deadline reason says 'Did you mean tomorrow?'", async () => {
  resetBreaker();
  const env = makeEnv(makeDb({
    rows: {
      app_config: { value: JSON.stringify(T815), updated_ts: NOW - 86400 },
      route_status: t815StatusRow({}, 30),
      polls: { t: NOW - 30 },
    },
  }));
  // 04:00 MYT is always past during the day — parse against a late-evening clock
  const r = await handleT815(req("api/t815", { deadline: "04:00" }), env);
  const d = await r.json();
  // depending on run time it may be past or not; if past, the new message
  const nowHour = new Date((NOW + 8 * 3600) * 1000).getUTCHours();
  if (d.verdict === "That time has already passed") {
    assert.match(d.reason, /Did you mean tomorrow\?/);
  } else {
    // early-morning run: 04:00 is future — verdict is something else; fine
    assert.ok(nowHour < 4, "04:00 only future before 04:00 MYT");
  }
  void nowHour;
  resetBreaker();
});
