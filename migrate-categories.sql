-- One-time migration: add category column to polls and poll_snapshots,
-- backfilling existing rows as rapid-bus-kl. wrangler --file executes
-- statements as one atomic batch, so no explicit BEGIN TRANSACTION.
CREATE TABLE polls_new (
  poll_ts       INTEGER NOT NULL,
  category      TEXT    NOT NULL,
  ok            INTEGER NOT NULL,
  vehicle_count INTEGER,
  error         TEXT,
  PRIMARY KEY (poll_ts, category)
);
INSERT INTO polls_new SELECT poll_ts, 'rapid-bus-kl', ok, vehicle_count, error FROM polls;
DROP TABLE polls;
ALTER TABLE polls_new RENAME TO polls;

CREATE TABLE poll_snapshots_new (
  poll_ts      INTEGER NOT NULL,
  category     TEXT    NOT NULL,
  service_date TEXT    NOT NULL,
  vehicles     TEXT    NOT NULL,
  PRIMARY KEY (poll_ts, category)
);
INSERT INTO poll_snapshots_new SELECT poll_ts, 'rapid-bus-kl', service_date, vehicles FROM poll_snapshots;
DROP TABLE poll_snapshots;
ALTER TABLE poll_snapshots_new RENAME TO poll_snapshots;

CREATE INDEX idx_polls_ts ON polls (poll_ts DESC);
CREATE INDEX idx_snapshots_date ON poll_snapshots (service_date, poll_ts);
