import type { NormalisedEvent } from "../events.js";

// Met Office National Severe Weather Warning Service (NSWWS), Weather DataHub v1.1.
// The Atom feed is the source of truth: its "related" link points at a GeoJSON snapshot of
// every warning in force or coming in the next 7 days. The snapshot's address changes on
// every update, so it is always taken from the feed, never built. Needs an API key, sent
// in the `apikey` header and only ever to the Met Office's own host.
// Licence: show "Met Office Weather Warnings", © Crown copyright and the issue time.

export const SOURCE = "met_office";
export const FEED_URL =
  "https://data.hub.api.metoffice.gov.uk/nswws/v1.1/objects/feed";
const HOST = "data.hub.api.metoffice.gov.uk";
const DEFAULT_TIMEOUT_MS = 30_000;

type Fetch = typeof fetch;

export type WeatherLevel = "yellow" | "amber" | "red";

const LEVELS: Record<string, WeatherLevel> = {
  YELLOW: "yellow",
  AMBER: "amber",
  RED: "red",
};

/** The Met Office's weather types, as they name them in messages. */
const WEATHER_TYPES: Record<string, string> = {
  RAIN: "rain",
  THUNDERSTORM: "thunderstorms",
  WIND: "wind",
  SNOW: "snow",
  LIGHTNING: "lightning",
  ICE: "ice",
  EXTREME_HEAT: "extreme heat",
  FOG: "fog",
};

export interface MetOfficeFeed {
  /** Address of the current snapshot of all warnings. */
  issuedUrl: string;
  updated: Date;
}

export interface MetOfficeWarning {
  warningId: string;
  warningVersion: string;
  warningLevel: string;
  warningStatus: string;
  weatherType: string[];
  validFromDate: string;
  validToDate: string;
  issuedDate: string;
  warningHeadline: string;
  whatToExpect: string[];
  warningFurtherDetails?: string | null;
  warningUpdateDescription?: string | null;
  warningLikelihood?: number;
  warningImpact?: number;
  [key: string]: unknown;
}

export interface MetOfficeFeature {
  type: "Feature";
  geometry: { type: string; coordinates: unknown };
  properties: MetOfficeWarning;
}

const REQUIRED = [
  "warningId",
  "warningVersion",
  "warningLevel",
  "warningStatus",
  "weatherType",
  "validFromDate",
  "validToDate",
  "issuedDate",
  "warningHeadline",
  "whatToExpect",
] as const;

async function get(
  url: string,
  apiKey: string,
  fetchFn: Fetch,
  timeoutMs: number,
  what: string,
): Promise<string> {
  // The key goes to the Met Office only, whatever address a feed might contain.
  if (new URL(url).host !== HOST) {
    throw new Error(
      `${what}: refusing to send the API key to ${new URL(url).host}`,
    );
  }
  let response: Response;
  try {
    response = await fetchFn(url, {
      headers: { apikey: apiKey },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(`${what} timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    }
    throw err;
  }
  if (!response.ok) {
    throw new Error(`${what} failed with HTTP ${response.status}`);
  }
  return response.text();
}

/** Reads the Atom feed. Throws if it fails or has no link to the warnings. */
export async function fetchMetOfficeFeed(
  apiKey: string,
  fetchFn: Fetch = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<MetOfficeFeed> {
  return parseMetOfficeFeed(
    await get(FEED_URL, apiKey, fetchFn, timeoutMs, "Met Office warnings feed"),
  );
}

export function parseMetOfficeFeed(xml: string): MetOfficeFeed {
  if (!/<feed[\s>]/.test(xml)) {
    throw new Error("Met Office warnings feed is not an Atom feed");
  }
  const link = /<link\b[^>]*\brel="related"[^>]*>/.exec(xml)?.[0];
  const href = link ? /\bhref="([^"]+)"/.exec(link)?.[1] : undefined;
  if (!href) {
    throw new Error(
      "Met Office warnings feed has no link to the issued warnings",
    );
  }
  const updated = /<updated>([^<]+)<\/updated>/.exec(xml)?.[1];
  const updatedAt = updated ? new Date(updated) : new Date(NaN);
  if (Number.isNaN(updatedAt.getTime())) {
    throw new Error("Met Office warnings feed has no valid update time");
  }
  return { issuedUrl: href.replace(/&amp;/g, "&"), updated: updatedAt };
}

/** Fetches the snapshot of all issued warnings the feed points at. */
export async function fetchMetOfficeWarnings(
  issuedUrl: string,
  apiKey: string,
  fetchFn: Fetch = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<MetOfficeFeature[]> {
  const text = await get(
    issuedUrl,
    apiKey,
    fetchFn,
    timeoutMs,
    "Met Office issued warnings",
  );
  return parseMetOfficeWarnings(text);
}

export function parseMetOfficeWarnings(text: string): MetOfficeFeature[] {
  const body = JSON.parse(text) as { type?: unknown; features?: unknown };
  if (body.type !== "FeatureCollection" || !Array.isArray(body.features)) {
    throw new Error(
      "Met Office issued warnings are not a GeoJSON FeatureCollection",
    );
  }
  for (const feature of body.features as MetOfficeFeature[]) {
    const p = feature?.properties as Record<string, unknown> | undefined;
    for (const field of REQUIRED) {
      if (!p || p[field] === undefined || p[field] === null) {
        throw new Error(`Met Office warning is missing ${field}`);
      }
    }
    if (!feature.geometry?.type) {
      throw new Error(`Met Office warning ${String(p!.warningId)} has no area`);
    }
  }
  return body.features as MetOfficeFeature[];
}

export function normaliseMetOfficeWarning(
  feature: MetOfficeFeature,
): NormalisedEvent {
  const w = feature.properties;
  const level = LEVELS[w.warningLevel];
  if (!level)
    throw new Error(`Unknown Met Office warning level ${w.warningLevel}`);
  const types = w.weatherType.map((t) => {
    const name = WEATHER_TYPES[t];
    if (!name) throw new Error(`Unknown Met Office weather type ${t}`);
    return name;
  });
  return {
    source: SOURCE,
    sourceId: w.warningId,
    type: "weather",
    severity: level,
    // The snapshot lists only warnings in force or to come; the rest have ended.
    status: w.warningStatus === "ISSUED" ? "active" : "ended",
    title: `${weatherLevelName(level)} warning of ${listOf(types)}`,
    details: [
      w.warningHeadline,
      ...w.whatToExpect,
      w.warningFurtherDetails ?? "",
    ]
      .filter((line) => line.trim() !== "")
      .join("\n"),
    validFrom: utc(w.validFromDate, "validFromDate"),
    validTo: utc(w.validToDate, "validToDate"),
    revision: w.warningVersion,
    geometry: feature.geometry,
    raw: feature,
  };
}

export function weatherLevelName(level: WeatherLevel): string {
  return { yellow: "Yellow", amber: "Amber", red: "Red" }[level];
}

export function isWeatherLevel(value: string): value is WeatherLevel {
  return value === "yellow" || value === "amber" || value === "red";
}

function utc(text: string, field: string): Date {
  // The Met Office gives UTC with "Z" or an offset; anything else is a format change.
  if (!/(Z|[+-]\d\d:?\d\d)$/.test(text)) {
    throw new Error(`Met Office ${field} has no time zone: ${text}`);
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Met Office ${field} is not a time: ${text}`);
  }
  return date;
}

/** "rain", "rain and wind", "rain, wind and snow". */
function listOf(items: string[]): string {
  return items.length <= 1
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
