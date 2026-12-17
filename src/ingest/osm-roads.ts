// Named roads near a point, from OpenStreetMap through the Overpass API (open, no key).
// Asked once per person and new flood alert (and kept a day), never in bulk.
// Data © OpenStreetMap contributors, ODbL. Fixtures: test/fixtures/osm-roads.

const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const USER_AGENT =
  "PostcodeAlert/0.1 (+https://github.com/chub-andrey/postcode-alert)";
const DEFAULT_TIMEOUT_MS = 20_000;
const DAY_MS = 86_400_000;

/** Roads people drive to and from home on; paths, tracks and private ways left out. */
export const ROAD_KINDS = [
  "motorway",
  "trunk",
  "primary",
  "secondary",
  "tertiary",
  "unclassified",
  "residential",
] as const;
export type RoadKind = (typeof ROAD_KINDS)[number];

export interface Road {
  name: string;
  /** e.g. "A5183" */
  ref: string | null;
  kind: RoadKind;
  /** [longitude, latitude] points. */
  line: [number, number][];
}

type Fetch = typeof fetch;

/** Finds named roads within `metres` of a point. */
export type RoadSource = (
  latitude: number,
  longitude: number,
  metres: number,
) => Promise<Road[]>;

/** Fetches roads near a point. Throws on failure or an answer it cannot read. */
export async function fetchRoadsNear(
  latitude: number,
  longitude: number,
  metres: number,
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<Road[]> {
  const query =
    `[out:json][timeout:25];way(around:${Math.round(metres)},${latitude.toFixed(6)},${longitude.toFixed(6)})` +
    `[highway~"^(${ROAD_KINDS.join("|")})$"][name];out tags geom;`;
  let response: Response;
  try {
    response = await fetchFn(OVERPASS_URL, {
      method: "POST",
      headers: {
        "user-agent": USER_AGENT,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ data: query }).toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError")
      throw new Error(`OSM roads timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    throw err;
  }
  if (!response.ok)
    throw new Error(`OSM roads failed with HTTP ${response.status}`);
  let body: { elements?: unknown; remark?: string };
  try {
    body = (await response.json()) as typeof body;
  } catch {
    throw new Error("OSM roads did not answer in JSON");
  }
  // Overpass reports a query that ran out of time or memory in "remark", with what it had.
  if (body.remark) throw new Error(`OSM roads: ${body.remark}`);
  if (!Array.isArray(body.elements))
    throw new Error("OSM roads answer has no elements list");
  return (
    body.elements as {
      tags?: Record<string, string>;
      geometry?: { lat: number; lon: number }[];
    }[]
  ).map((e) => {
    const kind = e.tags?.highway;
    if (!e.tags?.name || !ROAD_KINDS.includes(kind as RoadKind))
      throw new Error(`OSM roads: unexpected way ${JSON.stringify(e.tags)}`);
    if (!Array.isArray(e.geometry) || e.geometry.length < 2)
      throw new Error(`OSM roads: way ${e.tags.name} has no line`);
    return {
      name: e.tags.name,
      ref: e.tags.ref ?? null,
      kind: kind as RoadKind,
      line: e.geometry.map((p) => [p.lon, p.lat] as [number, number]),
    };
  });
}

/** fetchRoadsNear, keeping each answer a day (a flood alert is often raised again). */
export function osmRoads(fetchFn: Fetch = fetch): RoadSource {
  const cache = new Map<string, { roads: Road[]; at: number }>();
  return async (latitude, longitude, metres) => {
    const key = `${latitude.toFixed(4)},${longitude.toFixed(4)},${metres}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < DAY_MS) return hit.roads;
    const roads = await fetchRoadsNear(latitude, longitude, metres, fetchFn);
    cache.set(key, { roads, at: Date.now() });
    return roads;
  };
}
