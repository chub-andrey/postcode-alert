-- Latest DEFRA air pollution forecast, one row per forecast point (~5,900), replaced each fetch.
CREATE TABLE aq_points (
  name       text PRIMARY KEY,
  location   geography(Point, 4326) NOT NULL,
  -- [{"date": "YYYY-MM-DD", "index": 1..10}, ...] for the next five days
  forecast   jsonb NOT NULL,
  issued_at  timestamptz NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX aq_points_location_idx ON aq_points USING gist (location);

-- The air quality level this person was last told about for this postcode; null when we
-- have not told them of anything (or told them it improved). Drives "raised" and "improving".
ALTER TABLE subscriptions
  ADD COLUMN aq_told text CHECK (aq_told IN ('high', 'very_high'));
