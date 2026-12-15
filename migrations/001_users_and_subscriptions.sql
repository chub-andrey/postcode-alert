CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE users (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  channel           text NOT NULL CHECK (channel IN ('telegram', 'push', 'whatsapp')),
  channel_user_id   text NOT NULL,
  language          text NOT NULL DEFAULT 'en',
  quiet_hours_start time,
  quiet_hours_end   time,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, channel_user_id),
  CHECK ((quiet_hours_start IS NULL) = (quiet_hours_end IS NULL))
);

CREATE TABLE subscriptions (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  postcode   text NOT NULL,
  label      text NOT NULL,
  location   geography (Point, 4326) NOT NULL,
  district   text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, postcode),
  UNIQUE (user_id, label)
);

CREATE INDEX subscriptions_location_idx ON subscriptions USING gist (location);
