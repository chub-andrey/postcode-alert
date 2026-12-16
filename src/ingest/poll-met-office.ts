import type pg from "pg";
import { recordFailure, recordSuccess } from "./feed-health.js";
import {
  fetchMetOfficeFeed,
  fetchMetOfficeWarnings,
  normaliseMetOfficeWarning,
  SOURCE,
} from "./met-office-warnings.js";
import type { PollResult } from "./poll-ea-flood.js";
import { type Change, syncEvents } from "./sync-events.js";

type Fetch = typeof fetch;

/** Fetch the snapshot again at least this often, even if the feed says nothing changed. */
const REFRESH_MS = 30 * 60_000;

/** What the poller remembers between runs, so it fetches the snapshot only on change. */
export interface MetOfficePollState {
  issuedUrl: string | null;
  fetchedAt: number;
}

export function newMetOfficePollState(): MetOfficePollState {
  return { issuedUrl: null, fetchedAt: 0 };
}

/**
 * One poll of Met Office warnings: the feed every time, the warnings only when the feed
 * points at a new snapshot (or every 30 minutes). Failures change no events and are
 * recorded in feed_health, so an outage never looks like warnings being cancelled.
 */
export async function pollMetOfficeWarnings(
  db: pg.ClientBase,
  apiKey: string,
  state: MetOfficePollState,
  fetchFn: Fetch = fetch,
  now: () => number = Date.now,
): Promise<PollResult> {
  let changes: Change[] = [];
  try {
    const feed = await fetchMetOfficeFeed(apiKey, fetchFn);
    if (
      feed.issuedUrl !== state.issuedUrl ||
      now() - state.fetchedAt >= REFRESH_MS
    ) {
      const events = (
        await fetchMetOfficeWarnings(feed.issuedUrl, apiKey, fetchFn)
      ).map(normaliseMetOfficeWarning);
      // The snapshot is complete: a warning missing from it has been cancelled or expired.
      changes = await syncEvents(db, SOURCE, events, { missedToEnd: 1 });
      state.issuedUrl = feed.issuedUrl;
      state.fetchedAt = now();
    }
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
