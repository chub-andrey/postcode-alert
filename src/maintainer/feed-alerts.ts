import type pg from "pg";
import { FEEDS } from "../feeds.js";
import { feedBackMessage, feedDownMessage } from "../messages/maintainer.js";

// Tells the maintainer when a feed goes down and when it works again, once each.
// "Down": several failures in a row, or no success for longer than the feed allows.

/** Failures in a row that count as down even before the feed goes stale. */
const FAILURES_TO_ALERT = 3;

/** Sends one message to the maintainer; throws if it could not be sent. */
export type MaintainerSend = (text: string) => Promise<void>;

interface HealthRow {
  source: string;
  last_success_at: Date | null;
  last_failure_at: Date | null;
  last_error: string | null;
  consecutive_failures: number;
  down_alerted_at: Date | null;
}

/**
 * awakeSince: when the bot last started or woke after the computer slept. A feed is
 * judged quiet only on time the bot was running: while it was stopped or asleep
 * nothing polled, and that is not the feed's fault.
 */
export async function checkFeeds(
  db: pg.ClientBase,
  send: MaintainerSend,
  now: Date = new Date(),
  awakeSince: Date | null = null,
): Promise<{ down: string[]; recovered: string[] }> {
  const rows = await db.query<HealthRow>(
    `SELECT source, last_success_at, last_failure_at, last_error, consecutive_failures,
            down_alerted_at
     FROM feed_health`,
  );
  const result = { down: [] as string[], recovered: [] as string[] };
  for (const feed of FEEDS) {
    const h = rows.rows.find((r) => r.source === feed.source);
    if (!h) continue; // never polled (e.g. no key): the bot logs that at start
    const last = h.last_success_at ?? h.last_failure_at;
    const since = last && awakeSince && awakeSince > last ? awakeSince : last;
    const stale =
      since !== null && now.getTime() - since.getTime() > feed.staleMs;
    const down = h.consecutive_failures >= FAILURES_TO_ALERT || stale;

    if (down && !h.down_alerted_at) {
      const sent = await trySend(
        send,
        feedDownMessage(
          feed.name,
          h.last_success_at,
          h.consecutive_failures,
          h.last_error,
          now,
        ),
      );
      if (!sent) continue; // try again next round
      await db.query(
        "UPDATE feed_health SET down_alerted_at = $2 WHERE source = $1",
        [feed.source, now],
      );
      result.down.push(feed.source);
    } else if (!down && h.down_alerted_at) {
      const sent = await trySend(
        send,
        feedBackMessage(feed.name, h.down_alerted_at, now),
      );
      if (!sent) continue;
      await db.query(
        "UPDATE feed_health SET down_alerted_at = NULL WHERE source = $1",
        [feed.source],
      );
      result.recovered.push(feed.source);
    }
  }
  return result;
}

async function trySend(send: MaintainerSend, text: string): Promise<boolean> {
  try {
    await send(text);
    return true;
  } catch (err) {
    console.warn("Could not message the maintainer:", err);
    return false;
  }
}
