-- Country from postcodes.io: flood alerts come from the Environment Agency, England only.
ALTER TABLE subscriptions ADD COLUMN country text;

-- Is this postcode within 500 m of an EA flood area?
--   unknown      not checked yet, or EA did not answer; checked again later
--   in_area      yes: show the flood section and send flood alerts
--   not_in_area  no: hide the flood section and say why
--   unavailable  outside England: flood alerts are not available there yet
ALTER TABLE subscriptions
  ADD COLUMN flood_status text NOT NULL DEFAULT 'unknown'
  CHECK (flood_status IN ('unknown', 'in_area', 'not_in_area', 'unavailable'));
