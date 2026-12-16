import type pg from "pg";
import { fetchAirQualityForecast, SOURCE } from "./defra-air-quality.js";
import { recordFailure, recordSuccess } from "./feed-health.js";

type Fetch = typeof fetch;

export type AirPollResult =
  { ok: true; points: number } | { ok: false; error: string };

/**
 * One fetch of the DEFRA forecast, replacing the stored points. Any failure keeps the
 * previous forecast and is recorded in feed_health.
 */
export async function pollAirQuality(
  db: pg.ClientBase,
  fetchFn: Fetch = fetch,
  minPoints?: number,
): Promise<AirPollResult> {
  try {
    const forecast = await fetchAirQualityForecast(
      fetchFn,
      undefined,
      minPoints,
    );
    const p = forecast.points;
    await db.query("BEGIN");
    try {
      await db.query(
        `INSERT INTO aq_points (name, location, forecast, issued_at)
         SELECT name, ST_MakePoint(lon, lat)::geography, forecast, $5
         FROM unnest($1::text[], $2::float8[], $3::float8[], $4::jsonb[])
           AS t(name, lat, lon, forecast)
         ON CONFLICT (name) DO UPDATE SET location = EXCLUDED.location,
           forecast = EXCLUDED.forecast, issued_at = EXCLUDED.issued_at, fetched_at = now()`,
        [
          p.map((x) => x.name),
          p.map((x) => x.latitude),
          p.map((x) => x.longitude),
          p.map((x) => JSON.stringify(x.days)),
          forecast.issuedAt,
        ],
      );
      await db.query("DELETE FROM aq_points WHERE NOT (name = ANY ($1))", [
        p.map((x) => x.name),
      ]);
      await db.query("COMMIT");
    } catch (err) {
      await db.query("ROLLBACK");
      throw err;
    }
    await recordSuccess(db, SOURCE);
    return { ok: true, points: p.length };
  } catch (err) {
    await recordFailure(db, SOURCE, err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
