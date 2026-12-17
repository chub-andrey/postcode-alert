-- What the official maps say about a home's spot, worked out when it is saved: the EA's
-- long-term risk band there, the ground height there, and at the nearest flood area edge.
ALTER TABLE subscriptions
  ADD COLUMN home_risk_band text,
  ADD COLUMN home_ground_m real,
  ADD COLUMN edge_ground_m real,
  ADD COLUMN edge_metres real,
  ADD COLUMN home_risk_checked_at timestamptz;

-- A new home spot needs a new check.
CREATE FUNCTION clear_home_risk() RETURNS trigger AS $$
BEGIN
  IF NEW.home_location IS DISTINCT FROM OLD.home_location THEN
    NEW.home_risk_band := NULL;
    NEW.home_ground_m := NULL;
    NEW.edge_ground_m := NULL;
    NEW.edge_metres := NULL;
    NEW.home_risk_checked_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER subscriptions_clear_home_risk
  BEFORE UPDATE OF home_location ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION clear_home_risk();
