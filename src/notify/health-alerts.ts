import type pg from "pg";
import {
  isHealthAlertLevel,
  SOURCES,
  type HealthAlertKind,
  type HealthAlertLevel,
} from "../ingest/ukhsa-health-alerts.js";
import {
  type HealthAlertItem,
  healthAlertMessage,
  RANK,
} from "../messages/health-alerts.js";
import {
  inQuietHours,
  type NotifyOptions,
  type NotifyResult,
} from "./flood.js";
import { HELP_BUTTON, sendTo } from "./send.js";

// Sends UKHSA Cold-Health and Heat-Health Alerts to postcodes in the region (England only),
// from state like the weather notifier. Amber and red are sent; a yellow alert is shown in
// /status only, but once someone has been told, a change down to yellow is still said.
// New dates for the same level, and an alert ended early, are said too; one that simply
// runs out is not. All of it waits for the end of quiet hours: these are forecasts for the
// days ahead. One message per person, naming each of their postcodes in the region.

/** Tell people an alert ended for this long after it did. */
const ENDED_WINDOW = "1 day";
/** Ending this close to its end time counts as running out, not as ended early. */
const ENDED_EARLY_BY_MS = 30 * 60_000;
/** Delivery marker for "told it ended" (or ran out). */
const ENDED = "ended";
/** The levels worth a message on their own. */
const SENT_LEVELS: HealthAlertLevel[] = ["amber", "red"];

const ukDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" });

interface Row {
  event_id: string;
  source: string;
  version: number;
  severity: string;
  status: "active" | "ended";
  title: string;
  details: string | null;
  valid_from: Date | null;
  valid_to: Date | null;
  ended_at: Date | null;
  subscription_id: string;
  label: string;
  postcode: string;
  user_id: string;
  channel: string;
  channel_user_id: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  last_version: number | null;
  last_severity: string | null;
}

