-- The estimated restoration time a person was told (power cuts), so a later message can say
-- when it moved. Power cut deliveries number their messages per event in `version`.
ALTER TABLE deliveries ADD COLUMN etr timestamptz;
