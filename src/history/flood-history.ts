import { readFileSync } from "node:fs";
import type pg from "pg";
import { FLOOD_POINT, FLOOD_RADIUS } from "../flood-relevance.js";
import { SOURCE as FLOOD_SOURCE } from "../ingest/ea-flood.js";
import type { FloodStatus } from "../subscriptions.js";
import {
  type AreaHistory,
  areaKey,
  type FloodArchive,
  type HistoryLevel,
} from "./flood-archive.js";

// Past flood warnings for a postcode's flood areas: the EA archive (to its last quarter),
// then what PostcodeAlert itself has seen since.

const ARCHIVE_FILE = new URL("../../data/flood-history.json", import.meta.url);

let archive: FloodArchive | undefined;
export function loadArchive(): FloodArchive {
  return (archive ??= JSON.parse(
    readFileSync(ARCHIVE_FILE, "utf8"),
  ) as FloodArchive);
}

/** What happened most in one level: how many were issued and when the last was. */
export interface LevelHistory {
  count: number;
  /** YYYY-MM-DD, or null if none was ever issued. */
  last: string | null;
}

export interface FloodHistory {
  /** Warning areas: Flood Warnings and Severe Flood Warnings. Alert areas: Flood Alerts. */
  kind: "warning" | "alert";
  main: LevelHistory;
  /** Severe Flood Warnings (warning areas only). */
  severe: LevelHistory;
}

const OWN_LEVEL: Record<string, HistoryLevel> = {
  flood_alert: "alert",
  flood_warning: "warning",
  severe_flood_warning: "severe",
};

/**
 * Flood history for a subscription in a flood area, or null if it is in none.
 * With several areas nearby, takes the one with the most of each level, so the same
 * flood in two overlapping areas is not counted twice.
 */
export async function floodHistoryFor(
  db: pg.ClientBase,
  subscriptionId: string,
  status: FloodStatus,
  source: FloodArchive = loadArchive(),
): Promise<FloodHistory | null> {
  const kind =
    status === "in_warning_area"
      ? "warning"
      : status === "in_alert_area"
        ? "alert"
        : null;
  if (!kind) return null;

  const areas = await db.query<{ id: string }>(
    `SELECT fa.id FROM flood_areas fa JOIN subscriptions s ON s.id = $1
     WHERE fa.kind = $2 AND ST_DWithin(fa.geometry, ${FLOOD_POINT}, ${FLOOD_RADIUS})`,
    [subscriptionId, kind],
  );
  const ids = areas.rows.map((r) => r.id);
  // Our own records after the archive ends, by area: one per event, at the level it reached.
  const own = await db.query<{
    source_id: string;
    severity: string;
    first: string;
  }>(
    `SELECT source_id, severity, to_char(first_seen_at AT TIME ZONE 'Europe/London', 'YYYY-MM-DD') AS first
     FROM events
     WHERE source = $1 AND source_id = ANY ($2)
       AND first_seen_at >= ($3::date + 1)::timestamp AT TIME ZONE 'Europe/London'`,
    [FLOOD_SOURCE, ids, source.coversTo],
  );

  const perArea = ids.map((id) => {
    const h: AreaHistory = { ...source.areas[areaKey(id)] };
    for (const e of own.rows.filter((r) => r.source_id === id)) {
      const level = OWN_LEVEL[e.severity];
      if (!level) continue;
      const [count, last] = h[level] ?? [0, ""];
      h[level] = [count + 1, e.first > last ? e.first : last];
    }
    return h;
  });
  const best = (level: HistoryLevel): LevelHistory => {
    let result: LevelHistory = { count: 0, last: null };
    for (const h of perArea) {
      const [count, last] = h[level] ?? [0, null];
      if (
        count > result.count ||
        (count === result.count && last && (!result.last || last > result.last))
      )
        result = { count, last };
    }
    return result;
  };
  return {
    kind,
    main: best(kind),
    severe: kind === "warning" ? best("severe") : { count: 0, last: null },
  };
}