export async function notifyHealthAlerts(
  db: pg.ClientBase,
  options: NotifyOptions,
): Promise<NotifyResult> {
  const now = options.now ?? new Date();
  const rows = await db.query<Row>(
    `SELECT e.id AS event_id, e.source, e.version, e.severity, e.status, e.title, e.details,
            e.valid_from, e.valid_to, e.ended_at,
            s.id AS subscription_id, s.label, s.postcode,
            u.id AS user_id, u.channel, u.channel_user_id,
            u.quiet_hours_start::text, u.quiet_hours_end::text,
            last.version AS last_version, last.severity AS last_severity
     FROM events e
     JOIN subscriptions s
       ON (s.country = 'England' AND s.region = e.title)
       OR EXISTS (SELECT 1 FROM deliveries d WHERE d.event_id = e.id AND d.subscription_id = s.id)
     JOIN users u ON u.id = s.user_id AND u.blocked_at IS NULL
     LEFT JOIN LATERAL (
       SELECT d.version, d.severity FROM deliveries d
       WHERE d.event_id = e.id AND d.subscription_id = s.id
       ORDER BY d.version DESC, d.sent_at DESC LIMIT 1
     ) last ON true
     WHERE e.source = ANY($1::text[])
       AND (e.status = 'active' OR e.ended_at > $2::timestamptz - $3::interval)
     ORDER BY e.id, u.id, s.id`,
    [Object.values(SOURCES), now, ENDED_WINDOW],
  );

  // One message per person, alert and decision, naming each of their postcodes.
  const groups = new Map<
    string,
    { item: HealthAlertItem | "silent"; rows: Row[] }
  >();
  const result: NotifyResult = { sent: 0, held: 0, failed: 0 };
  for (const row of rows.rows) {
    let item: HealthAlertItem | "silent" | null;
    try {
      item = decide(row, now);
    } catch (err) {
      console.error(`Health alert ${row.event_id} skipped:`, err);
      result.failed++;
      continue;
    }
    if (item === null) continue;
    const key = `${row.event_id}:${row.user_id}:${item === "silent" ? "silent" : item.kind}`;
    const group = groups.get(key) ?? { item, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  for (const { item, rows: group } of groups.values()) {
    const first = group[0]!;
    if (item === "silent") {
      for (const row of group) await record(db, row, ENDED);
      continue;
    }
    if (inQuietHours(first.quiet_hours_start, first.quiet_hours_end, now)) {
      result.held++;
      continue;
    }
    const text = healthAlertMessage(
      item,
      {
        postcodes: group.map((r) => ({ label: r.label, postcode: r.postcode })),
        today: ukDay.format(now),
      },
      now,
    );
    const outcome = await sendTo(
      db,
      options.channels,
      first,
      item.alert === "cold" ? "cold_health" : "heat_health",
      text,
      item.kind === "ended" ? undefined : HELP_BUTTON,
    );
    if (outcome !== "sent") {
      result.failed++;
      continue;
    }
    for (const row of group)
      await record(db, row, item.kind === "ended" ? ENDED : row.severity);
    result.sent++;
  }
  return result;
}

function kindOf(source: string): HealthAlertKind {
  const kind = (Object.keys(SOURCES) as HealthAlertKind[]).find(
    (k) => SOURCES[k] === source,
  );
  if (!kind) throw new Error(`Unexpected health alert source ${source}`);
  return kind;
}

/** What to tell this person about this alert now: a message, a silent record, or nothing. */
function decide(row: Row, now: Date): HealthAlertItem | "silent" | null {
  const alert = kindOf(row.source);
  const toldLevel =
    row.last_severity && isHealthAlertLevel(row.last_severity)
      ? row.last_severity
      : null;

  if (row.status === "ended") {
    if (!toldLevel) return null; // never told, or already told it ended
    const early =
      row.valid_to !== null &&
      row.ended_at!.getTime() < row.valid_to.getTime() - ENDED_EARLY_BY_MS;
    return early ? { kind: "ended", alert, region: row.title } : "silent";
  }

  if (!isHealthAlertLevel(row.severity))
    throw new Error(`Unexpected health alert level ${row.severity}`);
  if (!row.valid_from || !row.valid_to)
    throw new Error(`Health alert ${row.event_id} has no dates`);
  if (row.valid_to.getTime() <= now.getTime()) return null;
  if (row.last_version !== null && row.last_version >= row.version) return null;
  if (!toldLevel && !SENT_LEVELS.includes(row.severity)) return null; // yellow: /status only
  return {
    kind: toldLevel ? "changed" : "new",
    alert,
    level: row.severity,
    previousLevel: toldLevel && toldLevel !== row.severity ? toldLevel : null,
    region: row.title,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    text: row.details ?? "",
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

export interface ActiveHealthAlert {
  alert: HealthAlertKind;
  level: HealthAlertLevel;
  validFrom: Date;
  validTo: Date;
}

/** Alerts in force for this postcode's region, by kind (for /status). */
export async function healthAlertsFor(
  db: pg.ClientBase,
  subscriptionId: string,
  now: Date,
): Promise<ActiveHealthAlert[]> {
  const rows = await db.query<{
    source: string;
    severity: string;
    valid_from: Date;
    valid_to: Date;
  }>(
    `SELECT e.source, e.severity, e.valid_from, e.valid_to
     FROM events e JOIN subscriptions s ON s.id = $2
     WHERE e.source = ANY($1::text[]) AND e.status = 'active' AND e.valid_to > $3
       AND s.country = 'England' AND s.region = e.title`,
    [Object.values(SOURCES), subscriptionId, now],
  );
  return rows.rows
    .filter((r) => isHealthAlertLevel(r.severity))
    .map((r) => ({
      alert: kindOf(r.source),
      level: r.severity as HealthAlertLevel,
      validFrom: r.valid_from,
      validTo: r.valid_to,
    }))
    .sort((a, b) => RANK[b.level] - RANK[a.level]);
}
