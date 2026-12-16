import type { NormalisedEvent } from "../events.js";
import { normalisePostcode } from "../postcode.js";
import { parseUkLocalTime } from "../time.js";
import type { PowerCutSeverity } from "./nged-power-cuts.js";

// UK Power Networks (UKPN): live power cuts and planned work in London, the South East and
// the East of England. Open data (CC BY 4.0) on ukpowernetworks.opendatasoft.com, no key.
// Unlike NGED, restored cuts stay listed for a while with a restoration time, and planned
// work can appear before it starts. Cuts affecting five homes or fewer are left out by UKPN.
// Fixtures with real responses are in test/fixtures/power-cuts.

const EXPORT_URL =
  "https://ukpowernetworks.opendatasoft.com/api/explore/v2.1/catalog/datasets/ukpn-live-faults/exports/json";
const DEFAULT_TIMEOUT_MS = 30_000;

export const SOURCE = "ukpn";

/** Fields we rely on; if any is missing from a record the format changed and we stop. */
const REQUIRED = [
  "incidentreference",
  "powercuttype",
  "statusid",
  "receiveddate",
  "planneddate",
  "estimatedrestorationdate",
  "restoreddatetime",
  "nocustomeraffected",
  "noplannedcustomers",
  "fullpostcodedata",
  "incidentcategorycustomerfriendlydescription",
] as const;

type Text = string | null;
export interface UkpnRecord extends Record<string, unknown> {
  incidentreference: string;
  powercuttype: string;
  statusid: number;
  receiveddate: Text;
  planneddate: Text;
  estimatedrestorationdate: Text;
  restoreddatetime: Text;
  nocustomeraffected: number | null;
  noplannedcustomers: number | null;
  fullpostcodedata: Text;
  incidentcategorycustomerfriendlydescription: Text;
}

/** UKPN's own types. "Multiple" groups incidents that are also listed one by one. */
const TYPES: Record<string, PowerCutSeverity | "restored" | "group"> = {
  Unplanned: "fault",
  Planned: "planned",
  Restored: "restored",
  Multiple: "group",
};

type Fetch = typeof fetch;

/**
 * Fetches all current UKPN incidents. Throws on any failure or format change, so the
 * caller can tell "the feed is down" apart from "no power cuts".
 */
export async function fetchUkpnPowerCuts(
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<UkpnRecord[]> {
  let response: Response;
  try {
    response = await fetchFn(EXPORT_URL, {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(`UKPN power cuts timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    }
    throw err;
  }
  if (!response.ok)
    throw new Error(`UKPN power cuts failed with HTTP ${response.status}`);
  return parseUkpnRecords(await response.json());
}

export function parseUkpnRecords(body: unknown): UkpnRecord[] {
  if (!Array.isArray(body))
    throw new Error("UKPN power cuts: expected a JSON array");
  for (const record of body) {
    const missing = REQUIRED.filter(
      (f) => typeof record !== "object" || record === null || !(f in record),
    );
    if (missing.length > 0) {
      throw new Error(
        `UKPN power cuts record is missing fields: ${missing.join(", ")}`,
      );
    }
  }
  return body as UkpnRecord[];
}

/**
 * Turns one UKPN record into our event shape, or null for a group record (its incidents
 * are listed on their own). Throws on values we do not understand.
 */
export function normaliseUkpnPowerCut(
  record: UkpnRecord,
): NormalisedEvent | null {
  const type = TYPES[record.powercuttype];
  if (!type) {
    throw new Error(
      `UKPN ${record.incidentreference}: unknown power cut type "${record.powercuttype}"`,
    );
  }
  if (type === "group") return null;
  if (!record.incidentreference)
    throw new Error("UKPN record without reference");

  // A restoration time means it is over, whatever the type says (planned work that has
  // finished keeps the type "Planned").
  const ended = type === "restored" || record.restoreddatetime !== null;
  const severity: PowerCutSeverity =
    type === "planned" || (type === "restored" && record.planneddate)
      ? "planned"
      : "fault";
  const postcodes = [
    ...new Set(
      (record.fullpostcodedata ?? "")
        .split(";")
        .map((p) => normalisePostcode(p))
        .filter((p): p is string => p !== null),
    ),
  ];
  const homes =
    severity === "planned"
      ? record.noplannedcustomers
      : record.nocustomeraffected;
  // UKPN times have no offset; they are UK local time, like other PowerOn feeds.
  const started =
    severity === "planned" ? record.planneddate : record.receiveddate;
  const etr = local(record.estimatedrestorationdate);
  return {
    source: SOURCE,
    sourceId: record.incidentreference,
    type: "power_cut",
    severity,
    status: ended ? "ended" : "active",
    title: severity === "planned" ? "Planned power cut" : "Power cut",
    details: null,
    validFrom: local(started),
    postcodes,
    etr,
    cause: record.incidentcategorycustomerfriendlydescription,
    homesOff: homes && homes > 0 ? homes : null,
    // For planned work UKPN's restoration estimate is the planned end.
    validTo: severity === "planned" ? etr : null,
    raw: record,
  };
}

function local(text: Text): Date | null {
  return text ? parseUkLocalTime(text) : null;
}
