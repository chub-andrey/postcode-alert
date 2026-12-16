import type pg from "pg";
import { recordFailure, recordSuccess } from "../ingest/feed-health.js";
import {
  lookupPostcode,
  type PostcodeLookup,
  SOURCE as POSTCODES_SOURCE,
} from "../postcodes-io.js";
import { type RadioTip, radioFor } from "./radio.js";

// The radio tip for a followed postcode, from the place stored with it.

/** Columns to select from `subscriptions s` for radioForRow. */
export const PLACE_COLUMNS = `s.country, s.region, s.admin_county, s.admin_district,
  ST_Y(s.location::geometry) AS latitude, ST_X(s.location::geometry) AS longitude`;

export interface PlaceRow {
  country: string | null;
  region: string | null;
  admin_county: string | null;
  admin_district: string | null;
  latitude: number;
  longitude: number;
}

export function radioForRow(row: PlaceRow): RadioTip | null {
  return radioFor({
    country: row.country,
    region: row.region,
    adminCounty: row.admin_county,
    adminDistrict: row.admin_district,
    latitude: row.latitude,
    longitude: row.longitude,
  });
}

export async function radioForSubscription(
  db: pg.ClientBase,
  subscriptionId: string,
): Promise<RadioTip | null> {
  const result = await db.query<PlaceRow>(
    `SELECT ${PLACE_COLUMNS} FROM subscriptions s WHERE s.id = $1`,
    [subscriptionId],
  );
  return result.rows[0] ? radioForRow(result.rows[0]) : null;
}

type Lookup = (postcode: string) => Promise<PostcodeLookup>;

/**
 * Looks up the place of postcodes added before we stored it. A failed lookup leaves the
 * row for the next run; a postcode postcodes.io no longer knows keeps what we have.
 */
export async function fillMissingPlaces(
  db: pg.ClientBase,
  lookup: Lookup = (p) => lookupPostcode(p),
): Promise<number> {
  const missing = await db.query<{ id: string; postcode: string }>(
    "SELECT id, postcode FROM subscriptions WHERE NOT place_known ORDER BY id LIMIT 50",
  );
  let filled = 0;
  for (const { id, postcode } of missing.rows) {
    let found: PostcodeLookup;
    try {
      found = await lookup(postcode);
    } catch (err) {
      await recordFailure(db, POSTCODES_SOURCE, err);
      continue;
    }
    await recordSuccess(db, POSTCODES_SOURCE);
    if (found.status === "found") {
      await db.query(
        `UPDATE subscriptions SET region = $2, admin_county = $3, admin_district = $4,
           place_known = true WHERE id = $1`,
        [id, found.region, found.adminCounty, found.adminDistrict],
      );
      filled++;
    } else {
      await db.query(
        "UPDATE subscriptions SET place_known = true WHERE id = $1",
        [id],
      );
    }
  }
  return filled;
}
