import type pg from "pg";

// Records whether each data source is working (SPEC: feed health).
// Times come from this process's clock, never the database's: the two can drift apart
// (a database in a virtual machine lags after the computer sleeps), and every check
// compares these times with this process's clock.

export async function recordSuccess(
  db: pg.ClientBase,
  source: string,
  at: Date = new Date(),
): Promise<void> {
  await db.query(
    `INSERT INTO feed_health (source, last_success_at, consecutive_failures)
     VALUES ($1, $2, 0)
     ON CONFLICT (source) DO UPDATE SET last_success_at = $2, consecutive_failures = 0`,
    [source, at],
  );
  await countPoll(db, source, "ok", at);
}

export async function recordFailure(
  db: pg.ClientBase,
  source: string,
  error: unknown,
  at: Date = new Date(),
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await db.query(
    `INSERT INTO feed_health (source, last_failure_at, last_error, consecutive_failures)
     VALUES ($1, $3, $2, 1)
     ON CONFLICT (source) DO UPDATE SET last_failure_at = $3, last_error = $2,
       consecutive_failures = feed_health.consecutive_failures + 1`,
    [source, message, at],
  );
  await countPoll(db, source, "failed", at);
}

/** Adds one poll to today's count for the source, for weekly uptime. */
async function countPoll(
  db: pg.ClientBase,
  source: string,
  outcome: "ok" | "failed",
  at: Date,
): Promise<void> {
  await db.query(
    `INSERT INTO feed_poll_days (source, day, ${outcome})
     VALUES ($1, ($2::timestamptz AT TIME ZONE 'Europe/London')::date, 1)
     ON CONFLICT (source, day) DO UPDATE SET ${outcome} = feed_poll_days.${outcome} + 1`,
    [source, at],
  );
}
