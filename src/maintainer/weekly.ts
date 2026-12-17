import type pg from "pg";
import { metricsMessage } from "../messages/maintainer.js";
import { weekMetrics } from "../metrics.js";
import type { MaintainerSend } from "./feed-alerts.js";

const WEEK_MS = 7 * 86_400_000;
// A little slack, so the report does not creep later by a round every week.
const SLACK_MS = 60 * 60_000;

/** Sends the week's numbers to the maintainer once a week (the first time straight away). */
export async function weeklyMetricsReport(
  db: pg.ClientBase,
  send: MaintainerSend,
  now: Date = new Date(),
): Promise<"sent" | "failed" | "not_due"> {
  const last = await db.query<{ last_run_at: Date }>(
    "SELECT last_run_at FROM maintenance_runs WHERE name = 'weekly_metrics'",
  );
  const lastRun = last.rows[0]?.last_run_at;
  if (lastRun && now.getTime() - lastRun.getTime() < WEEK_MS - SLACK_MS)
    return "not_due";
  try {
    await send(metricsMessage(await weekMetrics(db, now)));
  } catch (err) {
    console.warn("Could not send the weekly numbers:", err);
    return "failed";
  }
  await db.query(
    `INSERT INTO maintenance_runs (name, last_run_at) VALUES ('weekly_metrics', $1)
     ON CONFLICT (name) DO UPDATE SET last_run_at = $1`,
    [now],
  );
  return "sent";
}
