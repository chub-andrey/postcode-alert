-- Where a postcode is, as postcodes.io names it, to pick the local BBC radio station.
-- place_known is false for postcodes added before this; the bot fills them in.
ALTER TABLE subscriptions ADD COLUMN region text;
ALTER TABLE subscriptions ADD COLUMN admin_county text;
ALTER TABLE subscriptions ADD COLUMN admin_district text;
ALTER TABLE subscriptions ADD COLUMN place_known boolean NOT NULL DEFAULT false;
