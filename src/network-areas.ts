import { readFileSync } from "node:fs";
import type pg from "pg";

// Which electricity network operator serves a postcode, from NESO's approximate licence
// area boundaries (GB only; simplified to 100 m and converted to WGS84 for this repo).
// Northern Ireland is not in the file, so it has no operator here.

const FILE = new URL("../data/network-areas.geojson", import.meta.url);

/** A postcode just outside every area (on the coast, say) takes the nearest within this. */
const NEAREST_METRES = 5_000;

interface AreaFile {
  features: {
    properties: { dno: string; area: string };
    geometry: unknown;
  }[];
}

/** Loads the areas once into an empty table; does nothing if they are already there. */
export async function loadNetworkAreas(db: pg.ClientBase): Promise<void> {
  const has = await db.query("SELECT 1 FROM network_areas LIMIT 1");
  if (has.rowCount) return;
  const file = JSON.parse(readFileSync(FILE, "utf8")) as AreaFile;
  if (!Array.isArray(file.features) || file.features.length === 0) {
    throw new Error("data/network-areas.geojson has no areas");
  }
  for (const f of file.features) {
    await db.query(
      `INSERT INTO network_areas (operator, area, geometry)
       VALUES ($1, $2, ST_GeomFromGeoJSON($3)::geography)`,
      [f.properties.dno, f.properties.area, JSON.stringify(f.geometry)],
    );
  }
}

/** The operator's short name in NESO's file (e.g. "NGED", "SPEN"), or null if none. */
export async function networkOperatorFor(
  db: pg.ClientBase,
  subscriptionId: string,
): Promise<string | null> {
  const result = await db.query<{ operator: string }>(
    `SELECT a.operator FROM subscriptions s
     JOIN network_areas a ON ST_DWithin(a.geometry, s.location, $2)
     WHERE s.id = $1
     ORDER BY ST_Distance(a.geometry, s.location)
     LIMIT 1`,
    [subscriptionId, NEAREST_METRES],
  );
  return result.rows[0]?.operator ?? null;
}
