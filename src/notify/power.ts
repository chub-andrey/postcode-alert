import type pg from "pg";
import type { Channel } from "../channels/channel.js";
import { powerOperator } from "../power-operators.js";
import {
  PLACE_COLUMNS,
  type PlaceRow,
  radioForRow,
} from "../radio/subscription-radio.js";
import { type PowerItem, powerMessage } from "../messages/power.js";
import { inQuietHours } from "./flood.js";
import { HELP_BUTTON, sendTo } from "./send.js";

// Power cut messages, worked out from state (events + deliveries), so held or failed
// messages go out on a later run. Matching is exact: the postcode is in the cut's list.
//   new cut for this postcode          → alert (faults break quiet hours)
//   restoration time appears or moves  → update, if it moved more than an hour
//   cut, or this postcode, no longer listed → "power should be back", only to people told
// For power cuts, deliveries.version numbers the messages sent per event and person.

/** Tell people power is back for this long after a cut ended. */
const ENDED_WINDOW = "1 day";
const ETR_MOVE_MS = 60 * 60 * 1000;

export interface PowerNotifyResult {
  sent: number;
  held: number;
  failed: number;
}

interface Row extends PlaceRow {
  event_id: string;
  source: string;
  status: "active" | "ended";
  severity: "fault" | "planned";
  etr: Date | null;
  valid_from: Date | null;
  valid_to: Date | null;
  homes_off: number | null;
  subscription_id: string;
  /** Whether the postcode is on the cut's list now. */
  listed: boolean;
  label: string;
  postcode: string;
  channel: string;
  channel_user_id: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  told_version: number | null;
  told_kind: string | null;
  told_etr: Date | null;
}

interface Due {
  row: Row;
  item: PowerItem;
}

export async function notifyPowerCuts(
  db: pg.ClientBase,
  options: { channels: Record<string, Channel>; now?: Date },
): Promise<PowerNotifyResult> {
  const now = options.now ?? new Date();
  const rows = await db.query<Row>(
    `SELECT e.id AS event_id, e.source, e.status, e.severity, e.etr, e.valid_from, e.valid_to, e.homes_off,
            s.id AS subscription_id, s.label, s.postcode, ${PLACE_COLUMNS},
            s.postcode = ANY (e.postcodes) AS listed,
            u.channel, u.channel_user_id,
            u.quiet_hours_start::text, u.quiet_hours_end::text,
            last.version AS told_version, last.severity AS told_kind, last.etr AS told_etr
     FROM events e
     -- People whose postcode is listed, and people told before whose postcode has since
     -- been taken off the list (the operator restores a cut in stages).
     JOIN subscriptions s ON s.postcode = ANY (e.postcodes)
       OR EXISTS (SELECT 1 FROM deliveries d0 WHERE d0.event_id = e.id AND d0.subscription_id = s.id)
     JOIN users u ON u.id = s.user_id AND u.blocked_at IS NULL
     LEFT JOIN LATERAL (
       SELECT d.version, d.severity, d.etr FROM deliveries d
       WHERE d.event_id = e.id AND d.subscription_id = s.id
       ORDER BY d.version DESC LIMIT 1
     ) last ON true
     WHERE e.type = 'power_cut'
       AND (e.status = 'active' OR e.ended_at > $1::timestamptz - $2::interval)
     ORDER BY s.id, e.source, e.id`,
    [now, ENDED_WINDOW],
  );

  // One message per postcode and operator (a postcode is normally served by one operator).
  const bySubscription = new Map<string, Due[]>();
  for (const row of rows.rows) {
    const item = dueItem(row, now);
    if (!item) continue;
    const key = `${row.subscription_id} ${row.source}`;
    const list = bySubscription.get(key) ?? [];
    list.push({ row, item });
    bySubscription.set(key, list);
  }

  const result: PowerNotifyResult = { sent: 0, held: 0, failed: 0 };
  for (const due of bySubscription.values()) {
    const first = due[0]!.row;
    // A new fault may matter at night (medical equipment); everything else waits for morning.
    const breaksThrough = due.some(
      (d) => d.item.kind === "new" && !d.item.planned,
    );
    if (
      !breaksThrough &&
      inQuietHours(first.quiet_hours_start, first.quiet_hours_end, now)
    ) {
      result.held++;
      continue;
    }
    const text = powerMessage(
      { ...first, radio: radioForRow(first) },
      due.map((d) => d.item),
      now,
      powerOperator(first.source),
    );
    if (
      (await sendTo(
        db,
        options.channels,
        first,
        "power_cut",
        text,
        HELP_BUTTON,
      )) !== "sent"
    ) {
      result.failed++;
      continue;
    }
    for (const { row, item } of due) {
      await db.query(
        `INSERT INTO deliveries (event_id, subscription_id, version, channel, severity, etr)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
        [
          row.event_id,
          row.subscription_id,
          (row.told_version ?? 0) + 1,
          row.channel,
          item.kind,
          row.etr,
        ],
      );
    }
    result.sent++;
  }
  return result;
}

/** What this person should be told about this cut now, if anything. */
function dueItem(row: Row, now: Date): PowerItem | null {
  const planned = row.severity === "planned";
  if (row.status === "ended" || !row.listed) {
    if (row.told_version === null || row.told_kind === "restored") return null;
    // Planned work that never began: the power was never off, so not "back".
    const notStarted =
      planned && row.valid_from !== null && row.valid_from > now;
    return { kind: "restored", planned, since: row.valid_from, notStarted };
  }
  // Not told yet, or told it was over and the postcode is listed again.
  if (row.told_version === null || row.told_kind === "restored") {
    return {
      kind: "new",
      planned,
      since: row.valid_from,
      plannedEnd: row.valid_to,
      homesOff: row.homes_off,
      etr: row.etr,
    };
  }
  if (planned) return null;
  const etr = row.etr?.getTime() ?? null;
  const told = row.told_etr?.getTime() ?? null;
  const moved =
    etr !== null && (told === null || Math.abs(etr - told) > ETR_MOVE_MS);
  return moved
    ? { kind: "etr", etr: row.etr, was: row.told_etr, since: row.valid_from }
    : null;
}
