import type pg from "pg";
import {
  SOURCE as AQ_SOURCE,
  type DaqiBand,
  daqiBand,
} from "./ingest/defra-air-quality.js";
import { SOURCE as FLOOD_SOURCE } from "./ingest/ea-flood.js";
import { SOURCE as WEATHER_SOURCE } from "./ingest/met-office-warnings.js";
import { type ActiveWeather, weatherWarningsFor } from "./notify/weather.js";
import { SOURCE as NGED_SOURCE } from "./ingest/nged-power-cuts.js";
import { staleMs } from "./feeds.js";
import { type FloodHistory, floodHistoryFor } from "./history/flood-history.js";
import { networkOperatorFor } from "./network-areas.js";
import {
  type ActiveHealthAlert,
  healthAlertsFor,
} from "./notify/health-alerts.js";
import {
  inSeason,
  SOURCES as UKHSA_SOURCES,
} from "./ingest/ukhsa-health-alerts.js";
import { type HomeRisk, homeRiskFor } from "./home-risk.js";
import { OTHER_OPERATORS, POWER_OPERATORS } from "./power-operators.js";
import type { RadioTip } from "./radio/radio.js";
import { radioForSubscription } from "./radio/subscription-radio.js";
import { type ActiveFlood, activeFloodsFor } from "./notify/flood.js";
import type { FloodStatus } from "./subscriptions.js";
import { parseUkLocalTime as ukLocal } from "./time.js";

// What is happening at one postcode right now, for /status. Every part says whether its
// feed is working, so "no data" never reads as "all clear".

const FORECAST_STALE_MS = 48 * 3_600_000;
/** How often the bot polls floods and power cuts (src/cli/bot.ts). */
export const POLL_MS = 5 * 60_000;
/** How often the bot polls Met Office warnings (src/cli/bot.ts). */
export const WEATHER_POLL_MS = 2 * 60_000;

/** The next poll after `at`, or null if it is already overdue or never ran. */
function nextAfter(at: Date | null, every: number, now: Date): Date | null {
  if (!at) return null;
  const next = at.getTime() + every;
  return next > now.getTime() ? new Date(next) : null;
}

/** The next daily issue after `now`, assuming the same time of day as the last one. */
function nextDaily(issued: Date, now: Date): Date {
  let next = issued.getTime() + 86_400_000;
  while (next <= now.getTime()) next += 86_400_000;
  return new Date(next);
}

export interface PowerCutNow {
  planned: boolean;
  since: Date | null;
  plannedEnd: Date | null;
  homesOff: number | null;
  etr: Date | null;
}

export interface AirDayNow {
  day: "today" | "tomorrow";
  date: string;
  index: number;
  band: DaqiBand;
}

export interface PostcodeStatus {
  label: string;
  postcode: string;
  floods: {
    feedOk: boolean;
    status: FloodStatus;
    active: ActiveFlood[];
    history?: FloodHistory | null;
    /** What the official maps say about the home's spot, if one is set and checked. */
    home?: HomeRisk | null;
  };
  /**
   * feed: the operator that serves this postcode and whether its feed works now; null
   * where we do not read that operator's power cuts (yet).
   * operator: who runs the network here and their power cut page, if we know.
   * dataAsOf: when NGED built the file we last read (its upload_date), for NGED postcodes.
   */
  power: {
    feed: { name: string; ok: boolean } | null;
    operator: { name: string; mapUrl: string } | null;
    cuts: PowerCutNow[];
    dataAsOf: Date | null;
  };
  weather: { feedOk: boolean; warnings: ActiveWeather[] };
  /** UKHSA cold and heat health alerts (England only); null elsewhere. */
  health: {
    cold: { feedOk: boolean; inSeason: boolean };
    heat: { feedOk: boolean; inSeason: boolean };
    alerts: ActiveHealthAlert[];
  } | null;
  /** issuedAt: when Defra issued the forecast we hold. */
  air: { feedOk: boolean; days: AirDayNow[]; issuedAt: Date | null };
  radio: RadioTip | null;
  /** When we last fetched each source successfully, and when we expect to next. */
  freshness: {
    floodsCheckedAt: Date | null;
    weatherCheckedAt: Date | null;
    nextWeatherCheckAt: Date | null;
    powerCheckedAt: Date | null;
    nextCheckAt: Date | null;
    nextForecastAt: Date | null;
  };
}

