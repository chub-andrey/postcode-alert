import type { NormalisedEvent } from "../events.js";
import { normalisePostcode } from "../postcode.js";
import type { PowerCutSeverity } from "./nged-power-cuts.js";

// Northern Powergrid (NPG): live power cuts and planned work in the North East and
// Yorkshire. Open data on northernpowergrid.opendatasoft.com, no key.
// One row per incident and postcode; `isaffected` says whether that postcode is still off,
// so restoration in stages shows up postcode by postcode. Finished incidents stay listed
// for a while with status 6; planned work not started yet has status 4. Times carry an offset.
// Fixtures with real responses are in test/fixtures/power-cuts.

const EXPORT_URL =
  "https://northernpowergrid.opendatasoft.com/api/explore/v2.1/catalog/datasets/live-power-cuts-data/exports/json";
const DEFAULT_TIMEOUT_MS = 30_000;

export const SOURCE = "npg";

/** Fields we rely on; if any is missing from a row the format changed and we stop. */
const REQUIRED = [
  "reference",
  "natureofoutage",
  "incidentstatus",
  "isaffected",
  "loggedtime",
  "estimatedtimetillresolution",
  "totalconfirmedpowercut",
  "postcode",
] as const;

export interface NpgRow extends Record<string, unknown> {
  reference: string;
  natureofoutage: string;
  incidentstatus: number;
  isaffected: number;
  loggedtime: string | null;
  estimatedtimetillresolution: string | null;
  totalconfirmedpowercut: number | null;
  postcode: string[];
}

const NATURES: Record<string, PowerCutSeverity> = {
  "Localised Fault": "fault",
  "Large Area Fault": "fault",
  "Planned Work on System": "planned",
};

/** 5: in progress; 6: finished ("The scheduled work has now been completed", power restored). */
const STATUSES: Record<number, "active" | "ended"> = {
  // Planned work not started yet ("Work is scheduled to start"): listed ahead, like NGED's.
  4: "active",
  5: "active",
  6: "ended",
};

type Fetch = typeof fetch;

/**
 * Fetches all current Northern Powergrid rows. Throws on any failure or format change, so
 * the caller can tell "the feed is down" apart from "no power cuts".
 */
export async function fetchNpgPowerCuts(
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<NpgRow[]> {
  let response: Response;
  try {
    response = await fetchFn(EXPORT_URL, {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(
        `Northern Powergrid power cuts timed out after ${timeoutMs} ms`,
        { cause: err },
      );
    }
    throw err;
  }
  if (!response.ok) {
    throw new Error(
      `Northern Powergrid power cuts failed with HTTP ${response.status}`,
    );
  }
  return parseNpgRows(await response.json());
}

export function parseNpgRows(body: unknown): NpgRow[] {
  if (!Array.isArray(body))
    throw new Error("Northern Powergrid power cuts: expected a JSON array");
  for (const row of body) {
    const missing = REQUIRED.filter(
      (f) => typeof row !== "object" || row === null || !(f in row),
    );
    if (missing.length > 0) {
      throw new Error(
        `Northern Powergrid power cuts row is missing fields: ${missing.join(", ")}`,
      );
    }
  }
  return body as NpgRow[];
}

/**
 * Turns the rows into one event per incident, listing only the postcodes still off.
 * Throws on values we do not understand.
 */
export function normaliseNpgPowerCuts(rows: NpgRow[]): NormalisedEvent[] {
  const byIncident = new Map<string, NpgRow[]>();
  for (const row of rows) {
    if (!row.reference)
      throw new Error("Northern Powergrid row without reference");
    const list = byIncident.get(row.reference) ?? [];
    list.push(row);
    byIncident.set(row.reference, list);
  }
  return [...byIncident.values()].map(normaliseIncident);
}

function normaliseIncident(rows: NpgRow[]): NormalisedEvent {
  const first = rows[0]!;
  const ref = first.reference;
  const severity = NATURES[first.natureofoutage];
  if (!severity) {
    throw new Error(
      `Northern Powergrid ${ref}: unknown kind of outage "${first.natureofoutage}"`,
    );
  }
  const status = STATUSES[first.incidentstatus];
  if (!status) {
    throw new Error(
      `Northern Powergrid ${ref}: unknown status ${first.incidentstatus}`,
    );
  }
  const postcodes = [
    ...new Set(
      rows
        .filter((r) => r.isaffected === 1)
        .flatMap((r) => r.postcode)
        .map((p) => normalisePostcode(p))
        .filter((p): p is string => p !== null),
    ),
  ];
  const etr = time(first.estimatedtimetillresolution);
  const homes = first.totalconfirmedpowercut;
  return {
    source: SOURCE,
    sourceId: ref,
    type: "power_cut",
    severity,
    status,
    title: severity === "planned" ? "Planned power cut" : "Power cut",
    details: null,
    // For planned work this is the planned start.
    validFrom: time(first.loggedtime),
    postcodes,
    etr,
    cause: first.natureofoutage,
    homesOff: homes && homes > 0 ? homes : null,
    // For planned work the restoration estimate is the planned end.
    validTo: severity === "planned" ? etr : null,
    raw: rows,
  };
}

function time(text: string | null): Date | null {
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(text)) {
    throw new Error(`Northern Powergrid time without offset: ${text}`);
  }
  return new Date(text);
}
