// Bas Hantu — seed the LOCAL D1 (wrangler dev) with test fixtures.
//
// CI (and any fresh clone) has an empty local D1: the status endpoints
// under e2e test need app_config timetables and network_calendars, or
// they 503 ("timetable not loaded") and the browser console shows
// errors. Fixtures are exact exports of the production config values.
//
// Run: node tools/seed-local-d1.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const fixtures = [
  { key: "t815_static", file: "tools/fixtures/t815_static.json", table: "app_config" },
  { key: "t789_static", file: "tools/fixtures/t789_static.json", table: "app_config" },
  { key: "rapid-bus-kl", file: "tools/fixtures/cal_rapid_bus_kl.json", table: "network_calendars" },
  { key: "rapid-bus-mrtfeeder", file: "tools/fixtures/cal_rapid_bus_mrtfeeder.json", table: "network_calendars" },
];

const now = Math.floor(Date.now() / 1000);
for (const f of fixtures) {
  if (!existsSync(f.file)) {
    console.error(`missing fixture ${f.file}`);
    process.exit(1);
  }
  const value = readFileSync(f.file, "utf8").trim();
  // values are JSON: only single quotes need escaping for SQLite
  const esc = value.replace(/'/g, "''");
  const sql = f.table === "network_calendars"
    ? `INSERT INTO network_calendars (category, data) VALUES ('${f.key}', '${esc}') ON CONFLICT (category) DO UPDATE SET data = excluded.data;`
    : `INSERT INTO app_config (key, value, updated_ts) VALUES ('${f.key}', '${esc}', ${now}) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_ts = excluded.updated_ts;`;
  // --file avoids all shell-quoting trouble with 20KB JSON payloads
  const tmp = join(tmpdir(), `bashantu-seed-${f.key}.sql`);
  writeFileSync(tmp, sql);
  try {
    execFileSync(
      "npx",
      ["wrangler", "d1", "execute", "bashantu", "--local", "--file", tmp],
      { stdio: ["ignore", "pipe", "inherit"], shell: true }
    );
    console.log(`seeded ${f.table}:${f.key} from ${f.file}`);
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
}
