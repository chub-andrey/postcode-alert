import type pg from "pg";
import { SOURCE } from "../ingest/ea-flood.js";
import type { ReportProblem } from "./problems.js";

// A flood warning is matched to postcodes by its area's outline. If the outline cannot be
// fetched, nobody gets the warning: tell the maintainer when that lasts.

const LATE_MS = 30 * 60_000;

export async function checkFloodOutlines(
  db: pg.ClientBase,
  report: ReportProblem,
  now: Date = new Date(),
): Promise<string[]> {
  const missing = await db.query<{ source_id: string }>(
    `SELECT e.source_id FROM events e
     WHERE e.source = $1 AND e.status = 'active' AND e.first_seen_at < $2
       AND NOT EXISTS (
         SELECT 1 FROM flood_areas fa WHERE fa.id = e.source_id AND fa.geometry IS NOT NULL
       )
     ORDER BY e.source_id`,
    [SOURCE, new Date(now.getTime() - LATE_MS)],
  );
  const ids = missing.rows.map((r) => r.source_id);
  if (ids.length > 0) {
    await report(
      "flood-outlines",
      `⚠️ No outline for flood area ${ids.join(", ")} after 30 minutes: nobody can get these warnings until it is fetched.`,
    );
  }
  return ids;
}
