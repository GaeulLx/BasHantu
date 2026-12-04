-- Bas Hantu — D1 schema
--
-- poll_snapshots: one row per category per successful poll. `vehicles`
-- holds a compact JSON array of [vehicle_id, trip_id, route_id, lat,
-- lon, ts] per bus. Sightings/ghost history is derived from these
-- snapshots, so the write cost is one row regardless of fleet size.
--
-- trip_sightings is retained (read-only) from the earlier recorder
-- design; the worker no longer upserts into it.
--
-- Migration note: existing single-category tables were migrated via
-- migrate-categories.sql (category backfilled as rapid-bus-kl).

CREATE TABLE IF NOT EXISTS poll_snapshots (
  poll_ts      INTEGER NOT NULL,          -- unix seconds, feed poll time
  category     TEXT    NOT NULL,          -- rapid-bus-kl | rapid-bus-mrtfeeder
  service_date TEXT    NOT NULL,          -- Malaysia civil date, YYYY-MM-DD
  vehicles     TEXT    NOT NULL,          -- compact JSON array
  PRIMARY KEY (poll_ts, category)
);

CREATE INDEX IF NOT EXISTS idx_snapshots_date
  ON poll_snapshots (service_date, poll_ts);

-- Serves "WHERE category = ? ORDER BY poll_ts DESC LIMIT n" (the ghost
-- matcher + gap rule read path) with an index seek instead of a full
-- table scan — critical for D1's 5M rows-read/day free cap.
CREATE INDEX IF NOT EXISTS idx_snapshots_cat_ts
  ON poll_snapshots (category, poll_ts DESC);

-- polls: one row per category per cron run, success or failure. The gap
-- between consecutive polls (or failed rows) tells the app which hours
-- have real recording coverage, and powers "based on X hours of data".

CREATE TABLE IF NOT EXISTS polls (
  poll_ts       INTEGER NOT NULL,         -- unix seconds, run start
  category      TEXT    NOT NULL,         -- rapid-bus-kl | rapid-bus-mrtfeeder
  ok            INTEGER NOT NULL,         -- 1 feed fetched+stored, 0 failed
  vehicle_count INTEGER,                  -- vehicles written (null on failure)
  error         TEXT,                     -- short message, null on success
  PRIMARY KEY (poll_ts, category)
);

CREATE INDEX IF NOT EXISTS idx_polls_ts ON polls (poll_ts DESC);

-- Serves "MAX(poll_ts) WHERE category = ? AND ok = 1" (recorder-health
-- checks on every API request) without a full scan.
CREATE INDEX IF NOT EXISTS idx_polls_cat_ts ON polls (category, poll_ts DESC);
