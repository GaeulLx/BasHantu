-- Bas Hantu — D1 schema
--
-- poll_snapshots: one row per successful poll. `vehicles` holds a
-- compact JSON array of [vehicle_id, trip_id, route_id, lat, lon, ts]
-- per bus. Sightings/ghost history is derived from these snapshots,
-- so the write cost per poll is one row regardless of fleet size.
--
-- trip_sightings is retained (read-only) from the earlier recorder
-- design; the worker no longer upserts into it.

CREATE TABLE IF NOT EXISTS poll_snapshots (
  poll_ts      INTEGER PRIMARY KEY,       -- unix seconds, feed poll time
  service_date TEXT    NOT NULL,          -- Malaysia civil date, YYYY-MM-DD
  vehicles     TEXT    NOT NULL           -- compact JSON array
);

CREATE INDEX IF NOT EXISTS idx_snapshots_date
  ON poll_snapshots (service_date, poll_ts);

-- polls: one row per cron run, success or failure. The gap between
-- consecutive polls (or failed rows) tells the app which hours have
-- real recording coverage, and powers "based on X hours of data".

CREATE TABLE IF NOT EXISTS polls (
  poll_ts       INTEGER PRIMARY KEY,       -- unix seconds, run start
  ok            INTEGER NOT NULL,          -- 1 feed fetched+stored, 0 failed
  vehicle_count INTEGER,                   -- distinct trips written (null on failure)
  error         TEXT                       -- short message, null on success
);

CREATE INDEX IF NOT EXISTS idx_polls_ts ON polls (poll_ts DESC);
