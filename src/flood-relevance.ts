import type pg from "pg";
import {
  fetchFloodAreaPolygon,
  fetchFloodAreasNear,
} from "./ingest/ea-flood-areas.js";
import type { FloodStatus } from "./subscriptions.js";

// Decides whether a subscription should get flood alerts (SPEC MVP items 2 and 3).

/** A postcode is one point; this buffer covers some of the area around it. */
export const FLOOD_BUFFER_METRES = 500;
/** EA matches areas on their extent, so 1 km safely covers every outline within 500 m. */
const SEARCH_KM = 1;

type Fetch = typeof fetch;

/**
 * Works out and saves the flood status of one subscription.
 * Outside England: "unavailable". If EA fails, the status stays "unknown" so it is
 * retried later; adding the postcode never fails because of EA.
 */
export async function checkFloodRelevance(
  db: pg.ClientBase,
  subscriptionId: string,
  fetchFn: Fetch = fetch,
): Promise<FloodStatus> {
  const found = await db.query<{
    country: string | null;
    latitude: number;
    longitude: number;
  }>(
    `SELECT country, ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude
     FROM subscriptions WHERE id = $1`,
    [subscriptionId],
  );
  const sub = found.rows[0];
  if (!sub) throw new Error(`No subscription ${subscriptionId}`);

  let status: FloodStatus;
  if (sub.country !== "England") {
    status = "unavailable";
  } else {
    try {
      const areaIds = await cacheAreasNear(
        db,
        sub.latitude,
        sub.longitude,
        fetchFn,
      );
      const near = await db.query<{ near: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM flood_areas fa, subscriptions s
           WHERE s.id = $1 AND fa.id = ANY ($2) AND ST_DWithin(fa.geometry, s.location, $3)
         ) AS near`,
        [subscriptionId, areaIds, FLOOD_BUFFER_METRES],
      );
      status = near.rows[0]!.near ? "in_area" : "not_in_area";
    } catch (err) {
      console.warn(
        `Flood check for subscription ${subscriptionId} failed; will retry`,
        err,
      );
      return "unknown";
    }
  }

  await db.query("UPDATE subscriptions SET flood_status = $2 WHERE id = $1", [
    subscriptionId,
    status,
  ]);
  return status;
}

/** Stores flood areas near a point, fetching outlines not cached yet. Returns their ids. */
async function cacheAreasNear(
  db: pg.ClientBase,
  latitude: number,
  longitude: number,
  fetchFn: Fetch,
): Promise<string[]> {
  const areas = await fetchFloodAreasNear(
    latitude,
    longitude,
    SEARCH_KM,
    fetchFn,
  );
  const ids = areas.map((a) => a.id);
  const cached = await db.query<{ id: string }>(
    "SELECT id FROM flood_areas WHERE id = ANY ($1) AND geometry IS NOT NULL",
    [ids],
  );
  const have = new Set(cached.rows.map((r) => r.id));

  for (const area of areas) {
    if (have.has(area.id)) continue;
    const geometry = await fetchFloodAreaPolygon(area.id, fetchFn);
    await db.query(
      `INSERT INTO flood_areas (id, label, description, county, geometry)
       VALUES ($1, $2, $3, $4, ST_GeomFromGeoJSON($5)::geography)
       ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description,
         county = EXCLUDED.county, geometry = EXCLUDED.geometry, fetched_at = now()`,
      [
        area.id,
        area.label,
        area.description,
        area.county,
        JSON.stringify(geometry),
      ],
    );
  }
  return ids;
}
