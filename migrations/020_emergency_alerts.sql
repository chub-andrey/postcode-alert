-- Emergency Alerts (gov.uk/alerts): the government's alerts to phones, forwarded by area name.
ALTER TABLE events DROP CONSTRAINT events_type_check;
ALTER TABLE events ADD CONSTRAINT events_type_check
  CHECK (type IN ('flood', 'power_cut', 'weather', 'air_quality', 'emergency_alert'));
