import type pg from "pg";
import { recordFailure, recordSuccess } from "./feed-health.js";
import type { PollResult } from "./poll-ea-flood.js";
import { type Change, syncEvents } from "./sync-events.js";
import {
  fetchUkpnPowerCuts,
  normaliseUkpnPowerCut,
  SOURCE,
} from "./ukpn-power-cuts.js";

type Fetch = typeof fetch;

/**
 * One poll of UKPN power cuts. Any failure changes no events and is recorded in feed_health,
 * so an outage of the feed never looks like power coming back.
 */
export async function pollUkpnPowerCuts(
  db: pg.ClientBase,
  fetchFn: Fetch = fetch,
): Promise<PollResult> {
  let changes: Change[];
  try {
    const events = (await fetchUkpnPowerCuts(fetchFn))
      .map(normaliseUkpnPowerCut)
      .filter((e) => e !== null);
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
