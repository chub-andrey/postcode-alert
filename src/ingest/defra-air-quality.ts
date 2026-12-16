import type { NormalisedEvent } from "../events.js";

// DEFRA UK-AIR air pollution forecast: Daily Air Quality Index (DAQI, 1–10) for the next
// five days at ~5,900 points across the UK. RSS, no key, issued once a day (~06:00 UK).
// https://uk-air.defra.gov.uk/forecasting/
// Fixtures with real responses are in test/fixtures/defra-air-quality.

const FORECAST_URL = "https://uk-air.defra.gov.uk/assets/rss/forecast.xml";
const DEFAULT_TIMEOUT_MS = 30_000;
/** The real feed has ~5,900 points; far fewer means a broken or truncated file. */
const MIN_POINTS = 1_000;

export const SOURCE = "defra_aq";

export type DaqiBand = "low" | "moderate" | "high" | "very_high";

export interface DaqiDay {
  /** UK calendar date, YYYY-MM-DD. */
  date: string;
  index: number;
}

export interface ForecastPoint {
  name: string;
  latitude: number;
  longitude: number;
  days: DaqiDay[];
}

export interface AirQualityForecast {
  issuedAt: Date;
  points: ForecastPoint[];
}

type Fetch = typeof fetch;

/**
 * Fetches and parses the whole forecast. Throws on any failure or unexpected shape,
 * so the caller can tell "the feed is down" apart from "the air is clean".
 */
export async function fetchAirQualityForecast(
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  minPoints: number = MIN_POINTS,
): Promise<AirQualityForecast> {
  let response: Response;
  try {
    response = await fetchFn(FORECAST_URL, {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(`DEFRA air quality timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    }
    throw err;
  }
  if (!response.ok)
    throw new Error(`DEFRA air quality failed with HTTP ${response.status}`);
  const forecast = parseForecast(await response.text());
  if (forecast.points.length < minPoints) {
    throw new Error(
      `DEFRA air quality has only ${forecast.points.length} points`,
    );
  }
  return forecast;
}

const ITEM = /<item>([\s\S]*?)<\/item>/g;
const DMS =
  /(\d+)&deg;(\d+)&acute;([\d.]+)&quot;([NS])\s+(\d+)&deg;(\d+)&acute;([\d.]+)&quot;([EW])/;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Parses the RSS text. Every item must parse; one bad item means the format changed. */
export function parseForecast(xml: string): AirQualityForecast {
  if (!/<rss[\s>]/.test(xml) || !xml.includes("<channel>")) {
    throw new Error("DEFRA air quality response is not the expected RSS");
  }
  const points: ForecastPoint[] = [];
  let issuedAt: Date | null = null;
  for (const [, item] of xml.matchAll(ITEM)) {
    const name = tag(item!, "title");
    const description = tag(item!, "description");
    const pubDate = new Date(tag(item!, "pubDate"));
    if (Number.isNaN(pubDate.getTime()))
      throw new Error(`Bad pubDate for ${name}`);
    issuedAt ??= pubDate;

    const where = DMS.exec(description);
    if (!where) throw new Error(`No location for ${name}`);
    const values = [
      ...description.matchAll(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun): (\d+)/g),
    ];
    if (values.length === 0) throw new Error(`No index levels for ${name}`);

    const first = ukDate(pubDate);
    const days = values.map(([, weekday, value], i) => {
      const date = addDays(first, i);
      if (weekdayOf(date) !== weekday) {
        throw new Error(`${name}: ${weekday} does not match ${date}`);
      }
      return { date, index: daqi(value!, name) };
    });
    points.push({
      name,
      latitude: degrees(where[1]!, where[2]!, where[3]!, where[4] === "S"),
      longitude: degrees(where[5]!, where[6]!, where[7]!, where[8] === "W"),
      days,
    });
  }
  if (!issuedAt)
    throw new Error("DEFRA air quality response has no forecast points");
  return { issuedAt, points };
}

/** DAQI value → band. Throws on anything outside 1–10. */
export function daqiBand(index: number): DaqiBand {
  if (!Number.isInteger(index) || index < 1 || index > 10) {
    throw new Error(`DAQI out of range: ${index}`);
  }
  return index <= 3
    ? "low"
    : index <= 6
      ? "moderate"
      : index <= 9
        ? "high"
        : "very_high";
}

const BAND_NAMES: Record<DaqiBand, string> = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  very_high: "Very High",
};

/**
 * Turns the forecast into events: one per point and day that is High or Very High.
 * Low and Moderate days are not events (nothing to tell anyone).
 */
export function normaliseForecast(
  forecast: AirQualityForecast,
): NormalisedEvent[] {
  const events: NormalisedEvent[] = [];
  for (const point of forecast.points) {
    for (const day of point.days) {
      const band = daqiBand(day.index);
      if (band !== "high" && band !== "very_high") continue;
      events.push({
        source: SOURCE,
        sourceId: `${point.name}|${day.date}`,
        type: "air_quality",
        severity: band,
        status: "active",
        title: `${BAND_NAMES[band]} air pollution forecast`,
        details: `${point.name}: ${day.index} out of 10`,
        validFrom: null,
        raw: {
          point: point.name,
          latitude: point.latitude,
          longitude: point.longitude,
          ...day,
        },
      });
    }
  }
  return events;
}

function tag(item: string, name: string): string {
  const match = new RegExp(
    `<${name}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`,
  ).exec(item);
  if (!match) throw new Error(`DEFRA item has no <${name}>`);
  return match[1]!.trim();
}

function daqi(text: string, name: string): number {
  const value = Number(text);
  try {
    daqiBand(value);
  } catch (err) {
    throw new Error(`${name}: DAQI ${text} is not 1–10`, { cause: err });
  }
  return value;
}

function degrees(d: string, m: string, s: string, negative: boolean): number {
  const value = Number(d) + Number(m) / 60 + Number(s) / 3600;
  return negative ? -value : value;
}

const ukDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The UK calendar date of an instant, YYYY-MM-DD. */
function ukDate(when: Date): string {
  return ukDay.format(when);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weekdayOf(date: string): string {
  return WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
}
