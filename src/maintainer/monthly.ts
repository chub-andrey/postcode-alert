import type pg from "pg";
import {
  radioCheckFailedMessage,
  radioCheckMessage,
} from "../messages/maintainer.js";
import { fetchOfcomFm, radioChanges } from "../radio/check.js";
import { TRANSMITTERS } from "../radio/transmitters.js";
import type { MaintainerSend } from "./feed-alerts.js";

// Jobs that run about once a month, remembered in maintenance_runs across restarts.

const MONTH_MS = 30 * 86_400_000;
const DAY_MS = 86_400_000;

type Fetch = typeof fetch;

/** Runs the radio check if a month has passed; a failure is retried a day later. */
export async function monthlyRadioCheck(
  db: pg.ClientBase,
  send: MaintainerSend,
  now: Date = new Date(),
  fetchFn: Fetch = fetch,
): Promise<"ran" | "failed" | "not_due"> {
  const last = await db.query<{ last_run_at: Date }>(
    "SELECT last_run_at FROM maintenance_runs WHERE name = 'radio_check'",
  );
  const lastRun = last.rows[0]?.last_run_at;
  if (lastRun && now.getTime() - lastRun.getTime() < MONTH_MS) return "not_due";

  let text: string;
  let outcome: "ran" | "failed";
  try {
    text = radioCheckMessage(
      radioChanges(TRANSMITTERS, await fetchOfcomFm(fetchFn)),
    );
    outcome = "ran";
  } catch (err) {
    text = radioCheckFailedMessage(
      err instanceof Error ? err.message : String(err),
    );
    outcome = "failed";
  }
  try {
    await send(text);
  } catch (err) {
    console.warn("Could not message the maintainer:", err);
    return "failed";
  }
  // After a failure, pretend it ran a month ago less a day: it comes round again tomorrow.
  const runAt =
    outcome === "ran" ? now : new Date(now.getTime() - MONTH_MS + DAY_MS);
  await db.query(
    `INSERT INTO maintenance_runs (name, last_run_at) VALUES ('radio_check', $1)
     ON CONFLICT (name) DO UPDATE SET last_run_at = $1`,
    [runAt],
  );
  return outcome;
}
