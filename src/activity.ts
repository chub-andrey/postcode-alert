import type pg from "pg";

// Who still uses the bot, counted without keeping what they did: a person's row has only
// when they were last active; each action is counted with no link to them. The
// maintainer's own chat is left out of every count.

export type UserAction = "status" | "postcode_added" | "postcode_removed";

export async function recordActivity(
  db: pg.ClientBase,
  userId: string,
  action: UserAction,
  at: Date = new Date(),
): Promise<void> {
  const user = await db.query<{ is_maintainer: boolean }>(
    "UPDATE users SET last_active_at = $2 WHERE id = $1 RETURNING is_maintainer",
    [userId, at],
  );
  if (!user.rows[0] || user.rows[0].is_maintainer) return;
  await db.query("INSERT INTO user_actions (action, at) VALUES ($1, $2)", [
    action,
    at,
  ]);
}

/** True once per person, the first time they add a postcode (never for the maintainer). */
export async function isFirstPostcode(
  db: pg.ClientBase,
  userId: string,
  at: Date = new Date(),
): Promise<boolean> {
  const user = await db.query<{ is_maintainer: boolean }>(
    `UPDATE users SET first_postcode_at = $2
     WHERE id = $1 AND first_postcode_at IS NULL RETURNING is_maintainer`,
    [userId, at],
  );
  return !!user.rows[0] && !user.rows[0].is_maintainer;
}

/** Marks the maintainer's chat (and only it), so the numbers leave it out. */
export async function markMaintainer(
  db: pg.ClientBase,
  channel: string,
  channelUserId: string | undefined,
): Promise<void> {
  await db.query(
    `UPDATE users SET is_maintainer = NOT is_maintainer
     WHERE is_maintainer <> coalesce(channel = $1 AND channel_user_id = $2, false)`,
    [channel, channelUserId ?? null],
  );
}

/** People receiving alerts, not counting the maintainer. */
export async function peopleCount(db: pg.ClientBase): Promise<number> {
  const n = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM users u
     WHERE NOT u.is_maintainer AND u.blocked_at IS NULL
       AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id)`,
  );
  return n.rows[0]!.n;
}
