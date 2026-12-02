-- Bas Hantu — D1 schema
--
-- trip_sightings: one compact record per (service_date, trip_id, vehicle_id).
-- Several buses can run the same trip simultaneously on headway-based
-- routes, so vehicle_id is part of the key. We never store individual
-- GPS pings; each sighted poll updates last_seen/last position and
-- bumps the observation count.

CREATE TABLE IF NOT EXISTS trip_sightings (
  service_date  TEXT    NOT NULL,          -- Malaysia civil date, YYYY-MM-DD
  trip_id       TEXT    NOT NULL,
  vehicle_id    TEXT    NOT NULL DEFAULT '',
  route_id      TEXT    NOT NULL DEFAULT '',
  first_seen_ts INTEGER NOT NULL,          -- unix seconds
  last_seen_ts  INTEGER NOT NULL,          -- unix seconds
  last_lat      REAL,                     -- last known position
  last_lon      REAL,
  observations  INTEGER NOT NULL DEFAULT 0, -- polls in which the bus appeared
  PRIMARY KEY (service_date, trip_id, vehicle_id)
);

CREATE INDEX IF NOT EXISTS idx_sightings_date_route
  ON trip_sightings (service_date, route_id);

-- Migration: recorder originally keyed on (service_date, trip_id) only.
-- Copy existing rows into the new key shape, using a per-(date, trip)
-- row_number to keep vehicle_id unique ('' when it was the only bus).
CREATE TABLE IF NOT EXISTS trip_sightings_new (
  service_date  TEXT    NOT NULL,
  trip_id       TEXT    NOT NULL,
  vehicle_id    TEXT    NOT NULL DEFAULT '',
  route_id      TEXT    NOT NULL DEFAULT '',
  first_seen_ts INTEGER NOT NULL,
  last_seen_ts  INTEGER NOT NULL,
  last_lat      REAL,
  last_lon      REAL,
  observations  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (service_date, trip_id, vehicle_id)
);

INSERT OR IGNORE INTO trip_sightings_new
  SELECT service_date, trip_id,
         CASE WHEN rn = 1 THEN '' ELSE printf('legacy-%d', rn) END AS vehicle_id,
         route_id, first_seen_ts, last_seen_ts, last_lat, last_lon, observations
  FROM (
    SELECT *, ROW_NUMBER() OVER (
             PARTITION BY service_date, trip_id
             ORDER BY first_seen_ts) AS rn
    FROM trip_sightings
  );

DROP TABLE trip_sightings;
ALTER TABLE trip_sightings_new RENAME TO trip_sightings;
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
