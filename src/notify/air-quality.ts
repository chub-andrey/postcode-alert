import type pg from "pg";
import type { Channel } from "../channels/channel.js";
import { type DaqiBand, daqiBand } from "../ingest/defra-air-quality.js";
import { type AirChange, type AirDay, airMessage } from "../messages/air.js";
import { inQuietHours } from "./flood.js";
import { sendTo } from "./send.js";

// Air quality alerts, worked out from state: the forecast at each postcode's nearest point
// for today and tomorrow, against what we last told that person (subscriptions.aq_told).
//   High or Very High, not told yet      → alert
//   raised to Very High                  → "raised"
//   Very High back to High               → "lowered"
//   back below High after an alert       → "improving"
// Quiet hours hold every air quality message; state only changes once a message is sent.

/** A forecast older than this is not trusted: no alerts, and no "improving" either. */
const STALE_MS = 48 * 3_600_000;

type Told = "high" | "very_high" | null;

const RANK: Record<DaqiBand, number> = {
  low: 0,
  moderate: 1,
  high: 2,
  very_high: 3,
};

export interface AirNotifyResult {
  sent: number;
  held: number;
  failed: number;
}

interface Row {
  subscription_id: string;
  label: string;
  postcode: string;
  aq_told: Told;
  channel: string;
  channel_user_id: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  point_name: string;
  forecast: { date: string; index: number }[];
  issued_at: Date;
}

export async function notifyAirQuality(
  db: pg.ClientBase,
  options: { channels: Record<string, Channel>; now?: Date },
): Promise<AirNotifyResult> {
  const now = options.now ?? new Date();
  const today = ukDate(now);
  const tomorrow = nextDay(today);

  const rows = await db.query<Row>(
    `SELECT s.id AS subscription_id, s.label, s.postcode, s.aq_told,
            u.channel, u.channel_user_id,
            u.quiet_hours_start::text, u.quiet_hours_end::text,
            p.name AS point_name, p.forecast, p.issued_at
     FROM subscriptions s
     JOIN users u ON u.id = s.user_id AND u.blocked_at IS NULL
     CROSS JOIN LATERAL (
       SELECT name, forecast, issued_at FROM aq_points
       ORDER BY location <-> s.location LIMIT 1
     ) p
     ORDER BY s.id`,
  );

  const result: AirNotifyResult = { sent: 0, held: 0, failed: 0 };
  for (const row of rows.rows) {
    if (now.getTime() - row.issued_at.getTime() > STALE_MS) continue;
    const days: AirDay[] = row.forecast
      .filter((d) => d.date === today || d.date === tomorrow)
      .map((d) => ({ ...d, band: daqiBand(d.index) }));
    if (days.length === 0) continue;
    const worst = days.reduce(
      (a, d) => (RANK[d.band] > RANK[a] ? d.band : a),
      "low" as DaqiBand,
    );

    const decision = decide(row.aq_told, worst);
    if (!decision) continue;
    if (inQuietHours(row.quiet_hours_start, row.quiet_hours_end, now)) {
      result.held++;
      continue;
    }
    const text = airMessage(
      row,
      decision.change,
      worst,
      days,
      row.point_name,
      today,
    );
    if (
      (await sendTo(db, options.channels, row, "air_quality", text)) !== "sent"
    ) {
      result.failed++;
      continue;
    }
    await db.query("UPDATE subscriptions SET aq_told = $2 WHERE id = $1", [
      row.subscription_id,
      decision.told,
    ]);
    result.sent++;
  }
  return result;
}

/** What to say, given what the person was last told and the worst level now; null = nothing. */
export function decide(
  told: Told,
  worst: DaqiBand,
): { change: AirChange; told: Told } | null {
  const alerting = worst === "high" || worst === "very_high";
  if (!told) return alerting ? { change: "new", told: worst } : null;
  if (!alerting) return { change: "improving", told: null };
  if (worst === told) return null;
  return worst === "very_high"
    ? { change: "raised", told: "very_high" }
    : { change: "lowered", told: "high" };
}

/** Nearest forecast point to a subscription and today's level there, for the postcode card. */
export async function airQualityFor(
  db: pg.ClientBase,
  subscriptionId: string,
  now: Date = new Date(),
): Promise<{ name: string; metres: number; today: AirDay | null } | null> {
  const row = await db.query<{
    name: string;
    metres: number;
    forecast: { date: string; index: number }[];
    issued_at: Date;
  }>(
    `SELECT p.name, ST_Distance(p.location, s.location) AS metres, p.forecast, p.issued_at
     FROM subscriptions s
     CROSS JOIN LATERAL (
       SELECT name, location, forecast, issued_at FROM aq_points
       ORDER BY location <-> s.location LIMIT 1
     ) p
     WHERE s.id = $1`,
    [subscriptionId],
  );
  const p = row.rows[0];
  if (!p) return null;
  const today = ukDate(now);
  const day =
    now.getTime() - p.issued_at.getTime() > STALE_MS
      ? undefined
      : p.forecast.find((d) => d.date === today);
  return {
    name: p.name,
    metres: p.metres,
    today: day ? { ...day, band: daqiBand(day.index) } : null,
  };
}

const ukDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function ukDate(when: Date): string {
  return ukDay.format(when);
}

function nextDay(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
