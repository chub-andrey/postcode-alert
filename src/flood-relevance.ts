import type pg from "pg";
import {
  type AreaGeometry,
  type FloodArea,
  fetchFloodArea,
  fetchFloodAreaPolygon,
  fetchFloodAreasNear,
  type FloodAreaKind,
} from "./ingest/ea-flood-areas.js";
import type { FloodStatus } from "./subscriptions.js";

// Decides whether a subscription should get flood alerts (SPEC MVP items 2 and 3).

/** A postcode is one point; this buffer covers some of the area around it. */
export const FLOOD_BUFFER_METRES = 500;
/** A home spot the person set: a pin can be a little off, and a house has some size. */
export const HOME_BUFFER_METRES = 50;

/**
 * SQL for the point and distance flood areas are matched on, for subscription alias `s`:
 * the home spot if the person set one, otherwise the postcode with its wider buffer.
 */
export const FLOOD_POINT = "COALESCE(s.home_location, s.location)";
export const FLOOD_RADIUS = `(CASE WHEN s.home_location IS NULL THEN ${FLOOD_BUFFER_METRES} ELSE ${HOME_BUFFER_METRES} END)`;

/**
 * SQL, for subscription alias `s`: the postcode is on the edge of a flood area, i.e. some of
 * the ground within the buffer is in the area and some is not. Only there can the home's own
 * spot change anything; postcodes fully inside or fully outside are never asked for it.
 */
export const ON_FLOOD_EDGE = `EXISTS (
  SELECT 1 FROM flood_areas edge
  WHERE edge.geometry IS NOT NULL
    AND ST_DWithin(edge.geometry, s.location, ${FLOOD_BUFFER_METRES})
    AND NOT ST_Covers(edge.geometry::geometry, ST_Buffer(s.location, ${FLOOD_BUFFER_METRES})::geometry))`;

/** EA matches areas on their extent, so 1 km safely covers every outline within 500 m. */
const SEARCH_KM = 1;

type Fetch = typeof fetch;

export interface Place {
  country: string | null;
  latitude: number;
  longitude: number;
}

export interface NearbyArea {
  id: string;
  kind: FloodAreaKind;
  label: string;
  /** Distance from the postcode point to the area outline; 0 if inside. */
  metres: number;
}

export interface FloodCheck {
  status: Exclude<FloodStatus, "unknown">;
  /** EA flood areas around the place, nearest first (empty outside England). */
  areas: NearbyArea[];
}

/**
 * Works out the flood status of a place. Outside England: "unavailable" without asking EA.
 * Throws if EA fails, so callers can keep "unknown" and retry.
 */
export async function floodCheckAt(
  db: pg.ClientBase,
  place: Place,
  fetchFn: Fetch = fetch,
  bufferMetres: number = FLOOD_BUFFER_METRES,
): Promise<FloodCheck> {
  if (place.country !== "England") return { status: "unavailable", areas: [] };

  const ids = await cacheAreasNear(
    db,
    place.latitude,
    place.longitude,
    fetchFn,
  );
  const result = await db.query<NearbyArea>(
    `SELECT id, kind, label,
            ST_Distance(geometry, ST_MakePoint($2, $3)::geography) AS metres
     FROM flood_areas WHERE id = ANY ($1) ORDER BY metres, id`,
    [ids, place.longitude, place.latitude],
  );
  const areas = result.rows;
  const within = areas.filter((a) => a.metres <= bufferMetres);
  const status = within.some((a) => a.kind === "warning")
    ? "in_warning_area"
    : within.length > 0
      ? "in_alert_area"
      : "not_in_area";
  return { status, areas };
}

/**
 * Works out and saves the flood status of one subscription.
 * If EA fails, the status stays "unknown" so it is retried later;
 * adding the postcode never fails because of EA.
 */
export async function checkFloodRelevance(
  db: pg.ClientBase,
  subscriptionId: string,
  fetchFn: Fetch = fetch,
): Promise<FloodStatus> {
  const found = await db.query<Place & { home: boolean }>(
    `SELECT s.country, ST_Y(${FLOOD_POINT}::geometry) AS latitude,
            ST_X(${FLOOD_POINT}::geometry) AS longitude, s.home_location IS NOT NULL AS home
     FROM subscriptions s WHERE s.id = $1`,
    [subscriptionId],
  );
  const place = found.rows[0];
  if (!place) throw new Error(`No subscription ${subscriptionId}`);

  let status: FloodStatus;
  try {
    status = (
      await floodCheckAt(
        db,
        place,
        fetchFn,
        place.home ? HOME_BUFFER_METRES : FLOOD_BUFFER_METRES,
      )
    ).status;
  } catch (err) {
    console.warn(
      `Flood check for subscription ${subscriptionId} failed; will retry`,
      err,
    );
    return "unknown";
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
    if (have.has(area.id)) {
      // Outline cached; keep the details current.
      await db.query(
        `UPDATE flood_areas SET kind = $2, label = $3, description = $4, county = $5
         WHERE id = $1`,
        [area.id, area.kind, area.label, area.description, area.county],
      );
      continue;
    }
    await saveFloodArea(
      db,
      area,
      await fetchFloodAreaPolygon(area.id, fetchFn),
    );
  }
  return ids;
}

