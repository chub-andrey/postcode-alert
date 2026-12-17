import type pg from "pg";

// Records whether each data source is working (SPEC: feed health).

export async function recordSuccess(
  db: pg.ClientBase,
  source: string,
): Promise<void> {
  await db.query(
    `INSERT INTO feed_health (source, last_success_at, consecutive_failures)
     VALUES ($1, now(), 0)
     ON CONFLICT (source) DO UPDATE SET last_success_at = now(), consecutive_failures = 0`,
    [source],
  );
  await countPoll(db, source, "ok");
}

export async function recordFailure(
  db: pg.ClientBase,
  source: string,
  error: unknown,
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await db.query(
    `INSERT INTO feed_health (source, last_failure_at, last_error, consecutive_failures)
     VALUES ($1, now(), $2, 1)
     ON CONFLICT (source) DO UPDATE SET last_failure_at = now(), last_error = $2,
       consecutive_failures = feed_health.consecutive_failures + 1`,
    [source, message],
  );
  await countPoll(db, source, "failed");
}

/** Adds one poll to today's count for the source, for weekly uptime. */
async function countPoll(
  db: pg.ClientBase,
  source: string,
  outcome: "ok" | "failed",
): Promise<void> {
  await db.query(
    `INSERT INTO feed_poll_days (source, day, ${outcome})
     VALUES ($1, (now() AT TIME ZONE 'Europe/London')::date, 1)
     ON CONFLICT (source, day) DO UPDATE SET ${outcome} = feed_poll_days.${outcome} + 1`,
    [source],
  );
}
