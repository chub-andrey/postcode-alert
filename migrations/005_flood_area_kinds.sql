-- EA has two kinds of flood area:
--   alert    Flood Alert Area: wide; flooding of land and roads is possible
--   warning  Flood Warning Area: narrow; homes and businesses are expected to flood
ALTER TABLE flood_areas ADD COLUMN kind text CHECK (kind IN ('alert', 'warning'));
-- Warning area codes have "FW" after the three-digit prefix (e.g. 063FWT23WestminC).
UPDATE flood_areas SET kind = CASE WHEN id ~ '^\d{3}FW' THEN 'warning' ELSE 'alert' END;
ALTER TABLE flood_areas ALTER COLUMN kind SET NOT NULL;

-- Record which kind of area a postcode is in. Old "in_area" rows are checked again.
ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_flood_status_check;
UPDATE subscriptions SET flood_status = 'unknown' WHERE flood_status = 'in_area';
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_flood_status_check
  CHECK (flood_status IN ('unknown', 'in_warning_area', 'in_alert_area', 'not_in_area', 'unavailable'));
