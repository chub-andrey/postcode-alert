import { normalisePostcode } from "./postcode.js";

// Client for https://postcodes.io (open, no API key).
// Fixtures with real responses are in test/fixtures/postcodes-io.

const BASE_URL = "https://api.postcodes.io";

/** Feed health name for postcodes.io (see src/feeds.ts). */
export const SOURCE = "postcodes_io";

// Give up on postcodes.io after this long, so a stalled request cannot hang a reply.
const DEFAULT_TIMEOUT_MS = 5000;

export type PostcodeLookup =
  | {
      status: "found";
      postcode: string;
      outcode: string;
      latitude: number;
      longitude: number;
      country: string;
      region: string | null;
      adminCounty: string | null;
      adminDistrict: string | null;
    }
  | {
      status: "terminated";
      postcode: string;
      terminatedYear: number;
      terminatedMonth: number;
    }
  | { status: "not_found"; postcode: string }
  // Exists, but postcodes.io has no coordinates for it (e.g. some PO box postcodes).
  | { status: "no_location"; postcode: string }
  | { status: "invalid"; input: string };

type Fetch = typeof fetch;

interface LookupResult {
  postcode: string;
  outcode: string;
  latitude: number | null;
  longitude: number | null;
  country: string;
  region: string | null;
  admin_county: string | null;
  admin_district: string | null;
}

interface TerminatedResult {
  postcode: string;
  year_terminated: number;
  month_terminated: number;
}

export async function lookupPostcode(
  input: string,
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<PostcodeLookup> {
  const postcode = normalisePostcode(input);
  if (!postcode) return { status: "invalid", input };

  const path = encodeURIComponent(postcode.replace(" ", ""));

  const found = await getJson<LookupResult>(
    fetchFn,
    `/postcodes/${path}`,
    timeoutMs,
  );
  if (found) {
    // A handful of postcodes have no coordinates; we cannot place them on a map.
    if (found.latitude === null || found.longitude === null) {
      return { status: "no_location", postcode: found.postcode };
    }
    return {
      status: "found",
      postcode: found.postcode,
      outcode: found.outcode,
      latitude: found.latitude,
      longitude: found.longitude,
      country: found.country,
      region: found.region,
      adminCounty: found.admin_county,
      adminDistrict: found.admin_district,
    };
  }

  const terminated = await getJson<TerminatedResult>(
    fetchFn,
    `/terminated_postcodes/${path}`,
    timeoutMs,
  );
  if (terminated) {
    return {
      status: "terminated",
      postcode: terminated.postcode,
      terminatedYear: terminated.year_terminated,
      terminatedMonth: terminated.month_terminated,
    };
  }

  return { status: "not_found", postcode };
}

// Returns the `result` field, null on 404, and throws on any other failure or timeout.
async function getJson<T>(
  fetchFn: Fetch,
  path: string,
  timeoutMs: number,
): Promise<T | null> {
  let response: Response;
  try {
    response = await fetchFn(`${BASE_URL}${path}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(`postcodes.io ${path} timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    }
    throw err;
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`postcodes.io ${path} failed with HTTP ${response.status}`);
  }
  const body = (await response.json()) as { result: T };
  return body.result;
}
