-- The river gauge shown with flood messages for each flood area, looked up once and refreshed
-- monthly. station_id is null when the area has no EA level gauge on its river nearby.
CREATE TABLE flood_area_gauges (
  area_id       text PRIMARY KEY,
  station_id    text,
  station_label text,
  river         text,
  measure_id    text,
  typical_low   double precision,
  typical_high  double precision,
  checked_at    timestamptz NOT NULL
);

-- The latest reading, refreshed every round while the area has a warning in force, so a flood
-- message never waits for EA.
ALTER TABLE flood_area_gauges
  ADD COLUMN level_metres double precision,
  ADD COLUMN level_at     timestamptz,
  ADD COLUMN level_trend  text CHECK (level_trend IN ('rising', 'falling', 'steady'));
