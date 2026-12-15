-- Flood areas published by the Environment Agency, cached with their outlines.
CREATE TABLE flood_areas (
  id          text PRIMARY KEY,                  -- EA code, e.g. 063FWT23WestminC
  label       text NOT NULL,
  description text,
  county      text,
  geometry    geography (Geometry, 4326),        -- null until the polygon is fetched
  fetched_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX flood_areas_geometry_idx ON flood_areas USING gist (geometry);

-- Anything users may be alerted about, from any source, normalised to one shape.
CREATE TABLE events (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source         text NOT NULL,                  -- e.g. 'ea_flood', 'ukpn'
  source_id      text NOT NULL,                  -- the source's own id, e.g. EA flood area code
  type           text NOT NULL CHECK (type IN ('flood', 'power_cut', 'weather', 'air_quality')),
  severity       text NOT NULL,                  -- e.g. 'flood_alert', 'flood_warning', 'severe_flood_warning'
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  version        integer NOT NULL DEFAULT 1,     -- bumped only on changes users are told about
  title          text NOT NULL,
  details        text,
  cause          text,
  etr            timestamptz,                    -- estimated restoration time (power cuts)
  geometry       geography (Geometry, 4326),     -- area affected, when given as a shape
  postcodes      text[],                         -- area affected, when given as postcodes
  valid_from     timestamptz,
  valid_to       timestamptz,
  raw            jsonb NOT NULL,                 -- latest payload exactly as received
  first_seen_at  timestamptz NOT NULL DEFAULT now(),
  last_seen_at   timestamptz NOT NULL DEFAULT now(),
  missed_fetches integer NOT NULL DEFAULT 0,     -- successful fetches in a row without this event
  ended_at       timestamptz,
  CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);

-- At most one active event per source item; a warning raised again later is a new event.
CREATE UNIQUE INDEX events_active_source_key ON events (source, source_id) WHERE status = 'active';
CREATE INDEX events_geometry_idx ON events USING gist (geometry);

-- What was sent to whom: never send the same event version twice to one subscription.
CREATE TABLE deliveries (
  event_id        bigint NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  subscription_id bigint NOT NULL REFERENCES subscriptions (id) ON DELETE CASCADE,
  version         integer NOT NULL,
  channel         text NOT NULL,
  sent_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, subscription_id, version)
);

CREATE INDEX deliveries_subscription_id_idx ON deliveries (subscription_id);
