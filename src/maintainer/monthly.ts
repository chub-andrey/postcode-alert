import type pg from "pg";
import { ENTITLEMENTS } from "../entitlements.js";
import {
  entitlementsMessage,
  floodArchiveMessage,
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

/**
 * EA publishes the flood archive quarterly but sometimes skips a release (in December 2026
 * the newest still ended in June), so only remind once it is over two quarters behind.
 */
const ARCHIVE_STALE_DAYS = 200;

/** Once a month, reminds the maintainer to refresh data/flood-history.json if it is old. */
export async function monthlyFloodArchiveReminder(
  db: pg.ClientBase,
  send: MaintainerSend,
  coversTo: string,
  now: Date = new Date(),
): Promise<"sent" | "not_due"> {
  const ageDays = (now.getTime() - Date.parse(coversTo)) / DAY_MS;
  if (ageDays < ARCHIVE_STALE_DAYS) return "not_due";
  const last = await db.query<{ last_run_at: Date }>(
    "SELECT last_run_at FROM maintenance_runs WHERE name = 'flood_archive'",
  );
  const lastRun = last.rows[0]?.last_run_at;
  if (lastRun && now.getTime() - lastRun.getTime() < MONTH_MS) return "not_due";
  try {
    await send(floodArchiveMessage(coversTo));
  } catch (err) {
    console.warn("Could not message the maintainer:", err);
    return "not_due";
  }
  await db.query(
    `INSERT INTO maintenance_runs (name, last_run_at) VALUES ('flood_archive', $1)
     ON CONFLICT (name) DO UPDATE SET last_run_at = $1`,
    [now],
  );
  return "sent";
}

/**
 * Once a month after `validUntil` (1 April), reminds the maintainer to check the amounts in
 * src/entitlements.ts: Ofgem's power cut payments change every April, and the Cold Weather
 * Payment season dates every year.
 */
export async function monthlyEntitlementsReminder(
  db: pg.ClientBase,
  send: MaintainerSend,
  validUntil: string = ENTITLEMENTS.validUntil,
  now: Date = new Date(),
): Promise<"sent" | "not_due"> {
  if (now.getTime() < Date.parse(`${validUntil}T00:00:00Z`)) return "not_due";
  const last = await db.query<{ last_run_at: Date }>(
    "SELECT last_run_at FROM maintenance_runs WHERE name = 'entitlements'",
  );
  const lastRun = last.rows[0]?.last_run_at;
  if (lastRun && now.getTime() - lastRun.getTime() < MONTH_MS) return "not_due";
  try {
    await send(entitlementsMessage(ENTITLEMENTS.year, validUntil));
  } catch (err) {
    console.warn("Could not message the maintainer:", err);
    return "not_due";
  }
  await db.query(
    `INSERT INTO maintenance_runs (name, last_run_at) VALUES ('entitlements', $1)
     ON CONFLICT (name) DO UPDATE SET last_run_at = $1`,
    [now],
  );
  return "sent";
}