/** Stores a flood area with its outline, replacing any older copy. */
export async function saveFloodArea(
  db: pg.ClientBase,
  area: FloodArea,
  geometry: AreaGeometry,
): Promise<void> {
  await db.query(
    `INSERT INTO flood_areas (id, kind, label, description, county, geometry)
     VALUES ($1, $2, $3, $4, $5, ST_GeomFromGeoJSON($6)::geography)
     ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, label = EXCLUDED.label,
       description = EXCLUDED.description, county = EXCLUDED.county,
       geometry = EXCLUDED.geometry, fetched_at = now()`,
    [
      area.id,
      area.kind,
      area.label,
      area.description,
      area.county,
      JSON.stringify(geometry),
    ],
  );
}

/** Makes sure a flood area and its outline are cached, fetching them from EA if not. */
export async function ensureFloodArea(
  db: pg.ClientBase,
  id: string,
  fetchFn: Fetch = fetch,
): Promise<void> {
  const cached = await db.query(
    "SELECT 1 FROM flood_areas WHERE id = $1 AND geometry IS NOT NULL",
    [id],
  );
  if (cached.rowCount) return;
  const area = await fetchFloodArea(id, fetchFn);
  if (!area) throw new Error(`EA does not know flood area ${id}`);
  await saveFloodArea(db, area, await fetchFloodAreaPolygon(id, fetchFn));
}

/** The postcode is on the edge of a flood area and its home spot is not set yet. */
export async function shouldAskForHome(
  db: pg.ClientBase,
  subscriptionId: string,
): Promise<boolean> {
  const row = await db.query<{ ask: boolean }>(
    `SELECT s.home_location IS NULL AND s.flood_status <> 'unavailable' AND ${ON_FLOOD_EDGE} AS ask
     FROM subscriptions s WHERE s.id = $1`,
    [subscriptionId],
  );
  return row.rows[0]?.ask ?? false;
}

/** Checks again every subscription whose flood status is still unknown (EA was down). */
export async function recheckUnknownFloodStatus(
  db: pg.ClientBase,
  fetchFn: Fetch = fetch,
): Promise<void> {
  const unknown = await db.query<{ id: string }>(
    "SELECT id FROM subscriptions WHERE flood_status = 'unknown' ORDER BY id",
  );
  for (const { id } of unknown.rows) await checkFloodRelevance(db, id, fetchFn);
}

/** Whether the postcode's (or home's) own point is inside a flood area of this kind. */
export async function floodPointInside(
  db: pg.ClientBase,
  subscriptionId: string,
  kind: FloodAreaKind,
): Promise<boolean> {
  return (await floodPointMetres(db, subscriptionId, kind)) === 0;
}

/**
 * How far the postcode's (or home's) own point is from the nearest flood area of this kind,
 * in whole metres: 0 inside it, null with no area of that kind saved.
 */
export async function floodPointMetres(
  db: pg.ClientBase,
  subscriptionId: string,
  kind: FloodAreaKind,
): Promise<number | null> {
  const rows = await db.query<{ metres: number | null }>(
    `SELECT (SELECT round(min(ST_Distance(fa.geometry, ${FLOOD_POINT})))
             FROM flood_areas fa WHERE fa.kind = $2 AND fa.geometry IS NOT NULL
               AND ST_DWithin(fa.geometry, ${FLOOD_POINT}, ${FLOOD_BUFFER_METRES})) AS metres
     FROM subscriptions s WHERE s.id = $1`,
    [subscriptionId, kind],
  );
  const metres = rows.rows[0]?.metres;
  return metres === null || metres === undefined ? null : Number(metres);
}

/** Names of the flood areas of this kind within the buffer of a subscription, nearest first. */
export async function floodAreaNamesNear(
  db: pg.ClientBase,
  subscriptionId: string,
  kind: FloodAreaKind,
): Promise<string[]> {
  const rows = await db.query<{ label: string }>(
    `SELECT fa.label FROM flood_areas fa JOIN subscriptions s ON s.id = $1
     WHERE fa.kind = $2 AND ST_DWithin(fa.geometry, ${FLOOD_POINT}, ${FLOOD_RADIUS})
     ORDER BY ST_Distance(fa.geometry, ${FLOOD_POINT}), fa.id`,
    [subscriptionId, kind],
  );
  return rows.rows.map((r) => r.label);
}
