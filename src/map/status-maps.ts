import type pg from "pg";
import { FLOOD_POINT, FLOOD_RADIUS } from "../flood-relevance.js";
import { SOURCE as FLOOD_SOURCE } from "../ingest/ea-flood.js";
import { SOURCE as WEATHER_SOURCE } from "../ingest/met-office-warnings.js";
import { floodSeverityName, isFloodSeverity } from "../messages/flood.js";
import { statusMapCaption } from "../messages/status.js";
import {
  type Outline,
  renderMap,
  type TileSource,
  withTimeout,
} from "./render.js";

// Maps for /status, only when something is going on at the postcode: the most serious flood
// warning or alert in force there, and the most serious Met Office warning covering it.
// All quiet: no map. A map that cannot be drawn is left out; the text has said it all.

export interface MapImage {
  png: Buffer;
  caption: string;
}

/** How far around the postcode the card's map shows: the 500 m it is matched on, and a margin. */
const CARD_MAP_METRES = 700;

/**
 * The map on the card when a postcode is added in or near a flood area: the nearest area of
 * that kind, close up around the postcode, so its edge can be seen. Null if it cannot be drawn.
 */
export async function floodAreaCardMap(
  db: pg.ClientBase,
  subscriptionId: string,
  kind: "warning" | "alert",
  tiles: TileSource,
): Promise<MapImage | null> {
  const row = await db.query<{
    outline: string;
    area: string;
    label: string;
    postcode: string;
    lat: number;
    lon: number;
    home: boolean;
  }>(
    `SELECT ST_AsGeoJSON(fa.geometry) AS outline, fa.label AS area, s.label, s.postcode,
            ST_Y(${FLOOD_POINT}::geometry) AS lat, ST_X(${FLOOD_POINT}::geometry) AS lon,
            s.home_location IS NOT NULL AS home
     FROM subscriptions s
     JOIN flood_areas fa ON fa.kind = $2 AND fa.geometry IS NOT NULL
       AND ST_DWithin(fa.geometry, ${FLOOD_POINT}, ${FLOOD_RADIUS})
     WHERE s.id = $1
     ORDER BY ST_Distance(fa.geometry, ${FLOOD_POINT}), fa.id LIMIT 1`,
    [subscriptionId, kind],
  );
  const pin = row.rows[0];
  if (!pin) return null;
  try {
    const png = await withTimeout(
      renderMap(
        JSON.parse(pin.outline) as Outline,
        pin,
        tiles,
        CARD_MAP_METRES,
      ),
      MAP_TIMEOUT_MS,
    );
    return {
      png,
      caption: statusMapCaption(`Flood ${kind} area: ${pin.area}`, pin),
    };
  } catch (err) {
    console.warn(`Card map for subscription ${subscriptionId} skipped:`, err);
    return null;
  }
}

/** A map that takes longer than this is skipped. */
const MAP_TIMEOUT_MS = 20_000;

interface Problem {
  outline: string;
  name: string;
}

export async function statusMaps(
  db: pg.ClientBase,
  subscriptionId: string,
  tiles: TileSource,
  now: Date = new Date(),
): Promise<MapImage[]> {
  const place = await db.query<{
    label: string;
    postcode: string;
    lat: number;
    lon: number;
    home: boolean;
  }>(
    `SELECT s.label, s.postcode, ST_Y(${FLOOD_POINT}::geometry) AS lat,
            ST_X(${FLOOD_POINT}::geometry) AS lon, s.home_location IS NOT NULL AS home
     FROM subscriptions s WHERE s.id = $1`,
    [subscriptionId],
  );
  const pin = place.rows[0];
  if (!pin) return [];

  const flood = await db.query<{
    outline: string;
    severity: string;
    label: string;
  }>(
    `SELECT ST_AsGeoJSON(fa.geometry) AS outline, e.severity, fa.label
     FROM events e
     JOIN flood_areas fa ON fa.id = e.source_id AND fa.geometry IS NOT NULL
     JOIN subscriptions s
       ON s.id = $2 AND ST_DWithin(fa.geometry, ${FLOOD_POINT}, ${FLOOD_RADIUS})
     WHERE e.source = $1 AND e.status = 'active'
     ORDER BY e.severity DESC, fa.label LIMIT 1`,
    [FLOOD_SOURCE, subscriptionId],
  );
  const weather = await db.query<{ outline: string; title: string }>(
    `SELECT ST_AsGeoJSON(e.geometry) AS outline, e.title
     FROM events e JOIN subscriptions s ON s.id = $2
     WHERE e.source = $1 AND e.status = 'active' AND e.valid_to > $3
       AND e.geometry IS NOT NULL AND ST_Intersects(e.geometry, s.location)
     ORDER BY CASE e.severity WHEN 'red' THEN 3 WHEN 'amber' THEN 2 ELSE 1 END DESC,
              e.valid_from LIMIT 1`,
    [WEATHER_SOURCE, subscriptionId, now],
  );

  const problems: Problem[] = [
    ...flood.rows
      .filter((r) => isFloodSeverity(r.severity))
      .map((r) => ({
        outline: r.outline,
        name: `${floodSeverityName(r.severity as never)}: ${r.label}`,
      })),
    ...weather.rows.map((r) => ({ outline: r.outline, name: r.title })),
  ];

  const maps: MapImage[] = [];
  for (const problem of problems) {
    try {
      const png = await withTimeout(
        renderMap(JSON.parse(problem.outline) as Outline, pin, tiles),
        MAP_TIMEOUT_MS,
      );
      maps.push({ png, caption: statusMapCaption(problem.name, pin) });
    } catch (err) {
      console.warn(
        `Status map for subscription ${subscriptionId} skipped:`,
        err,
      );
    }
  }
  return maps;
}
