import type pg from "pg";
import type { Channel } from "../channels/channel.js";
import {
  ensureFloodArea,
  FLOOD_POINT,
  FLOOD_RADIUS,
  ON_FLOOD_EDGE,
} from "../flood-relevance.js";
import { SOURCE } from "../ingest/ea-flood.js";
import {
  PLACE_COLUMNS,
  type PlaceRow,
  radioForRow,
} from "../radio/subscription-radio.js";
import { HELP_BUTTON, homeButton, sendTo } from "./send.js";
import {
  type Outline,
  renderMap,
  type TileSource,
  withTimeout,
} from "../map/render.js";
import { riverLevelFor } from "../river-levels.js";
import { roadsThroughFloodArea } from "../flood-roads.js";
import type { RoadSource } from "../ingest/osm-roads.js";
import {
  type FloodItem,
  type FloodSeverity,
  floodMapCaption,
  floodRoadsMessage,
  floodMessage,
  freshestItem,
  isFloodSeverity,
} from "../messages/flood.js";

// Sends flood messages that are due: works from state, not from one poll's changes, so a
// message held by quiet hours or a failed send goes out on a later run, and a new
// subscriber gets warnings that are already in force.

/** Tell people a warning was removed for this long after it ended. */
const ENDED_WINDOW = "7 days";

type Fetch = typeof fetch;

export interface NotifyOptions {
  /** Channel adapters by the user's channel name (telegram, push, whatsapp). */
  channels: Record<string, Channel>;
  now?: Date;
  fetchFn?: Fetch;
  /** Map tiles for a picture of the area after new or raised alerts; none, no picture. */
  tiles?: TileSource;
  /** Roads near a point, to name those running through the area; none, no roads message. */
  roads?: RoadSource;
}

/** A map that takes longer than this is skipped: the alert has already gone. */
const MAP_TIMEOUT_MS = 20_000;

export interface NotifyResult {
  sent: number;
  held: number;
  failed: number;
}

interface DueRow extends PlaceRow {
  /** The postcode is on the edge of a flood area and its home spot is not set. */
  ask_home: boolean;
  event_id: string;
  version: number;
  severity: string;
  status: "active" | "ended";
  details: string | null;
  source_id: string;
  area_name: string;
  subscription_id: string;
  label: string;
  postcode: string;
  channel: string;
  channel_user_id: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  previous_severity: string | null;
}

export async function notifyFloods(
  db: pg.ClientBase,
  options: NotifyOptions,
): Promise<NotifyResult> {
  const now = options.now ?? new Date();
  await cacheMissingAreas(db, options.fetchFn ?? fetch);

  const due = await db.query<DueRow>(
    `SELECT e.id AS event_id, e.version, e.severity, e.status, e.details, e.source_id,
            fa.label AS area_name, s.id AS subscription_id, s.label, s.postcode,
            ${PLACE_COLUMNS},
            u.channel, u.channel_user_id,
            u.quiet_hours_start::text, u.quiet_hours_end::text,
            last.severity AS previous_severity,
            (s.home_location IS NULL AND ${ON_FLOOD_EDGE}) AS ask_home
     FROM events e
     JOIN flood_areas fa ON fa.id = e.source_id
     JOIN subscriptions s
       ON ST_DWithin(fa.geometry, ${FLOOD_POINT}, ${FLOOD_RADIUS})
          AND s.flood_status <> 'unavailable'
     JOIN users u ON u.id = s.user_id AND u.blocked_at IS NULL
     LEFT JOIN LATERAL (
       SELECT d.version, d.severity FROM deliveries d
       WHERE d.event_id = e.id AND d.subscription_id = s.id
       ORDER BY d.version DESC LIMIT 1
     ) last ON true
     WHERE e.source = $1
       AND (last.version IS NULL OR last.version < e.version)
       AND (e.status = 'active'
            OR (e.ended_at > $2::timestamptz - $3::interval AND last.version IS NOT NULL))
     ORDER BY s.id, e.id`,
    [SOURCE, now, ENDED_WINDOW],
  );

  const bySubscription = new Map<string, DueRow[]>();
  for (const row of due.rows) {
    const list = bySubscription.get(row.subscription_id) ?? [];
    list.push(row);
    bySubscription.set(row.subscription_id, list);
  }

  const result: NotifyResult = { sent: 0, held: 0, failed: 0 };
  for (const rows of bySubscription.values()) {
    const first = rows[0]!;
    // Same level as last time (e.g. raised then lowered while held): nothing new to say.
    const silent = rows.filter(
      (r) => r.status === "active" && r.previous_severity === r.severity,
    );
    const toSend = rows.filter((r) => !silent.includes(r));
    await recordDeliveries(db, silent, first.channel);
    if (toSend.length === 0) continue;

    const breaksThrough = toSend.some(
      (r) => r.status === "active" && r.severity === "severe_flood_warning",
    );
    if (
      !breaksThrough &&
      inQuietHours(first.quiet_hours_start, first.quiet_hours_end, now)
    ) {
      result.held++;
      continue;
    }

    let items: FloodItem[];
    try {
      items = await Promise.all(
        toSend.map(async (r) => ({
          ...toItem(r),
          river:
            r.status === "active"
              ? await riverLevelFor(db, r.source_id, now)
              : null,
        })),
      );
    } catch (err) {
      // One odd warning must not stop the others: count it as failed, retried next round.
      console.error(
        `Flood messages for subscription ${first.subscription_id} skipped:`,
        err,
      );
      result.failed++;
      continue;
    }
    const outcome = await sendTo(
      db,
      options.channels,
      first,
      "flood",
      floodMessage({ ...first, radio: radioForRow(first) }, items),
      first.ask_home
        ? [...HELP_BUTTON, ...homeButton(first.subscription_id)]
        : HELP_BUTTON,
    );
    if (outcome !== "sent") {
      result.failed++;
      continue;
    }
    await recordDeliveries(db, toSend, first.channel);
    result.sent++;

    const fresh = freshestItem(items);
    const channel = options.channels[first.channel];
    if (fresh && options.tiles && channel?.sendImage)
      await sendFloodMap(db, channel, first, fresh, options.tiles);
    if (fresh && options.roads && channel)
      await sendFloodRoads(db, channel, first, fresh, options.roads);
  }
  return result;
}

