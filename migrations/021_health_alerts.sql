-- UKHSA Cold-Health and Heat-Health Alerts, by region of England.
ALTER TABLE events DROP CONSTRAINT events_type_check;
ALTER TABLE events ADD CONSTRAINT events_type_check
  CHECK (type IN ('flood', 'power_cut', 'weather', 'air_quality', 'emergency_alert',
                  'cold_health', 'heat_health'));
