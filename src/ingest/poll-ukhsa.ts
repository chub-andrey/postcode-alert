import type pg from "pg";
import { recordFailure, recordSuccess } from "./feed-health.js";
import type { PollResult } from "./poll-ea-flood.js";
import { type Change, syncEvents } from "./sync-events.js";
import {
  fetchHealthAlerts,
  type HealthAlertKind,
  normaliseHealthAlerts,
  SOURCES,
} from "./ukhsa-health-alerts.js";

type Fetch = typeof fetch;

/** One poll of UKHSA cold or heat alerts; a failure changes nothing and is recorded. */
export async function pollHealthAlerts(
  db: pg.ClientBase,
  kind: HealthAlertKind,
  fetchFn: Fetch = fetch,
  now: Date = new Date(),
): Promise<PollResult> {
  const source = SOURCES[kind];
  let changes: Change[];
  try {
    const events = normaliseHealthAlerts(
      await fetchHealthAlerts(kind, fetchFn),
      now,
    );
    changes = await syncEvents(db, source, events);
  } catch (err) {
    await recordFailure(db, source, err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  await recordSuccess(db, source);
  return { ok: true, changes };
}