/** Null if the subscription does not exist or belongs to someone else. */
export async function postcodeStatus(
  db: pg.ClientBase,
  subscriptionId: string,
  userId: string,
  now: Date = new Date(),
): Promise<PostcodeStatus | null> {
  const sub = await db.query<{
    label: string;
    postcode: string;
    flood_status: FloodStatus;
    country: string | null;
  }>(
    "SELECT label, postcode, flood_status, country FROM subscriptions WHERE id = $1 AND user_id = $2",
    [subscriptionId, userId],
  );
  const s = sub.rows[0];
  if (!s) return null;

  const health = await db.query<{
    source: string;
    last_success_at: Date | null;
    consecutive_failures: number;
  }>("SELECT source, last_success_at, consecutive_failures FROM feed_health");
  const checkedAt = (source: string) =>
    health.rows.find((r) => r.source === source)?.last_success_at ?? null;
  const nextCheck = () => {
    const times = [
      checkedAt(FLOOD_SOURCE),
      ...POWER_OPERATORS.map((o) => checkedAt(o.source)),
    ].filter((t): t is Date => t !== null);
    if (times.length === 0) return null;
    const next = Math.max(...times.map((t) => t.getTime())) + POLL_MS;
    return next > now.getTime() ? new Date(next) : null;
  };
  const ok = (source: string) => {
    const h = health.rows.find((r) => r.source === source);
    return (
      !!h?.last_success_at &&
      h.consecutive_failures === 0 &&
      now.getTime() - h.last_success_at.getTime() <= staleMs(source)
    );
  };

  const network =
    s.country === "Northern Ireland"
      ? "NIE"
      : await networkOperatorFor(db, subscriptionId);
  const operator = POWER_OPERATORS.find((o) => o.network === network) ?? null;
  const anyOperator =
    operator ?? OTHER_OPERATORS.find((o) => o.network === network) ?? null;

  const cuts = await db.query<{
    severity: string;
    valid_from: Date | null;
    etr: Date | null;
    valid_to: Date | null;
    homes_off: number | null;
  }>(
    `SELECT e.severity, e.valid_from, e.etr, e.valid_to, e.homes_off FROM events e
     WHERE e.type = 'power_cut' AND e.status = 'active' AND $1 = ANY (e.postcodes)
     ORDER BY e.valid_from`,
    [s.postcode],
  );

  const asOf = await db.query<{ upload: string | null }>(
    `SELECT max(raw->>'upload_date') AS upload FROM events
     WHERE source = $1 AND status = 'active'`,
    [NGED_SOURCE],
  );
  const upload = asOf.rows[0]?.upload;

  const air = await db.query<{
    forecast: { date: string; index: number }[];
    issued_at: Date;
  }>(
    `SELECT p.forecast, p.issued_at FROM subscriptions s
     CROSS JOIN LATERAL (
       SELECT forecast, issued_at FROM aq_points ORDER BY location <-> s.location LIMIT 1
     ) p WHERE s.id = $1`,
    [subscriptionId],
  );
  const today = ukDate(now);
  // A calendar day on, not 24 hours: the day the clocks go back has 25.
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
  const point = air.rows[0];
  const days =
    point && now.getTime() - point.issued_at.getTime() <= FORECAST_STALE_MS
      ? point.forecast
          .filter((d) => d.date === today || d.date === tomorrow)
          .map((d) => ({
            ...d,
            day: d.date === today ? ("today" as const) : ("tomorrow" as const),
            band: daqiBand(d.index),
          }))
      : [];

  return {
    label: s.label,
    postcode: s.postcode,
    floods: {
      feedOk: ok(FLOOD_SOURCE),
      status: s.flood_status,
      active: await activeFloodsFor(db, subscriptionId),
      history: await floodHistoryFor(db, subscriptionId, s.flood_status),
      home: await homeRiskFor(db, subscriptionId),
    },
    power: {
      feed: operator ? { name: operator.name, ok: ok(operator.source) } : null,
      operator: anyOperator
        ? { name: anyOperator.name, mapUrl: anyOperator.mapUrl }
        : null,
      cuts: cuts.rows.map((c) => ({
        planned: c.severity === "planned",
        since: c.valid_from,
        plannedEnd: c.valid_to,
        homesOff: c.homes_off,
        etr: c.etr,
      })),
      dataAsOf:
        upload && operator?.source === NGED_SOURCE ? ukLocal(upload) : null,
    },
    weather: {
      feedOk: ok(WEATHER_SOURCE),
      warnings: await weatherWarningsFor(db, subscriptionId, now),
    },
    health:
      s.country === "England"
        ? {
            cold: {
              feedOk: ok(UKHSA_SOURCES.cold),
              inSeason: inSeason("cold", today),
            },
            heat: {
              feedOk: ok(UKHSA_SOURCES.heat),
              inSeason: inSeason("heat", today),
            },
            alerts: await healthAlertsFor(db, subscriptionId, now),
          }
        : null,
    air: {
      // A working feed with no forecast for here is "no forecast yet", not Defra's fault.
      feedOk: ok(AQ_SOURCE),
      days,
      issuedAt: point?.issued_at ?? null,
    },
    radio: await radioForSubscription(db, subscriptionId),
    freshness: {
      floodsCheckedAt: checkedAt(FLOOD_SOURCE),
      weatherCheckedAt: checkedAt(WEATHER_SOURCE),
      nextWeatherCheckAt: nextAfter(
        checkedAt(WEATHER_SOURCE),
        WEATHER_POLL_MS,
        now,
      ),
      // Without an operator of our own here, the oldest check: no part is older than this.
      powerCheckedAt: operator
        ? checkedAt(operator.source)
        : oldest(POWER_OPERATORS.map((o) => checkedAt(o.source))),
      nextCheckAt: nextCheck(),
      // Defra issues one forecast a day, at about the same time.
      nextForecastAt: point ? nextDaily(point.issued_at, now) : null,
    },
  };
}

function oldest(times: (Date | null)[]): Date | null {
  if (times.some((t) => t === null)) return null;
  return new Date(Math.min(...times.map((t) => t!.getTime())));
}

const ukDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" });

function ukDate(when: Date): string {
  return ukDay.format(when);
}
