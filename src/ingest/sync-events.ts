import type pg from "pg";
import type { NormalisedEvent } from "../events.js";

// Keeps the `events` table in step with what a source currently reports.
// Channel- and source-agnostic: every adapter's poll ends here.

/** Successful fetches in a row without an event before it counts as ended. */
export const MISSED_FETCHES_TO_END = 3;

export type ChangeKind =
  | "new" // first seen: tell people
  | "level_changed" // severity went up or down: tell people
  | "revised" // the source issued a new version (same level): tell people
  | "ended" // the source said so, or it was missing too long: tell people
  | "text_only" // wording changed, same level: store, do not tell
  | "unchanged";

export interface Change {
  eventId: string;
  sourceId: string;
  kind: ChangeKind;
  /** The event version after this change; bumped only for changes people are told about. */
  version: number;
}

interface ActiveRow {
  id: string;
  source_id: string;
  severity: string;
  details: string | null;
  title: string;
  version: number;
  missed_fetches: number;
  revision: string | null;
}

export interface SyncOptions {
  /**
   * Successful fetches in a row without an event before it counts as ended. 1 for a
   * source whose list is complete and authoritative (Met Office: only fetched on change).
   */
  missedToEnd?: number;
}

/**
 * Applies one successful fetch of `source` to the events table, in one transaction.
 * Call only after a fetch that fully succeeded: an empty list means "nothing active".
 */
export async function syncEvents(
  db: pg.ClientBase,
  source: string,
  fetched: NormalisedEvent[],
  options: SyncOptions = {},
): Promise<Change[]> {
  await db.query("BEGIN");
  try {
    const changes = await applyFetch(
      db,
      source,
      fetched,
      options.missedToEnd ?? MISSED_FETCHES_TO_END,
    );
    await db.query("COMMIT");
    return changes;
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  }
}

async function applyFetch(
  db: pg.ClientBase,
  source: string,
  fetched: NormalisedEvent[],
  missedToEnd: number,
): Promise<Change[]> {
  const rows = await db.query<ActiveRow>(
    `SELECT id, source_id, severity, details, title, version, missed_fetches, revision
     FROM events WHERE source = $1 AND status = 'active' FOR UPDATE`,
    [source],
  );
  const active = new Map(rows.rows.map((r) => [r.source_id, r]));
  const seen = new Set<string>();
  const changes: Change[] = [];

  for (const event of fetched) {
    if (event.source !== source)
      throw new Error(`Event from ${event.source} in ${source} sync`);
    if (seen.has(event.sourceId)) continue; // the feed listed it twice; first wins
    seen.add(event.sourceId);
    const row = active.get(event.sourceId);

    if (event.status === "ended") {
      // "No longer in force": end it if we had it; otherwise there is nothing to end.
      if (row) changes.push(await endEvent(db, row, event));
      continue;
    }

    if (!row) {
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO events (source, source_id, type, severity, title, details, valid_from, raw,
                             postcodes, etr, cause, homes_off, valid_to, revision, geometry)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                 ST_GeomFromGeoJSON($15)::geography)
         RETURNING id`,
        [
          source,
          event.sourceId,
          event.type,
          event.severity,
          event.title,
          event.details,
          event.validFrom,
          JSON.stringify(event.raw),
          event.postcodes ?? null,
          event.etr ?? null,
          event.cause ?? null,
          event.homesOff ?? null,
          event.validTo ?? null,
          event.revision ?? null,
          geoJson(event),
        ],
      );
      changes.push({
        eventId: inserted.rows[0]!.id,
        sourceId: event.sourceId,
        kind: "new",
        version: 1,
      });
      continue;
    }

    const levelChanged = row.severity !== event.severity;
    const revised = event.revision != null && row.revision !== event.revision;
    const textChanged =
      row.details !== event.details || row.title !== event.title;
    const version = levelChanged || revised ? row.version + 1 : row.version;
    await db.query(
      `UPDATE events SET severity = $2, title = $3, details = $4, valid_from = $5, raw = $6,
         version = $7, last_seen_at = now(), missed_fetches = 0,
         postcodes = $8, etr = $9, cause = $10, homes_off = $11, valid_to = $12,
         revision = $13,
         geometry = COALESCE(ST_GeomFromGeoJSON($14)::geography, geometry)
       WHERE id = $1`,
      [
        row.id,
        event.severity,
        event.title,
        event.details,
        event.validFrom,
        JSON.stringify(event.raw),
        version,
        event.postcodes ?? null,
        event.etr ?? null,
        event.cause ?? null,
        event.homesOff ?? null,
        event.validTo ?? null,
        event.revision ?? row.revision,
        geoJson(event),
      ],
    );
    const kind: ChangeKind = levelChanged
      ? "level_changed"
      : revised
        ? "revised"
        : textChanged
          ? "text_only"
          : "unchanged";
    changes.push({ eventId: row.id, sourceId: row.source_id, kind, version });
  }

  // Active events missing from this fetch: count, and end them only after several in a row.
  for (const row of active.values()) {
    if (seen.has(row.source_id)) continue;
    if (row.missed_fetches + 1 >= missedToEnd) {
      changes.push(await endEvent(db, row, null));
    } else {
      await db.query(
        "UPDATE events SET missed_fetches = missed_fetches + 1 WHERE id = $1",
        [row.id],
      );
      changes.push({
        eventId: row.id,
        sourceId: row.source_id,
        kind: "unchanged",
        version: row.version,
      });
    }
  }
  return changes;
}

async function endEvent(
  db: pg.ClientBase,
  row: ActiveRow,
  event: NormalisedEvent | null,
): Promise<Change> {
  const version = row.version + 1;
  await db.query(
    `UPDATE events SET status = 'ended', ended_at = now(), version = $2,
       raw = COALESCE($3, raw), details = COALESCE($4, details)
     WHERE id = $1`,
    [
      row.id,
      version,
      event ? JSON.stringify(event.raw) : null,
      event?.details ?? null,
    ],
  );
  return { eventId: row.id, sourceId: row.source_id, kind: "ended", version };
}

function geoJson(event: NormalisedEvent): string | null {
  return event.geometry === undefined || event.geometry === null
    ? null
    : JSON.stringify(event.geometry);
}
