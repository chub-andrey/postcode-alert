import type pg from "pg";
import { FLOOD_POINT, FLOOD_RADIUS } from "../flood-relevance.js";
import { SOURCE } from "../ingest/gov-alerts.js";
import { emergencyMessage } from "../messages/emergency.js";
import type { NotifyOptions, NotifyResult } from "./flood.js";
import { sendTo } from "./send.js";

// Forwards Emergency Alerts (gov.uk/alerts) to everyone with a postcode in the alert's area.
// The feed names areas in words, so a postcode matches when one of the names is its nation,
// council or county, or an EA flood area at its spot. Life-threatening by definition: sent
// through quiet hours, once per person (one message even for several postcodes there).

/** An alert older than this is not forwarded, even if the feed still shows it as current. */
const FRESH_FOR = "12 hours";

interface Row {
  event_id: string;
  version: number;
  details: string;
  valid_from: Date;
  url: string;
  place: string;
  subscription_id: string;
  label: string;
  postcode: string;
  user_id: string;
  channel: string;
  channel_user_id: string;
}

export async function notifyEmergencyAlerts(
  db: pg.ClientBase,
  options: NotifyOptions,
): Promise<NotifyResult> {
  const now = options.now ?? new Date();
  const rows = await db.query<Row>(
    `SELECT e.id AS event_id, e.version, e.details, e.valid_from, e.raw->>'url' AS url,
            m.name AS place, s.id AS subscription_id, s.label, s.postcode,
            u.id AS user_id, u.channel, u.channel_user_id
     FROM events e
     CROSS JOIN subscriptions s
     JOIN users u ON u.id = s.user_id AND u.blocked_at IS NULL
     JOIN LATERAL (
       SELECT n.name FROM jsonb_array_elements_text(e.raw->'names') AS n(name)
       WHERE lower(n.name) IN (lower(s.country), lower(s.admin_district), lower(s.admin_county))
          OR EXISTS (
            SELECT 1 FROM flood_areas fa
            WHERE lower(fa.label) = lower(n.name) AND fa.geometry IS NOT NULL
              AND ST_DWithin(fa.geometry, ${FLOOD_POINT}, ${FLOOD_RADIUS}))
       ORDER BY length(n.name) DESC
       LIMIT 1
     ) m ON true
     WHERE e.source = $1 AND e.status = 'active'
       AND e.valid_from > $2::timestamptz - $3::interval
       AND NOT EXISTS (
         SELECT 1 FROM deliveries d
         WHERE d.event_id = e.id AND d.subscription_id = s.id AND d.version = e.version)
     ORDER BY e.id, u.id, s.id`,
    [SOURCE, now, FRESH_FOR],
  );

  // One message per person and alert, naming every postcode of theirs it covers.
  const groups = new Map<string, Row[]>();
  for (const row of rows.rows) {
    const key = `${row.event_id}:${row.user_id}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  const result: NotifyResult = { sent: 0, held: 0, failed: 0 };
  for (const group of groups.values()) {
    const first = group[0]!;
    const text = emergencyMessage(
      {
        text: first.details,
        place: first.place,
        postcodes: group.map((r) => ({ label: r.label, postcode: r.postcode })),
        sentAt: first.valid_from,
        url: first.url,
      },
      now,
    );
    if (
      (await sendTo(db, options.channels, first, "emergency_alert", text)) !==
      "sent"
    ) {
      result.failed++;
      continue;
    }
    for (const row of group) {
      await db.query(
        `INSERT INTO deliveries (event_id, subscription_id, version, channel, severity)
         VALUES ($1, $2, $3, $4, 'emergency') ON CONFLICT DO NOTHING`,
        [row.event_id, row.subscription_id, row.version, row.channel],
      );
    }
    result.sent++;
  }
  return result;
}
