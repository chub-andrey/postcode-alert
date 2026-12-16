-- When we told the maintainer a feed was down (null while it works), so each outage is
-- reported once, and its recovery too.
ALTER TABLE feed_health ADD COLUMN down_alerted_at timestamptz;

-- Jobs that run now and then (e.g. the monthly radio check): when each last ran.
CREATE TABLE maintenance_runs (
  name        text PRIMARY KEY,
  last_run_at timestamptz NOT NULL
);
