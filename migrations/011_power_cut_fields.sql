-- Homes without power, as each operator reports it, stored once in our own shape so
-- notifications and /status do not read each operator's raw payload. The planned end of
-- work goes in the existing events.valid_to.
ALTER TABLE events ADD COLUMN homes_off integer;
