-- One row per data source: when it last worked, and when and why it last failed.
CREATE TABLE feed_health (
  source               text PRIMARY KEY,
  last_success_at      timestamptz,
  last_failure_at      timestamptz,
  last_error           text,
  consecutive_failures integer NOT NULL DEFAULT 0
);
