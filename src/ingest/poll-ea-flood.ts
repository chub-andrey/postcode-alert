import type pg from "pg";
import {
  fetchFloodWarnings,
  normaliseFloodWarning,
  SOURCE,
} from "./ea-flood.js";
import { recordFailure, recordSuccess } from "./feed-health.js";
import { type Change, syncEvents } from "./sync-events.js";

type Fetch = typeof fetch;

export type PollResult =
  { ok: true; changes: Change[] } | { ok: false; error: string };

/**
 * One poll of EA flood warnings. Any failure (network, HTTP, unexpected shape or severity)
 * changes no events and is recorded in feed_health, so an outage never ends a warning.
 */
export async function pollEaFloods(
  db: pg.ClientBase,
  fetchFn: Fetch = fetch,
): Promise<PollResult> {
  let changes: Change[];
  try {
    const events = (await fetchFloodWarnings(fetchFn)).map(
      normaliseFloodWarning,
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
