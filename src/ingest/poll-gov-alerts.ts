import type pg from "pg";
import { recordFailure, recordSuccess } from "./feed-health.js";
import {
  fetchGovAlertsFeed,
  normaliseGovAlerts,
  parseGovAlerts,
  SOURCE,
} from "./gov-alerts.js";
import type { PollResult } from "./poll-ea-flood.js";
import { type Change, syncEvents } from "./sync-events.js";

type Fetch = typeof fetch;

/** One poll of the Emergency Alerts feed; a failure changes nothing and is recorded. */
export async function pollGovAlerts(
  db: pg.ClientBase,
  fetchFn: Fetch = fetch,
): Promise<PollResult> {
  let changes: Change[];
  try {
    const events = normaliseGovAlerts(
      parseGovAlerts(await fetchGovAlertsFeed(fetchFn)),
    );
    changes = await syncEvents(db, SOURCE, events);
  } catch (err) {
    await recordFailure(db, SOURCE, err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  await recordSuccess(db, SOURCE);
  return { ok: true, changes };
}
