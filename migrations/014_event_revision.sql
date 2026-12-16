-- The source's own version of an item (e.g. Met Office warningVersion), when it has one:
-- a new revision is a change people are told about, like a new level.
ALTER TABLE events ADD COLUMN revision text;
