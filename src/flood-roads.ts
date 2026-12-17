import type pg from "pg";
import { FLOOD_POINT } from "./flood-relevance.js";
import { ROAD_KINDS, type RoadSource } from "./ingest/osm-roads.js";

// Which roads near a postcode (or its home spot) run through a flood area: the ones that
// may flood or be closed, and may cut people off.

/** How far from home to look: the roads a person uses to get in and out. */
export const ROADS_WITHIN_METRES = 1500;
/** Named in a message at most; the biggest and nearest first. */
const MOST_ROADS = 6;

export async function roadsThroughFloodArea(
  db: pg.ClientBase,
  subscriptionId: string,
  areaId: string,
  roads: RoadSource,
): Promise<string[]> {
  const point = await db.query<{ lat: number; lon: number }>(
    `SELECT ST_Y(${FLOOD_POINT}::geometry) AS lat, ST_X(${FLOOD_POINT}::geometry) AS lon
     FROM subscriptions s WHERE s.id = $1`,
    [subscriptionId],
  );
  const at = point.rows[0];
  if (!at) return [];
  const near = await roads(at.lat, at.lon, ROADS_WITHIN_METRES);
  if (near.length === 0) return [];
  const found = await db.query<{ road: string }>(
    `WITH r AS (
       SELECT x.name, x.ref, x.kind,
              ST_SetSRID(ST_GeomFromGeoJSON(x.line), 4326)::geography AS g
       FROM jsonb_to_recordset($3::jsonb) AS x(name text, ref text, kind text, line jsonb)
     ), hit AS (
       SELECT r.name, r.ref, min(array_position($4::text[], r.kind)) AS rank,
              min(ST_Distance(r.g, ${FLOOD_POINT})) AS metres
       FROM r, flood_areas fa, subscriptions s
       WHERE fa.id = $2 AND s.id = $1 AND ST_Intersects(fa.geometry, r.g)
       GROUP BY r.name, r.ref
     )
     SELECT CASE WHEN ref IS NULL THEN name ELSE name || ' (' || ref || ')' END AS road
     FROM hit ORDER BY rank, metres LIMIT ${MOST_ROADS}`,
    [
      subscriptionId,
      areaId,
      JSON.stringify(
        near.map((r) => ({
          name: r.name,
          ref: r.ref,
          kind: r.kind,
          line: { type: "LineString", coordinates: r.line },
        })),
      ),
      [...ROAD_KINDS],
    ],
  );
  return found.rows.map((r) => r.road);
}
