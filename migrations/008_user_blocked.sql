-- Set when the channel says the person can no longer be reached (e.g. they blocked the bot).
-- We stop sending until they come back (e.g. press Start again).
ALTER TABLE users ADD COLUMN blocked_at timestamptz;
