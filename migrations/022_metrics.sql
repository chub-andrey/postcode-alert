-- Metrics (SPEC section 7). Nothing here links back to a person.

-- One row per message sent to someone: what kind, and on which channel.
CREATE TABLE sent_messages (
  kind    text NOT NULL,
  channel text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sent_messages_sent_at_idx ON sent_messages (sent_at);

-- Polls per data source per UK day, for feed uptime.
CREATE TABLE feed_poll_days (
  source text NOT NULL,
  day    date NOT NULL,
  ok     integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  PRIMARY KEY (source, day)
);
