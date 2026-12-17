import type pg from "pg";
import { FLOOD_BUFFER_METRES } from "./flood-relevance.js";
import {
  fetchGroundHeight,
  fetchRiskBand,
  type RiskBand,
} from "./ingest/ea-home-risk.js";

// For a home's spot on the edge of a flood area: what the official maps say. A hint for the
// person, never a promise: the bot never says a home is safe.

type Fetch = typeof fetch;

export interface HomeRisk {
  band: RiskBand;
  /** Ground height at the home, metres above sea level; null where there is no LIDAR. */
  homeGround: number | null;
  /** The nearest flood area edge: its distance and ground height, if there is one near. */
  edge: { metres: number; ground: number | null } | null;
}

/**
 * Works out and saves the hint for one subscription's home spot. Returns null (and saves
 * nothing, so it is tried again later) if a service fails or there is no home spot.
 */
export async function checkHomeRisk(
  db: pg.ClientBase,
  subscriptionId: string,
  fetchFn: Fetch = fetch,
  now: Date = new Date(),
): Promise<HomeRisk | null> {
  const found = await db.query<{
    lat: number;
    lon: number;
    edge_lat: number | null;
    edge_lon: number | null;
    edge_metres: number | null;
  }>(
    `SELECT ST_Y(s.home_location::geometry) AS lat, ST_X(s.home_location::geometry) AS lon,
            ST_Y(edge.point) AS edge_lat, ST_X(edge.point) AS edge_lon, edge.metres AS edge_metres
     FROM subscriptions s
     LEFT JOIN LATERAL (
       SELECT ST_ClosestPoint(ST_Boundary(fa.geometry::geometry), s.home_location::geometry) AS point,
              ST_Distance(ST_Boundary(fa.geometry::geometry)::geography, s.home_location) AS metres
       FROM flood_areas fa
       WHERE fa.geometry IS NOT NULL AND ST_DWithin(fa.geometry, s.home_location, $2)
       ORDER BY fa.kind = 'warning' DESC, ST_Distance(fa.geometry, s.home_location)
       LIMIT 1
     ) edge ON true
     WHERE s.id = $1 AND s.home_location IS NOT NULL`,
    [subscriptionId, FLOOD_BUFFER_METRES],
  );
  const home = found.rows[0];
  if (!home) return null;

  let risk: HomeRisk;
  try {
    const band = await fetchRiskBand(home.lat, home.lon, fetchFn);
    const homeGround = await fetchGroundHeight(home.lat, home.lon, fetchFn);
    const edge =
      home.edge_lat !== null && home.edge_lon !== null
        ? {
            metres: Math.round(home.edge_metres ?? 0),
            ground: await fetchGroundHeight(
              home.edge_lat,
              home.edge_lon,
              fetchFn,
            ),
          }
        : null;
    risk = { band, homeGround, edge };
  } catch (err) {
    console.warn(
      `Home risk for subscription ${subscriptionId} failed; will retry`,
      err,
    );
    return null;
  }
  await db.query(
    `UPDATE subscriptions SET home_risk_band = $2, home_ground_m = $3, edge_ground_m = $4,
       edge_metres = $5, home_risk_checked_at = $6
     WHERE id = $1`,
    [
      subscriptionId,
      risk.band,
      risk.homeGround,
      risk.edge?.ground ?? null,
      risk.edge?.metres ?? null,
      now,
    ],
  );
  return risk;
}

/** The saved hint, if it has been worked out. */
export async function homeRiskFor(
  db: pg.ClientBase,
  subscriptionId: string,
): Promise<HomeRisk | null> {
  const row = await db.query<{
    band: RiskBand;
    home_ground_m: number | null;
    edge_ground_m: number | null;
    edge_metres: number | null;
  }>(
    `SELECT home_risk_band AS band, home_ground_m, edge_ground_m, edge_metres
     FROM subscriptions WHERE id = $1 AND home_risk_checked_at IS NOT NULL`,
    [subscriptionId],
  );
  const r = row.rows[0];
  if (!r) return null;
  return {
    band: r.band,
    homeGround: r.home_ground_m,
    edge:
      r.edge_metres !== null
        ? { metres: r.edge_metres, ground: r.edge_ground_m }
        : null,
  };
}

/** Home spots whose hint failed earlier (a service was down): tried again in the background. */
export async function recheckHomeRisks(
  db: pg.ClientBase,
  fetchFn: Fetch = fetch,
): Promise<void> {
  const due = await db.query<{ id: string }>(
    `SELECT id FROM subscriptions
     WHERE home_location IS NOT NULL AND home_risk_checked_at IS NULL ORDER BY id LIMIT 20`,
  );
  for (const { id } of due.rows) await checkHomeRisk(db, id, fetchFn);
}
