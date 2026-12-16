import type pg from "pg";
import { SOURCE as FLOOD_SOURCE } from "./ingest/ea-flood.js";
import {
  findGauge,
  type Gauge,
  LEVEL_STALE_MS,
  latestLevel,
  type RiverLevel,
  type Trend,
} from "./ingest/ea-river-levels.js";

// River levels for flood messages. The main round refreshes, for every flood area with a
// warning in force, its gauge (looked up once a month) and latest reading, into
// flood_area_gauges. Flood messages read from there, so they never wait for EA.

const RECHECK_MS = 30 * 86_400_000;

type Fetch = typeof fetch;

interface GaugeRow {
  area_id: string;
  station_id: string | null;
  station_label: string;
  river: string;
  measure_id: string;
  typical_low: number;
  typical_high: number;
  checked_at: Date;
  level_metres: number | null;
  level_at: Date | null;
  level_trend: Trend | null;
}

export interface RefreshResult {
  /** Flood areas with a warning in force. */
  areas: number;
  /** Of those, with a fresh river reading. */
  levels: number;
  /** Lookups or readings that failed (will retry next round). */
  failed: number;
}

export async function refreshRiverLevels(
  db: pg.ClientBase,
  now: Date = new Date(),
  fetchFn: Fetch = fetch,
): Promise<RefreshResult> {
  const active = await db.query<{ source_id: string }>(
    `SELECT DISTINCT source_id FROM events
     WHERE source = $1 AND status = 'active' ORDER BY source_id`,
    [FLOOD_SOURCE],
  );
  const result: RefreshResult = {
    areas: active.rows.length,
    levels: 0,
    failed: 0,
  };
  for (const { source_id } of active.rows) {
    try {
      const gauge = await gaugeFor(db, source_id, now, fetchFn);
      if (!gauge) continue;
      const level = await latestLevel(gauge, now, fetchFn);
      await db.query(
        `UPDATE flood_area_gauges SET level_metres = $2, level_at = $3, level_trend = $4
         WHERE area_id = $1`,
        [
          source_id,
          level?.metres ?? null,
          level?.at ?? null,
          level?.trend ?? null,
        ],
      );
      if (level) result.levels++;
    } catch (err) {
      console.warn(
        `River level for flood area ${source_id} failed; will retry`,
        err,
      );
      result.failed++;
    }
  }
  return result;
}

/** The latest stored reading for a flood area, if fresh; null otherwise. */
export async function riverLevelFor(
  db: pg.ClientBase,
  areaId: string,
  now: Date,
): Promise<RiverLevel | null> {
  const found = await db.query<GaugeRow>(
    "SELECT * FROM flood_area_gauges WHERE area_id = $1",
    [areaId],
  );
  const row = found.rows[0];
  if (
    !row ||
    !row.station_id ||
    row.level_metres === null ||
    !row.level_at ||
    !row.level_trend ||
    now.getTime() - row.level_at.getTime() > LEVEL_STALE_MS
  )
    return null;
  return {
    gauge: toGauge(row),
    metres: row.level_metres,
    at: row.level_at,
    trend: row.level_trend,
  };
}

function toGauge(row: GaugeRow): Gauge {
  return {
    stationId: row.station_id!,
    label: row.station_label,
    river: row.river,
    measureId: row.measure_id,
    typicalLow: row.typical_low,
    typicalHigh: row.typical_high,
  };
}

async function gaugeFor(
  db: pg.ClientBase,
  areaId: string,
  now: Date,
  fetchFn: Fetch,
): Promise<Gauge | null> {
  const cached = await db.query<GaugeRow>(
    "SELECT * FROM flood_area_gauges WHERE area_id = $1",
    [areaId],
  );
  const row = cached.rows[0];
  if (row && now.getTime() - row.checked_at.getTime() < RECHECK_MS) {
    return row.station_id ? toGauge(row) : null;
  }
  const gauge = await findGauge(areaId, fetchFn);
  await db.query(
    `INSERT INTO flood_area_gauges
       (area_id, station_id, station_label, river, measure_id, typical_low, typical_high, checked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (area_id) DO UPDATE SET
       station_id = $2, station_label = $3, river = $4, measure_id = $5,
       typical_low = $6, typical_high = $7, checked_at = $8,
       level_metres = NULL, level_at = NULL, level_trend = NULL`,
    [
      areaId,
      gauge?.stationId ?? null,
      gauge?.label ?? null,
      gauge?.river ?? null,
      gauge?.measureId ?? null,
      gauge?.typicalLow ?? null,
      gauge?.typicalHigh ?? null,
      now,
    ],
  );
  return gauge;
}
