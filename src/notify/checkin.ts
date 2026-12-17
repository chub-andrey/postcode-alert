import type pg from "pg";
import type { Channel } from "../channels/channel.js";
import { FEEDS } from "../feeds.js";
import { checkInMessage } from "../messages/checkin.js";
import { inQuietHours } from "./flood.js";
import { sendTo } from "./send.js";

// Monthly "all quiet" check-in (SPEC 12): to each person who has heard nothing from the bot
// for a month (no alert, no check-in) and has been with us that long.
// Only in the daytime, outside their quiet hours, and only while every feed works: telling
// someone all is quiet while a feed is down could be wrong.

export const CHECK_IN_AFTER_MS = 30 * 86_400_000;

const ukHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  hourCycle: "h23",
});
/** UK hours [from, to) when a check-in may go out. */
const DAYTIME = [10, 19] as const;

export interface CheckInResult {
  sent: number;
  held: number;
  failed: number;
}

interface Row {
  user_id: string;
  channel: string;
  channel_user_id: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  postcodes: { label: string; postcode: string }[];
}

export async function notifyCheckIns(
  db: pg.ClientBase,
  options: {
    channels: Record<string, Channel>;
    now?: Date;
    /** Feeds this bot polls; others (e.g. Met Office with no key) are not waited for. */
    feeds?: string[];
  },
): Promise<CheckInResult> {
  const now = options.now ?? new Date();
  const result: CheckInResult = { sent: 0, held: 0, failed: 0 };
  const hour = Number(ukHour.format(now));
  if (hour < DAYTIME[0] || hour >= DAYTIME[1]) return result;
  if (!(await allFeedsWorking(db, options.feeds))) return result;

  const due = await db.query<Row>(
    `SELECT u.id AS user_id, u.channel, u.channel_user_id,
            u.quiet_hours_start::text, u.quiet_hours_end::text,
            json_agg(json_build_object('label', s.label, 'postcode', s.postcode)
                     ORDER BY s.created_at, s.id) AS postcodes
     FROM users u JOIN subscriptions s ON s.user_id = u.id
     WHERE u.blocked_at IS NULL
       AND greatest(u.created_at, u.last_pushed_at) <= $1
     GROUP BY u.id
     ORDER BY u.id`,
    [new Date(now.getTime() - CHECK_IN_AFTER_MS)],
  );
  for (const row of due.rows) {
    if (inQuietHours(row.quiet_hours_start, row.quiet_hours_end, now)) {
      result.held++;
      continue;
    }
    // sendTo records last_pushed_at, so the next check-in is a month from now.
    const outcome = await sendTo(
      db,
      options.channels,
      row,
      "check_in",
      checkInMessage(row.postcodes),
    );
    result[outcome === "sent" ? "sent" : "failed"]++;
  }
  return result;
}

/** Every feed we poll has been polled, and none is down (see src/maintainer/feed-alerts.ts). */
async function allFeedsWorking(
  db: pg.ClientBase,
  polled?: string[],
): Promise<boolean> {
  const rows = await db.query<{ source: string; down: boolean }>(
    `SELECT source, down_alerted_at IS NOT NULL OR consecutive_failures > 0 AS down
     FROM feed_health`,
  );
  return FEEDS.filter(
    (f) => f.staleMs !== Infinity && (!polled || polled.includes(f.source)),
  ).every((f) => rows.rows.some((r) => r.source === f.source && !r.down));
}
