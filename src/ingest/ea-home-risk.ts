// Two open Environment Agency services, asked about one point at a time, when someone saves
// their home's spot (never in bulk: the risk map refuses bursts with HTTP 429).
// - Risk of Flooding from Rivers and Sea (RoFRS): the long-term chance of flooding there.
// - LIDAR Composite DTM 1 m: the height of the bare ground there, in metres above sea level.
// Fixtures with real responses are in test/fixtures/ea-home-risk.

const ROFRS_WMS =
  "https://environment.data.gov.uk/geoservices/datasets/96ab4342-82c1-4095-87f1-0082e8d84ef1/wms";
const LIDAR_WCS =
  "https://environment.data.gov.uk/spatialdata/lidar-composite-digital-terrain-model-dtm-1m/wcs";
const LIDAR_COVERAGE =
  "13787b9a-26a4-4775-8523-806d13af58fc__Lidar_Composite_Elevation_DTM_1m";
const USER_AGENT =
  "PostcodeAlert/0.1 (+https://github.com/chub-andrey/postcode-alert)";
const DEFAULT_TIMEOUT_MS = 20_000;

type Fetch = typeof fetch;

/** The EA's bands, most serious first. */
export const RISK_BANDS = ["High", "Medium", "Low", "Very low"] as const;
export type RiskBand = (typeof RISK_BANDS)[number];

async function get(
  url: string,
  what: string,
  fetchFn: Fetch,
  timeoutMs: number,
): Promise<string> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError")
      throw new Error(`${what} timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    throw err;
  }
  if (!response.ok)
    throw new Error(`${what} failed with HTTP ${response.status}`);
  return response.text();
}

/**
 * The long-term risk band at a point. Outside every mapped band the EA shows "Very low",
 * so no feature means "Very low" too. Throws on failure or an answer it cannot read.
 */
export async function fetchRiskBand(
  latitude: number,
  longitude: number,
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<RiskBand> {
  const d = 0.0001;
  const params = new URLSearchParams({
    SERVICE: "WMS",
    VERSION: "1.3.0",
    REQUEST: "GetFeatureInfo",
    LAYERS: "rofrs_4band",
    QUERY_LAYERS: "rofrs_4band",
    CRS: "EPSG:4326",
    // WMS 1.3.0 with EPSG:4326: latitude first.
    BBOX: [latitude - d, longitude - d, latitude + d, longitude + d]
      .map((v) => v.toFixed(6))
      .join(","),
    WIDTH: "3",
    HEIGHT: "3",
    I: "1",
    J: "1",
    INFO_FORMAT: "application/json",
    FEATURE_COUNT: "5",
  });
  const text = await get(
    `${ROFRS_WMS}?${params}`,
    "EA flood risk map",
    fetchFn,
    timeoutMs,
  );
  let body: { features?: { properties?: { risk_band?: unknown } }[] };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    throw new Error("EA flood risk map did not answer in JSON");
  }
  if (!Array.isArray(body.features))
    throw new Error("EA flood risk map answer has no features list");
  const bands = body.features.map((f) => {
    const band = f.properties?.risk_band;
    if (!RISK_BANDS.includes(band as RiskBand))
      throw new Error(`EA flood risk map: unknown band ${String(band)}`);
    return band as RiskBand;
  });
  return RISK_BANDS.find((b) => bands.includes(b)) ?? "Very low";
}

/**
 * The bare ground height at a point, in metres above sea level (the mean of the 1 m cells
 * within a couple of metres), or null where there is no LIDAR. Throws on failure.
 */
export async function fetchGroundHeight(
  latitude: number,
  longitude: number,
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<number | null> {
  const d = 0.00002; // about 2 m
  const params = [
    "service=WCS",
    "version=2.0.1",
    "request=GetCoverage",
    `coverageId=${LIDAR_COVERAGE}`,
    `subset=Long(${longitude - d},${longitude + d})`,
    `subset=Lat(${latitude - d},${latitude + d})`,
    "subsettingCrs=http://www.opengis.net/def/crs/EPSG/0/4326",
    "format=text/plain",
  ].join("&");
  const text = await get(
    `${LIDAR_WCS}?${params}`,
    "EA LIDAR heights",
    fetchFn,
    timeoutMs,
  );
  return groundHeightFrom(text);
}

/** Reads the cells after "Band 0:". All 0.0 is how the service says "no LIDAR here". */
export function groundHeightFrom(text: string): number | null {
  const at = text.indexOf("Band 0:");
  if (at < 0) throw new Error("EA LIDAR heights: no band in the answer");
  const values = text
    .slice(at + "Band 0:".length)
    .trim()
    .split(/\s+/)
    .filter((v) => v !== "")
    .map(Number);
  if (values.length === 0 || values.some((v) => Number.isNaN(v)))
    throw new Error("EA LIDAR heights: cells are not numbers");
  const ground = values.filter((v) => v !== 0 && v > -1000);
  if (ground.length === 0) return null;
  const mean = ground.reduce((a, b) => a + b, 0) / ground.length;
  return Math.round(mean * 10) / 10;
}
