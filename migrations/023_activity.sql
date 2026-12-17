-- Who still uses the bot (SPEC section 7), kept to the minimum.

-- On the person's own row, so /delete removes it with them.
ALTER TABLE users ADD COLUMN last_active_at timestamptz;
ALTER TABLE users ADD COLUMN first_postcode_at timestamptz;
-- The maintainer's own chat: left out of every number.
ALTER TABLE users ADD COLUMN is_maintainer boolean NOT NULL DEFAULT false;
UPDATE users u SET first_postcode_at = u.created_at
WHERE EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id);

-- One row per action, with no link to the person: counts only.
CREATE TABLE user_actions (
  action text NOT NULL,
  at     timestamptz NOT NULL
);
CREATE INDEX user_actions_at_idx ON user_actions (at);
