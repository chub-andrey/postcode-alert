-- When the bot last sent this person a message on its own (an alert or a check-in), so the
-- monthly "all quiet" check-in goes only to people who have heard nothing for a month.
ALTER TABLE users ADD COLUMN last_pushed_at timestamptz;

-- Best guess for people already here: their last alert delivery (some are silent markers,
-- which only delays a first check-in).
UPDATE users u SET last_pushed_at = d.last
FROM (
  SELECT s.user_id, max(d.sent_at) AS last
  FROM deliveries d JOIN subscriptions s ON s.id = d.subscription_id
  GROUP BY s.user_id
) d
WHERE d.user_id = u.id;
