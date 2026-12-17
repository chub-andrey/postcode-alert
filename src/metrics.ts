import type pg from "pg";
import { FEEDS } from "./feeds.js";
import { SOURCE as FLOOD_SOURCE } from "./ingest/ea-flood.js";
import type { UserAction } from "./activity.js";
import type { MessageKind } from "./notify/send.js";

// The numbers SPEC section 7 asks for: users, postcodes, messages sent by kind and
// channel, and how well each feed worked. Counted over whole UK days.

export interface Metrics {
  /** First and last UK day counted (YYYY-MM-DD); days is 0 when none is yet. */
  from: string;
  to: string;
  days: number;
  /** The UK day counting began (its first, partial day is never counted), if it has. */
  countingSince: string | null;
  /** Never counting the maintainer's own chat. */
  users: { active: number; joined: number; blocked: number };
  /** People who used the bot themselves (opened /status, added or removed a postcode). */
  activity: {
    people: number;
    actions: { action: UserAction; count: number }[];
  };
  postcodes: { total: number; byCountry: { country: string; count: number }[] };
  sent: { kind: MessageKind; channel: string; count: number }[];
  feeds: { name: string; ok: number; failed: number }[];
  /** Flood polls made against those expected (one per 5-minute round): is the bot running? */
  rounds: { made: number; expected: number };
}

const ROUNDS_PER_DAY = 24 * 12;

/** UK calendar date of a moment, YYYY-MM-DD. */
export function ukDate(when: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(
    when,
  );
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** The 7 whole UK days before today. */
export async function weekMetrics(
  db: pg.ClientBase,
  now: Date = new Date(),
): Promise<Metrics> {
  const to = addDays(ukDate(now), -1);
  const since = await db.query<{ day: string | null }>(
    "SELECT min(day)::text AS day FROM feed_poll_days",
  );
  const countingSince = since.rows[0]?.day ?? null;
  // Days before counting began are unknown, not an outage: leave them out.
  const firstWhole = countingSince ? addDays(countingSince, 1) : addDays(to, 1);
  const weekStart = addDays(to, -6);
  const from = firstWhole > weekStart ? firstWhole : weekStart;
  const days =
    from > to
      ? 0
      : Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

  const users = await db.query<{
    active: string;
    joined: string;
    blocked: string;
  }>(
    `SELECT
       count(*) FILTER (WHERE blocked_at IS NULL
         AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id)) AS active,
       count(*) FILTER (WHERE (created_at AT TIME ZONE 'Europe/London')::date
         BETWEEN $1 AND $2) AS joined,
       count(*) FILTER (WHERE blocked_at IS NOT NULL) AS blocked
     FROM users u WHERE NOT u.is_maintainer`,
    [from, to],
  );
  // A person's row keeps only their latest activity: anyone active since the week began.
  const activePeople = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM users
     WHERE NOT is_maintainer AND (last_active_at AT TIME ZONE 'Europe/London')::date >= $1`,
    [from],
  );
  const actions = await db.query<{ action: UserAction; count: number }>(
    `SELECT action, count(*)::int AS count FROM user_actions
     WHERE (at AT TIME ZONE 'Europe/London')::date BETWEEN $1 AND $2
     GROUP BY 1 ORDER BY 2 DESC, 1`,
    [from, to],
  );
  const postcodes = await db.query<{ country: string; count: string }>(
    `SELECT coalesce(s.country, 'Unknown') AS country, count(*) AS count
     FROM subscriptions s JOIN users u ON u.id = s.user_id
     WHERE u.blocked_at IS NULL AND NOT u.is_maintainer
     GROUP BY 1 ORDER BY 2 DESC, 1`,
  );
  const sent = await db.query<{
    kind: MessageKind;
    channel: string;
    count: string;
  }>(
    `SELECT kind, channel, count(*) AS count FROM sent_messages
     WHERE (sent_at AT TIME ZONE 'Europe/London')::date BETWEEN $1 AND $2
     GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2`,
    [from, to],
  );
  const polls = await db.query<{ source: string; ok: string; failed: string }>(
    `SELECT source, sum(ok) AS ok, sum(failed) AS failed FROM feed_poll_days
     WHERE day BETWEEN $1 AND $2 GROUP BY source`,
    [from, to],
  );
  const pollsOf = (source: string) => {
    const row = polls.rows.find((r) => r.source === source);
    return { ok: Number(row?.ok ?? 0), failed: Number(row?.failed ?? 0) };
  };

  const u = users.rows[0]!;
  const flood = pollsOf(FLOOD_SOURCE);
  return {
    from,
    to,
    days,
    countingSince,
    users: {
      active: Number(u.active),
      joined: Number(u.joined),
      blocked: Number(u.blocked),
    },
    activity: { people: activePeople.rows[0]!.n, actions: actions.rows },
    postcodes: {
      total: postcodes.rows.reduce((n, r) => n + Number(r.count), 0),
      byCountry: postcodes.rows.map((r) => ({
        country: r.country,
        count: Number(r.count),
      })),
    },
    sent: sent.rows.map((r) => ({ ...r, count: Number(r.count) })),
    feeds: FEEDS.map((f) => ({ name: f.name, ...pollsOf(f.source) })),
    rounds: { made: flood.ok + flood.failed, expected: days * ROUNDS_PER_DAY },
  };
}
