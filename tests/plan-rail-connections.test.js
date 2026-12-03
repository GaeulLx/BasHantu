import assert from "node:assert/strict";
import test from "node:test";
import { handlePlanCoords } from "../src/plan.js";

const campus = { stop_id: "12000799", name: "KOLEJ KEDIAMAN KELIMA", lat: 3.1267, lon: 101.659745 };
const phileo = { stop_id: "12000750", name: "MRT PHILEO DAMANSARA PINTU A", lat: 3.128419, lon: 101.642747 };
const sentral = { stop_id: "1001511", name: "KL SENTRAL", lat: 3.133649, lon: 101.685557 };

function database(includeOtherBus) {
  const routes = [
    { id: "T815", stops: [campus, phileo] },
    ...(includeOtherBus ? [{ id: "BUS-OTHER", stops: [campus, sentral] }] : []),
  ];
  const stops = [campus, phileo, sentral].map((stop) => ({
    ...stop,
    route_keys: JSON.stringify(routes.filter((route) => route.stops.includes(stop)).map(({ id }) => id)),
  }));
  const calendar = [{
    service_id: "daily", start_date: "20200101", end_date: "20991231",
    sunday: "1", monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1", saturday: "1",
  }];
  return {
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          if (sql.includes("FROM polls")) return { t: null };
          const route = routes.find(({ id }) => id === args[0]);
          return {
            route_key: route.id, live_route_id: route.id, category: "rapid-bus-kl",
            name: route.id,
            data: JSON.stringify({
              pattern: route.stops.map(({ stop_id }) => stop_id),
              trips: [{ trip_id: "trip", service: "daily", start: 33000, offs: [0, 600], freq: [] }],
            }),
          };
        },
        async all() {
          if (sql.includes("FROM network_calendars")) {
            return { results: [{ category: "rapid-bus-kl", data: JSON.stringify({ calendar }) }] };
          }
          if (sql.includes("FROM poll_snapshots")) return { results: [] };
          const results = sql.includes("BETWEEN")
            ? stops.filter(({ lat, lon }) => lat >= args[0] && lat <= args[1] && lon >= args[2] && lon <= args[3])
            : stops.filter(({ stop_id }) => args.includes(stop_id));
          return { results };
        },
      };
    },
  };
}

async function plan(t, includeOtherBus) {
  t.mock.method(Date, "now", () => Date.parse("2026-12-03T00:30:00Z"));
  const query = new URLSearchParams({
    flat: campus.lat, flon: campus.lon, tlat: sentral.lat, tlon: sentral.lon, deadline: "09:30",
  });
  const response = await handlePlanCoords(new Request("https://example.test/api/plan-coords?" + query), {
    DB: database(includeOtherBus),
  });
  return response.json();
}

test("KK Kelima with no direct bus offers T815 and MRT guidance to KL Sentral", async (t) => {
  const result = await plan(t, false);
  assert.equal(result.verdict, "Bus + rail connections");
  assert.equal(result.routes.length, 0);
  const { bus, rail } = result.connections[0];
  assert.equal(bus.route_id, "T815");
  assert.equal(bus.board_stop.stop_id, campus.stop_id);
  assert.equal(bus.alight_stop.stop_id, phileo.stop_id);
  assert.equal(rail.alight_station, "Muzium Negara");
  assert.match(rail.final_walk, /KL Sentral/);
  assert.equal(Object.hasOwn(rail, "arrival_at"), false);
});

test("a direct route other than T815 stays visible beside the transfer", async (t) => {
  const result = await plan(t, true);
  assert.deepEqual(result.routes.map(({ route_id }) => route_id), ["BUS-OTHER"]);
  assert.equal(result.connections.length, 1);
});