/**
 * After the alert: a map of the area with the postcode or home pinned. Extra, never needed:
 * any failure is logged and nothing else happens.
 */
async function sendFloodMap(
  db: pg.ClientBase,
  channel: Channel,
  row: DueRow,
  item: FloodItem,
  tiles: TileSource,
): Promise<void> {
  try {
    const found = await db.query<{
      outline: string;
      lat: number;
      lon: number;
      home: boolean;
    }>(
      `SELECT ST_AsGeoJSON(fa.geometry) AS outline,
              ST_Y(${FLOOD_POINT}::geometry) AS lat, ST_X(${FLOOD_POINT}::geometry) AS lon,
              s.home_location IS NOT NULL AS home
       FROM flood_areas fa, subscriptions s WHERE fa.id = $1 AND s.id = $2`,
      [item.areaId, row.subscription_id],
    );
    const place = found.rows[0];
    if (!place) return;
    const png = await withTimeout(
      renderMap(JSON.parse(place.outline) as Outline, place, tiles),
      MAP_TIMEOUT_MS,
    );
    await channel.sendImage!(
      row.channel_user_id,
      png,
      floodMapCaption(item, { ...row, home: place.home }),
    );
  } catch (err) {
    console.warn(
      `Flood map for subscription ${row.subscription_id} not sent:`,
      err,
    );
  }
}

/**
 * After the alert (and map): the roads near the person that run through the area. Extra,
 * never needed: any failure is logged and nothing else happens.
 */
async function sendFloodRoads(
  db: pg.ClientBase,
  channel: Channel,
  row: DueRow,
  item: FloodItem,
  roads: RoadSource,
): Promise<void> {
  try {
    const names = await withTimeout(
      roadsThroughFloodArea(db, row.subscription_id, item.areaId, roads),
      MAP_TIMEOUT_MS,
    );
    if (names.length > 0)
      await channel.send(row.channel_user_id, floodRoadsMessage(item, names));
  } catch (err) {
    console.warn(
      `Flood roads for subscription ${row.subscription_id} not sent:`,
      err,
    );
  }
}

function toItem(row: DueRow): FloodItem {
  if (!isFloodSeverity(row.severity))
    throw new Error(`Unexpected flood severity ${row.severity}`);
  const previous = row.previous_severity;
  return {
    areaId: row.source_id,
    areaName: row.area_name,
    severity: row.severity,
    previousSeverity: previous && isFloodSeverity(previous) ? previous : null,
    ended: row.status === "ended",
    eaMessage: row.details,
  };
}

async function recordDeliveries(
  db: pg.ClientBase,
  rows: DueRow[],
  channel: string,
): Promise<void> {
  for (const r of rows) {
    await db.query(
      `INSERT INTO deliveries (event_id, subscription_id, version, channel, severity)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [r.event_id, r.subscription_id, r.version, channel, r.severity],
    );
  }
}

/** Fetches outlines for active warnings whose flood area is not cached yet. */
async function cacheMissingAreas(
  db: pg.ClientBase,
  fetchFn: Fetch,
): Promise<void> {
  const missing = await db.query<{ source_id: string }>(
    `SELECT DISTINCT e.source_id FROM events e
     WHERE e.source = $1 AND e.status = 'active'
       AND NOT EXISTS (
         SELECT 1 FROM flood_areas fa WHERE fa.id = e.source_id AND fa.geometry IS NOT NULL
       )`,
    [SOURCE],
  );
  for (const { source_id } of missing.rows) {
    try {
      await ensureFloodArea(db, source_id, fetchFn);
    } catch (err) {
      // Without the outline we cannot match this warning yet; try again next run.
      console.warn(`Could not fetch flood area ${source_id}; will retry`, err);
    }
  }
}

const ukClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Quiet hours are UK local times and may cross midnight (e.g. 22:00–07:00). */
export function inQuietHours(
  start: string | null,
  end: string | null,
  now: Date,
): boolean {
  if (!start || !end) return false;
  const current = ukClock.format(now); // "HH:MM"
  const from = start.slice(0, 5);
  const to = end.slice(0, 5);
  return from <= to
    ? current >= from && current < to
    : current >= from || current < to;
}

export interface ActiveFlood {
  severity: FloodSeverity;
  areaName: string;
}

/** Flood warnings in force now that would be sent to this subscription, most severe first. */
export async function activeFloodsFor(
  db: pg.ClientBase,
  subscriptionId: string,
): Promise<ActiveFlood[]> {
  const rows = await db.query<{ severity: string; area_name: string }>(
    `SELECT e.severity, fa.label AS area_name
     FROM events e
     JOIN flood_areas fa ON fa.id = e.source_id
     JOIN subscriptions s
       ON s.id = $2 AND ST_DWithin(fa.geometry, ${FLOOD_POINT}, ${FLOOD_RADIUS})
     WHERE e.source = $1 AND e.status = 'active'
     ORDER BY e.severity DESC, fa.label`,
    [SOURCE, subscriptionId],
  );
  return rows.rows
    .filter((r) => isFloodSeverity(r.severity))
    .map((r) => ({
      severity: r.severity as FloodSeverity,
      areaName: r.area_name,
    }));
}
