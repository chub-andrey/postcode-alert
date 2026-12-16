import { parseCsv } from "../csv.js";
import type { NormalisedEvent } from "../events.js";
import { normalisePostcode } from "../postcode.js";
import { parseUkLocalTime } from "../time.js";

// National Grid Electricity Distribution (NGED): live power cuts and planned work in the
// Midlands, South West and South Wales. Open CSV on connecteddata.nationalgrid.co.uk, no key.
// Only cuts in progress are listed; restored cuts drop out (there is no "restored" row).
// Fixtures with real responses are in test/fixtures/power-cuts.

const DETAILED_CSV_URL =
  "https://connecteddata.nationalgrid.co.uk/dataset/d6672e1e-c684-4cea-bb78-c7e5248b62a2/resource/a1365982-4e05-463c-8304-8323a2ba0ccd/download/live_detailed_power_cuts.csv";
const DEFAULT_TIMEOUT_MS = 30_000;

export const SOURCE = "nged";

/** Columns we rely on; if any is missing the format changed and we stop. */
const REQUIRED = [
  "fault_id",
  "licence_area",
  "planned",
  "status",
  "category",
  "confirmed_off",
  "planned_outage_start_date",
  "planned_outage_end_date",
  "date_of_reported_fault",
  "etr",
  "postcode",
] as const;

export type NgedRow = Record<(typeof REQUIRED)[number], string> &
  Record<string, string>;

export type PowerCutSeverity = "fault" | "planned";

type Fetch = typeof fetch;

/**
 * Fetches all current NGED power cuts. Throws on any failure or format change, so the
 * caller can tell "the feed is down" apart from "no power cuts".
 */
export async function fetchNgedPowerCuts(
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<NgedRow[]> {
  let response: Response;
  try {
    response = await fetchFn(DETAILED_CSV_URL, {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(`NGED power cuts timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    }
    throw err;
  }
  if (!response.ok)
    throw new Error(`NGED power cuts failed with HTTP ${response.status}`);
  return parseNgedCsv(await response.text());
}

export function parseNgedCsv(text: string): NgedRow[] {
  const header = text.replace(/^\u{FEFF}/u, "").split(/\r?\n/, 1)[0] ?? "";
  const columns = header.split(",").map((c) => c.replace(/^"|"$/g, ""));
  const missing = REQUIRED.filter((c) => !columns.includes(c));
  if (missing.length > 0) {
    throw new Error(
      `NGED power cuts CSV is missing columns: ${missing.join(", ")}`,
    );
  }
  return parseCsv(text) as NgedRow[];
}

/** Turns one NGED row into our event shape. Throws on values we do not understand. */
export function normalisePowerCut(row: NgedRow): NormalisedEvent {
  if (!row.fault_id) throw new Error("NGED row without fault_id");
  if (row.planned !== "true" && row.planned !== "false") {
    throw new Error(
      `NGED ${row.fault_id}: unexpected planned value "${row.planned}"`,
    );
  }
  const severity: PowerCutSeverity =
    row.planned === "true" ? "planned" : "fault";
  const postcodes = [
    ...new Set(
      row.postcode
        .split(",")
        .map((p) => normalisePostcode(p))
        .filter((p): p is string => p !== null),
    ),
  ];
  // NGED times have no offset; they are UK local time.
  const started =
    severity === "planned"
      ? row.planned_outage_start_date
      : row.date_of_reported_fault;
  return {
    source: SOURCE,
    sourceId: row.fault_id,
    type: "power_cut",
    severity,
    status: "active",
    title: severity === "planned" ? "Planned power cut" : "Power cut",
    details: null,
    validFrom: started ? parseUkLocalTime(started) : null,
    postcodes,
    etr: row.etr ? parseUkLocalTime(row.etr) : null,
    cause: row.category || null,
    homesOff: Number(row.confirmed_off) > 0 ? Number(row.confirmed_off) : null,
    validTo: row.planned_outage_end_date
      ? parseUkLocalTime(row.planned_outage_end_date)
      : null,
    raw: row,
  };
}
