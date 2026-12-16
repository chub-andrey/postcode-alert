import type { NormalisedEvent } from "../events.js";
import { normalisePostcode } from "../postcode.js";
import type { PowerCutSeverity } from "./nged-power-cuts.js";

// Scottish and Southern Electricity Networks (SSEN): live power cuts and planned work in the
// North of Scotland and central Southern England. The open JSON behind SSEN's Power Track
// map, no key. Times are UTC. Like NGED, cuts drop out of the list when restored.
// The job status codes (I, P, FI, OR, IN...) are not documented, so we do not use them.
// Fixtures with real responses are in test/fixtures/power-cuts.

const URL =
  "https://external.distribution.prd.ssen.co.uk/opendataportal-prd/v4/api/getallfaults";
const DEFAULT_TIMEOUT_MS = 30_000;

export const SOURCE = "ssen";

/** Fields we rely on; if any is missing from a fault the format changed and we stop. */
const REQUIRED = [
  "reference",
  "type",
  "loggedAtUtc",
  "estimatedRestorationTimeUtc",
  "affectedAreas",
  "customerCount",
  "mergedTo",
] as const;

export interface SsenFault extends Record<string, unknown> {
  reference: string;
  type: string;
  loggedAtUtc: string | null;
  estimatedRestorationTimeUtc: string | null;
  affectedAreas: string[];
  customerCount: number | null;
  mergedTo: string | null;
}

/** SSEN's fault types: low and high voltage faults, and planned supply interruptions. */
const TYPES: Record<string, PowerCutSeverity> = {
  LV: "fault",
  HV: "fault",
  PSI: "planned",
};

type Fetch = typeof fetch;

/**
 * Fetches all current SSEN power cuts. Throws on any failure or format change, so the
 * caller can tell "the feed is down" apart from "no power cuts".
 */
export async function fetchSsenPowerCuts(
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<SsenFault[]> {
  let response: Response;
  try {
    response = await fetchFn(URL, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(`SSEN power cuts timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    }
    throw err;
  }
  if (!response.ok)
    throw new Error(`SSEN power cuts failed with HTTP ${response.status}`);
  return parseSsenFaults(await response.json());
}

export function parseSsenFaults(body: unknown): SsenFault[] {
  const b = body as { faults?: unknown; errorMessage?: unknown } | null;
  if (b?.errorMessage) {
    throw new Error(`SSEN power cuts error: ${String(b.errorMessage)}`);
  }
  if (!b || !Array.isArray(b.faults)) {
    throw new Error("SSEN power cuts: expected an object with a faults list");
  }
  for (const fault of b.faults) {
    const missing = REQUIRED.filter(
      (f) => typeof fault !== "object" || fault === null || !(f in fault),
    );
    if (missing.length > 0) {
      throw new Error(
        `SSEN power cuts fault is missing fields: ${missing.join(", ")}`,
      );
    }
    if (!Array.isArray((fault as SsenFault).affectedAreas)) {
      throw new Error("SSEN power cuts: affectedAreas is not a list");
    }
  }
  return b.faults as SsenFault[];
}

/**
 * Turns one SSEN fault into our event shape, or null for a job merged into another (its
 * postcodes are on that one). Throws on values we do not understand.
 */
export function normaliseSsenPowerCut(
  fault: SsenFault,
): NormalisedEvent | null {
  if (!fault.reference) throw new Error("SSEN fault without reference");
  const severity = TYPES[fault.type];
  if (!severity) {
    throw new Error(
      `SSEN ${fault.reference}: unknown fault type "${fault.type}"`,
    );
  }
  if (fault.mergedTo) return null;
  const postcodes = [
    ...new Set(
      fault.affectedAreas
        .map((p) => normalisePostcode(p))
        .filter((p): p is string => p !== null),
    ),
  ];
  const etr = utc(fault.estimatedRestorationTimeUtc);
  return {
    source: SOURCE,
    sourceId: fault.reference,
    type: "power_cut",
    severity,
    status: "active",
    title: severity === "planned" ? "Planned power cut" : "Power cut",
    details: null,
    // For planned work this is the planned start.
    validFrom: utc(fault.loggedAtUtc),
    postcodes,
    etr,
    cause: null,
    homesOff:
      fault.customerCount && fault.customerCount > 0
        ? fault.customerCount
        : null,
    // For planned work SSEN's restoration estimate is the planned end.
    validTo: severity === "planned" ? etr : null,
    raw: fault,
  };
}

function utc(text: string | null): Date | null {
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(text)) {
    throw new Error(`SSEN time is not UTC: ${text}`);
  }
  return new Date(text);
}
