import type pg from "pg";
import {
  isWeatherLevel,
  SOURCE,
  type WeatherLevel,
} from "../ingest/met-office-warnings.js";
import { type WeatherItem, weatherMessage } from "../messages/weather.js";
import {
  inQuietHours,
  type NotifyOptions,
  type NotifyResult,
} from "./flood.js";
import { HELP_BUTTON, sendTo } from "./send.js";

// Sends Met Office warning messages that are due, from state like the flood notifier:
// a new warning whose area covers the postcode, a new version or level of one already
// sent, an area that no longer covers the postcode, and a warning cancelled early.
// A warning that simply runs out is not worth a message.

/** Tell people a warning was cancelled for this long after it ended. */
const ENDED_WINDOW = "1 day";
/** Ending this close to its end time counts as running out, not as cancelled. */
const CANCELLED_BEFORE_MS = 15 * 60_000;

/** Delivery markers besides a level: why we stopped telling this person about it. */
const MOVED_AWAY = "moved_away";
const ENDED = "ended";

interface Row {
  event_id: string;
  version: number;
  severity: string;
  status: "active" | "ended";
  title: string;
  details: string | null;
  valid_from: Date;
  valid_to: Date;
  ended_at: Date | null;
  issued: string | null;
  change: string | null;
  types: string[] | null;
  covers: boolean;
  subscription_id: string;
  label: string;
  postcode: string;
  channel: string;
  channel_user_id: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  last_version: number | null;
  last_severity: string | null;
}

export async function notifyWeather(
  db: pg.ClientBase,
  options: NotifyOptions,
): Promise<NotifyResult> {
  const now = options.now ?? new Date();
  const rows = await db.query<Row>(
    `SELECT e.id AS event_id, e.version, e.severity, e.status, e.title, e.details,
            e.valid_from, e.valid_to, e.ended_at,
            e.raw->'properties'->>'issuedDate' AS issued,
            e.raw->'properties'->>'warningUpdateDescription' AS change,
            e.raw->'properties'->'weatherType' AS types,
            ST_Intersects(e.geometry, s.location) AS covers,
            s.id AS subscription_id, s.label, s.postcode,
            u.channel, u.channel_user_id,
            u.quiet_hours_start::text, u.quiet_hours_end::text,
            last.version AS last_version, last.severity AS last_severity
     FROM events e
     JOIN subscriptions s
       ON ST_Intersects(e.geometry, s.location)
       OR EXISTS (SELECT 1 FROM deliveries d WHERE d.event_id = e.id AND d.subscription_id = s.id)
     JOIN users u ON u.id = s.user_id AND u.blocked_at IS NULL
     LEFT JOIN LATERAL (
       SELECT d.version, d.severity FROM deliveries d
       WHERE d.event_id = e.id AND d.subscription_id = s.id
       ORDER BY d.version DESC, d.sent_at DESC LIMIT 1
     ) last ON true
     WHERE e.source = $1
       AND (e.status = 'active' OR e.ended_at > $2::timestamptz - $3::interval)
     ORDER BY s.id, e.id`,
    [SOURCE, now, ENDED_WINDOW],
  );

  const result: NotifyResult = { sent: 0, held: 0, failed: 0 };
  for (const row of rows.rows) {
    let decision: ReturnType<typeof decide>;
    try {
      decision = decide(row, now);
    } catch (err) {
      // One odd warning must not stop the others: count it as failed, retried next round.
      console.error(`Weather warning ${row.event_id} skipped:`, err);
      result.failed++;
      continue;
    }
    if (decision === null) continue;
    if (decision === "silent") {
      await record(db, row, ENDED);
      continue;
    }
    const breaksThrough =
      (decision.kind === "new" || decision.kind === "updated") &&
      decision.level === "red";
    if (
      !breaksThrough &&
      inQuietHours(row.quiet_hours_start, row.quiet_hours_end, now)
    ) {
      result.held++;
      continue;
    }
    const outcome = await sendTo(
      db,
      options.channels,
      row,
      "weather",
      weatherMessage(row, decision, now),
      decision.kind === "new" || decision.kind === "updated"
        ? HELP_BUTTON
        : undefined,
    );
    if (outcome !== "sent") {
      result.failed++;
      continue;
    }
    await record(
      db,
      row,
      decision.kind === "moved_away"
        ? MOVED_AWAY
        : decision.kind === "cancelled"
          ? ENDED
          : row.severity,
    );
    result.sent++;
  }
  return result;
}

/** What to tell this person about this warning now: a message, a silent record, or nothing. */
function decide(row: Row, now: Date): WeatherItem | "silent" | null {
  const told = row.last_version !== null;
  const toldLevel =
    told && row.last_severity && isWeatherLevel(row.last_severity)
      ? row.last_severity
      : null;
  const issuedAt = row.issued ? new Date(row.issued) : null;

  if (row.status === "ended") {
    if (!toldLevel) return null; // never told, or already told it ended or moved
    const early =
      row.ended_at!.getTime() < row.valid_to.getTime() - CANCELLED_BEFORE_MS;
    return early
      ? { kind: "cancelled", title: row.title, issuedAt: null }
      : "silent";
  }

  if (!row.covers) {
    // The area was redrawn and leaves this postcode out: say so once.
    return toldLevel
      ? { kind: "moved_away", title: row.title, issuedAt }
      : null;
  }

  // Already over (the feed drops it shortly): nothing to warn about.
  if (row.valid_to.getTime() <= now.getTime()) return null;
  if (told && row.last_version! >= row.version) return null;
  if (!isWeatherLevel(row.severity)) {
    throw new Error(`Unexpected weather level ${row.severity}`);
  }
  return {
    kind: toldLevel ? "updated" : "new",
    level: row.severity,
    previousLevel: toldLevel,
    title: row.title,
    types: row.types ?? [],
    validFrom: row.valid_from,
    validTo: row.valid_to,
    text: row.details ?? "",
    change: toldLevel ? row.change : null,
    issuedAt: issuedAt ?? row.valid_from,
  };
}

async function record(db: pg.ClientBase, row: Row, marker: string) {
  await db.query(
    `INSERT INTO deliveries (event_id, subscription_id, version, channel, severity)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (event_id, subscription_id, version)
       DO UPDATE SET severity = EXCLUDED.severity, sent_at = now()`,
    [row.event_id, row.subscription_id, row.version, row.channel, marker],
  );
}

export interface ActiveWeather {
  level: WeatherLevel;
  title: string;
  validFrom: Date;
  validTo: Date;
}

/** Warnings in force or coming that cover this postcode, most severe first. */
export async function weatherWarningsFor(
  db: pg.ClientBase,
  subscriptionId: string,
  now: Date,
): Promise<ActiveWeather[]> {
  const rows = await db.query<{
    severity: string;
    title: string;
    valid_from: Date;
    valid_to: Date;
  }>(
    `SELECT e.severity, e.title, e.valid_from, e.valid_to
     FROM events e JOIN subscriptions s ON s.id = $2
     WHERE e.source = $1 AND e.status = 'active' AND e.valid_to > $3
       AND ST_Intersects(e.geometry, s.location)
     ORDER BY CASE e.severity WHEN 'red' THEN 3 WHEN 'amber' THEN 2 ELSE 1 END DESC,
              e.valid_from`,
    [SOURCE, subscriptionId, now],
  );
  return rows.rows
    .filter((r) => isWeatherLevel(r.severity))
    .map((r) => ({
      level: r.severity as WeatherLevel,
      title: r.title,
      validFrom: r.valid_from,
      validTo: r.valid_to,
    }));
}
