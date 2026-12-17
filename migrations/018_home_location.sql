-- The exact spot of a person's home, set only when they choose to (postcodes on the edge of
-- a flood area). One point, nothing else; it goes when the subscription goes.
ALTER TABLE subscriptions
  ADD COLUMN home_location geography (Point, 4326),
  ADD COLUMN home_set_at timestamptz;
