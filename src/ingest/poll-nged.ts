import type pg from "pg";
import { recordFailure, recordSuccess } from "./feed-health.js";
import {
  fetchNgedPowerCuts,
  normalisePowerCut,
  SOURCE,
} from "./nged-power-cuts.js";
import { type Change, syncEvents } from "./sync-events.js";
import type { PollResult } from "./poll-ea-flood.js";

type Fetch = typeof fetch;

/**
 * One poll of NGED power cuts. Any failure changes no events and is recorded in feed_health,
 * so an outage of the feed never looks like power coming back.
 */
export async function pollNgedPowerCuts(
  db: pg.ClientBase,
  fetchFn: Fetch = fetch,
): Promise<PollResult> {
  let changes: Change[];
  try {
    const events = (await fetchNgedPowerCuts(fetchFn)).map(normalisePowerCut);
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
