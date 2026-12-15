import type { NormalisedEvent } from "../events.js";
import { parseUkLocalTime } from "../time.js";

// Environment Agency Real Time Flood Monitoring API: current flood warnings (England only).
// https://environment.data.gov.uk/flood-monitoring/doc/reference
// Fixtures with real responses are in test/fixtures/ea-flood.

const FLOODS_URL = "https://environment.data.gov.uk/flood-monitoring/id/floods";
const DEFAULT_TIMEOUT_MS = 15_000;

export const SOURCE = "ea_flood";

/** EA severityLevel → our severity, most serious first. */
const SEVERITIES = {
  1: "severe_flood_warning",
  2: "flood_warning",
  3: "flood_alert",
  4: "no_longer_in_force",
} as const;

export type FloodSeverity = (typeof SEVERITIES)[keyof typeof SEVERITIES];

export interface EaFloodItem {
  floodAreaID: string;
  description: string;
  severity: string;
  severityLevel: number;
  message: string;
  timeRaised: string;
  timeSeverityChanged?: string;
  timeMessageChanged?: string;
  isTidal?: boolean;
}

type Fetch = typeof fetch;

/**
 * Fetches all current EA flood warnings. Throws on any failure, so the caller can tell
 * "the feed is down" apart from "there are no warnings" and never ends warnings by mistake.
 */
export async function fetchFloodWarnings(
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<EaFloodItem[]> {
  let response: Response;
  try {
    response = await fetchFn(FLOODS_URL, {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(`EA floods timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    }
    throw err;
  }
  if (!response.ok)
    throw new Error(`EA floods failed with HTTP ${response.status}`);

  const body = (await response.json()) as { items?: unknown };
  if (!Array.isArray(body.items))
    throw new Error("EA floods response has no items array");
  return body.items as EaFloodItem[];
}

/** Turns one EA warning into our event shape. Throws on an unknown severity level. */
export function normaliseFloodWarning(item: EaFloodItem): NormalisedEvent {
  const severity = SEVERITIES[item.severityLevel as keyof typeof SEVERITIES];
  if (!severity) {
    throw new Error(
      `Unknown EA severityLevel ${item.severityLevel} for ${item.floodAreaID}`,
    );
  }
  return {
    source: SOURCE,
    sourceId: item.floodAreaID,
    type: "flood",
    severity,
    status: severity === "no_longer_in_force" ? "ended" : "active",
    title: `${item.severity}: ${item.description}`,
    details: item.message.trim() || null,
    // EA times have no offset; we read them as UK local time.
    validFrom: parseUkLocalTime(item.timeRaised),
    raw: item,
  };
}
