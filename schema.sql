-- Bas Hantu — D1 schema
--
-- trip_sightings: one compact record per (service_date, trip_id).
-- We never store individual GPS pings; each sighted poll updates
-- last_seen/last position and bumps the observation count.

CREATE TABLE IF NOT EXISTS trip_sightings (
  service_date  TEXT    NOT NULL,          -- Malaysia civil date, YYYY-MM-DD
  trip_id       TEXT    NOT NULL,
  route_id      TEXT    NOT NULL DEFAULT '',
  first_seen_ts INTEGER NOT NULL,          -- unix seconds
  last_seen_ts  INTEGER NOT NULL,          -- unix seconds
  last_lat      REAL,                     -- last known position
  last_lon      REAL,
  observations  INTEGER NOT NULL DEFAULT 0, -- polls in which the trip appeared
  PRIMARY KEY (service_date, trip_id)
);

CREATE INDEX IF NOT EXISTS idx_sightings_date_route
  ON trip_sightings (service_date, route_id);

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
