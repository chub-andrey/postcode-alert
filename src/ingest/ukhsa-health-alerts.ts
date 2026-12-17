import type { NormalisedEvent } from "../events.js";

// UKHSA Weather-Health Alerts: Cold-Health Alerts (core season 1 Nov – 31 Mar) and
// Heat-Health Alerts (1 Jun – 30 Sep), for the 9 regions of England, yellow, amber or red;
// green means no alert. Out-of-season alerts can be issued, so this is polled all year.
// Read from the address the UKHSA data dashboard itself uses (no key, not documented as a
// public API): any change of shape must throw, so feed health shows it.
// Open Government Licence v3.0. Fixtures: test/fixtures/ukhsa-health-alerts.

const BASE_URL = "https://ukhsa-dashboard.data.gov.uk/api/proxy/alerts/v1";
const DEFAULT_TIMEOUT_MS = 30_000;
const USER_AGENT =
  "PostcodeAlert/0.1 (+https://github.com/chub-andrey/postcode-alert)";

export type HealthAlertKind = "cold" | "heat";
export type HealthAlertLevel = "yellow" | "amber" | "red";

export const SOURCES: Record<HealthAlertKind, string> = {
  cold: "ukhsa_cold",
  heat: "ukhsa_heat",
};

/** The 9 regions, as UKHSA and postcodes.io (`region`) both name them, with page slugs. */
export const REGIONS: Record<string, { name: string; slug: string }> = {
  E12000001: { name: "North East", slug: "north-east" },
  E12000002: { name: "North West", slug: "north-west" },
  E12000003: {
    name: "Yorkshire and The Humber",
    slug: "yorkshire-and-the-humber",
  },
  E12000004: { name: "East Midlands", slug: "east-midlands" },
  E12000005: { name: "West Midlands", slug: "west-midlands" },
  E12000006: { name: "East of England", slug: "east-of-england" },
  E12000007: { name: "London", slug: "london" },
  E12000008: { name: "South East", slug: "south-east" },
  E12000009: { name: "South West", slug: "south-west" },
};

const STATUSES: Record<string, HealthAlertLevel | null> = {
  Green: null,
  Yellow: "yellow",
  Amber: "amber",
  Red: "red",
};

/** The core alerting seasons, as UK dates (MM-DD): cold 1 Nov – 31 Mar, heat 1 Jun – 30 Sep. */
export function inSeason(kind: HealthAlertKind, today: string): boolean {
  const day = today.slice(5);
  return kind === "cold"
    ? day >= "11-01" || day <= "03-31"
    : day >= "06-01" && day <= "09-30";
}

export function isHealthAlertLevel(s: string): s is HealthAlertLevel {
  return s === "yellow" || s === "amber" || s === "red";
}

/** The region's own page on the UKHSA dashboard. */
export function regionPage(kind: HealthAlertKind, regionName: string): string {
  const region = Object.values(REGIONS).find((r) => r.name === regionName);
  if (!region) throw new Error(`Unknown UKHSA region ${regionName}`);
  return `https://ukhsa-dashboard.data.gov.uk/weather-health-alerts/${kind}/${region.slug}`;
}

type Fetch = typeof fetch;

export interface HealthAlert {
  kind: HealthAlertKind;
  code: string;
  region: string;
  /** null for green: no alert. */
  level: HealthAlertLevel | null;
  /** Detail, fetched only for regions with an alert. */
  detail: {
    riskScore: number;
    /** UKHSA's text, tags removed, one paragraph or list item per line. */
    text: string;
    periodStart: Date;
    periodEnd: Date;
    raw: unknown;
  } | null;
}

async function getJson(
  url: string,
  fetchFn: Fetch,
  timeoutMs: number,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError")
      throw new Error(`UKHSA alerts timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    throw err;
  }
  if (!response.ok)
    throw new Error(`UKHSA alerts failed with HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Error("UKHSA alerts did not answer in JSON");
  }
}

function level(status: unknown): HealthAlertLevel | null {
  if (typeof status !== "string" || !(status in STATUSES))
    throw new Error(`UKHSA alerts: unknown status ${String(status)}`);
  return STATUSES[status]!;
}

function date(value: unknown, what: string): Date {
  const d = typeof value === "string" ? new Date(value) : new Date(NaN);
  if (Number.isNaN(d.getTime()))
    throw new Error(`UKHSA alerts: bad ${what} ${String(value)}`);
  return d;
}

/** UKHSA's HTML text as plain lines. */
export function plainText(html: string): string {
  return html
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<\/(p|li|h\d|div)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l !== "")
    .join("\n");
}

/**
 * Every region's alert of one kind, with detail for those not green. Throws on any failure
 * or an answer it cannot read, never returns a partial list.
 */
export async function fetchHealthAlerts(
  kind: HealthAlertKind,
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<HealthAlert[]> {
  const list = await getJson(`${BASE_URL}/${kind}`, fetchFn, timeoutMs);
  if (!Array.isArray(list))
    throw new Error("UKHSA alerts: the list is not a list");
  const codes = new Set<string>();
  const alerts: HealthAlert[] = [];
  for (const item of list as Record<string, unknown>[]) {
    const code = String(item.geography_code);
    const region = REGIONS[code];
    if (!region || region.name !== item.geography_name)
      throw new Error(
        `UKHSA alerts: unknown region ${code} ${String(item.geography_name)}`,
      );
    codes.add(code);
    const lvl = level(item.status);
    if (lvl === null) {
      alerts.push({
        kind,
        code,
        region: region.name,
        level: null,
        detail: null,
      });
      continue;
    }
    const d = (await getJson(
      `${BASE_URL}/${kind}/${code}`,
      fetchFn,
      timeoutMs,
    )) as Record<string, unknown>;
    if (d.geography_code !== code)
      throw new Error(
        `UKHSA alerts: asked for ${code}, got ${String(d.geography_code)}`,
      );
    if (typeof d.text !== "string" || typeof d.risk_score !== "number")
      throw new Error(
        `UKHSA alerts: ${code} detail without text or risk score`,
      );
    alerts.push({
      kind,
      code,
      region: region.name,
      // The detail is newer if the two differ (it was read second).
      level: level(d.status),
      detail: {
        riskScore: d.risk_score,
        text: plainText(d.text),
        periodStart: date(d.period_start, "period_start"),
        periodEnd: date(d.period_end, "period_end"),
        raw: d,
      },
    });
  }
  if (codes.size !== Object.keys(REGIONS).length)
    throw new Error(`UKHSA alerts: ${codes.size} regions instead of 9`);
  return alerts;
}

/**
 * Alerts in force become active events, one per region; green, or past its end, ends it.
 * A new level or new dates is a new version people are told about.
 */
export function normaliseHealthAlerts(
  alerts: HealthAlert[],
  now: Date,
): NormalisedEvent[] {
  return alerts.map((a) => {
    const base = {
      source: SOURCES[a.kind],
      sourceId: a.code,
      type: a.kind === "cold" ? "cold_health" : "heat_health",
      title: a.region,
    } as const;
    if (a.level === null || !a.detail || a.detail.periodEnd <= now)
      return {
        ...base,
        severity: a.level ?? "green",
        status: "ended",
        details: null,
        validFrom: null,
        raw: { region: a.code, status: a.level ?? "green" },
      };
    return {
      ...base,
      severity: a.level,
      status: "active",
      details: a.detail.text,
      validFrom: a.detail.periodStart,
      validTo: a.detail.periodEnd,
      revision: `${a.detail.periodStart.toISOString()}/${a.detail.periodEnd.toISOString()}`,
      raw: a.detail.raw,
    };
  });
}
