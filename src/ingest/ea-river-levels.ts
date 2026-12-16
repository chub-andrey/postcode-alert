import { getJson } from "../http.js";

// EA river gauges (flood-monitoring API, no key, Open Government Licence): the gauge on a
// flood area's own river nearest the area, its usual range, and its latest readings.
// Fixtures with real responses are in test/fixtures/ea-river-levels.

const BASE_URL = "https://environment.data.gov.uk/flood-monitoring";
/** EA can take over 20 s on station searches at times; these run in the background round. */
const LOOKUP_TIMEOUT_MS = 45_000;
const TIMEOUT_MS = 20_000;
/** Only gauges this close to the flood area's centre. */
const SEARCH_KM = 15;

type Fetch = typeof fetch;

export interface Gauge {
  stationId: string;
  label: string;
  river: string;
  measureId: string;
  typicalLow: number;
  typicalHigh: number;
}

export type Trend = "rising" | "falling" | "steady";

export interface RiverLevel {
  gauge: Gauge;
  metres: number;
  at: Date;
  trend: Trend;
}

interface AreaItem {
  riverOrSea?: string;
  lat?: number;
  long?: number;
}

interface MeasureItem {
  "@id": string;
  parameter?: string;
  qualifier?: string;
}

interface StationItem {
  "@id": string;
  notation: string;
  label: string;
  riverName?: string;
  lat?: number;
  long?: number;
  status?: string;
  measures?: MeasureItem | MeasureItem[];
  stageScale?: string | { typicalRangeLow?: number; typicalRangeHigh?: number };
}

interface ReadingItem {
  dateTime: string;
  value: number;
}

/**
 * The gauge to show for a flood area, or null if there is none on its river within reach
 * (coastal areas, rivers EA does not gauge). Throws if EA fails, so the caller can retry.
 */
export async function findGauge(
  areaId: string,
  fetchFn: Fetch = fetch,
): Promise<Gauge | null> {
  const area = await getJson<{ items: AreaItem }>(
    `${BASE_URL}/id/floodAreas/${encodeURIComponent(areaId)}`,
    fetchFn,
    LOOKUP_TIMEOUT_MS,
    `EA flood area ${areaId}`,
  );
  const rivers = riverNames(area?.items.riverOrSea ?? "");
  const { lat, long } = area?.items ?? {};
  if (rivers.length === 0 || lat === undefined || long === undefined)
    return null;

  // By place only, then matched on river here: one area can name several rivers
  // ("Derwent, Stonethwaite Beck"), and EA answers this faster than a riverName search.
  const params = new URLSearchParams({
    parameter: "level",
    lat: String(lat),
    long: String(long),
    dist: String(SEARCH_KM),
  });
  const list = await getJson<{ items: StationItem[] }>(
    `${BASE_URL}/id/stations?${params}`,
    fetchFn,
    LOOKUP_TIMEOUT_MS,
    `EA gauges near flood area ${areaId}`,
  );
  if (!list || !Array.isArray(list.items)) {
    throw new Error(`EA gauges near flood area ${areaId}: unexpected response`);
  }
  const candidates = list.items
    .filter(
      (s) =>
        rivers.includes(riverKey(s.riverName ?? "")) &&
        s.status?.endsWith("statusActive") &&
        stageMeasure(s) !== null &&
        s.lat !== undefined &&
        s.long !== undefined,
    )
    .sort(
      (a, b) =>
        km(lat, long, a.lat!, a.long!) - km(lat, long, b.lat!, b.long!) ||
        a.notation.localeCompare(b.notation),
    );

  // The list has no usual range; the station's own page does. Some stations have none.
  for (const s of candidates) {
    const station = await getJson<{ items: StationItem }>(
      `${BASE_URL}/id/stations/${encodeURIComponent(s.notation)}`,
      fetchFn,
      LOOKUP_TIMEOUT_MS,
      `EA gauge ${s.notation}`,
    );
    const scale = station?.items.stageScale;
    if (
      typeof scale !== "object" ||
      typeof scale.typicalRangeLow !== "number" ||
      typeof scale.typicalRangeHigh !== "number"
    )
      continue;
    return {
      stationId: s.notation,
      label: s.label.trim(),
      river: s.riverName!.trim(),
      measureId: stageMeasure(s)!,
      typicalLow: scale.typicalRangeLow,
      typicalHigh: scale.typicalRangeHigh,
    };
  }
  return null;
}

/** The latest reading and its trend over about an hour; null if no reading in the last 2 hours. */
export async function latestLevel(
  gauge: Gauge,
  now: Date,
  fetchFn: Fetch = fetch,
): Promise<RiverLevel | null> {
  const body = await getJson<{ items: ReadingItem[] }>(
    `${BASE_URL}/id/measures/${encodeURIComponent(gauge.measureId)}/readings?_sorted&_limit=12`,
    fetchFn,
    TIMEOUT_MS,
    `EA readings for ${gauge.label}`,
  );
  if (!body || !Array.isArray(body.items)) {
    throw new Error(`EA readings for ${gauge.label}: unexpected response`);
  }
  return levelFrom(gauge, body.items, now);
}

const STALE_MS = 2 * 3_600_000;
const TREND_AFTER_MS = 45 * 60_000;
/** A change smaller than this over the hour is "steady". */
const TREND_METRES = 0.01;

/** A reading older than this is not shown. */
export const LEVEL_STALE_MS = STALE_MS;

export function levelFrom(
  gauge: Gauge,
  items: ReadingItem[],
  now: Date,
): RiverLevel | null {
  const readings = items
    .filter(
      (r) =>
        typeof r.value === "number" && !Number.isNaN(Date.parse(r.dateTime)),
    )
    .map((r) => ({ at: new Date(r.dateTime), metres: r.value }))
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  const latest = readings[0];
  if (!latest || now.getTime() - latest.at.getTime() > STALE_MS) return null;
  // The newest reading at least 45 minutes older than the latest.
  const earlier = readings.find(
    (r) => latest.at.getTime() - r.at.getTime() >= TREND_AFTER_MS,
  );
  const change = earlier ? latest.metres - earlier.metres : 0;
  const trend: Trend = !earlier
    ? "steady"
    : change >= TREND_METRES
      ? "rising"
      : change <= -TREND_METRES
        ? "falling"
        : "steady";
  return { gauge, metres: latest.metres, at: latest.at, trend };
}

/** "River Severn" and "Severn" are the same river; "" is none. */
function riverKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/^river\s+/, "");
}

/** The rivers a flood area names: "Derwent, Stonethwaite Beck" → ["derwent", "stonethwaite beck"]. */
export function riverNames(riverOrSea: string): string[] {
  return riverOrSea
    .split(/,|\band\b/)
    .map(riverKey)
    .filter((n) => n !== "");
}

/** The plain stage level measure (not "Downstream Stage" or tidal ones). */
function stageMeasure(s: StationItem): string | null {
  const list = Array.isArray(s.measures)
    ? s.measures
    : s.measures
      ? [s.measures]
      : [];
  const m = list.find(
    (x) => x.parameter === "level" && x.qualifier === "Stage",
  );
  return m ? m["@id"].split("/").pop()! : null;
}

function km(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const x = (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
  const y = (lat2 - lat1) * rad;
  return Math.hypot(x, y) * 6371;
}
