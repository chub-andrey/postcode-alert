import { getJson } from "../http.js";

// EA flood areas: the places that can receive flood warnings, with their outlines.
// Fixtures with real responses are in test/fixtures/ea-flood.

const BASE_URL =
  "https://environment.data.gov.uk/flood-monitoring/id/floodAreas";
const DEFAULT_TIMEOUT_MS = 15_000;

type Fetch = typeof fetch;

/**
 * alert: Flood Alert Area, wide; flooding of land and roads is possible.
 * warning: Flood Warning Area, narrow; homes and businesses are expected to flood.
 */
export type FloodAreaKind = "alert" | "warning";

export interface FloodArea {
  id: string;
  kind: FloodAreaKind;
  label: string;
  description: string | null;
  county: string | null;
}

/** A GeoJSON Polygon or MultiPolygon, passed to PostGIS as-is. */
export interface AreaGeometry {
  type: "Polygon" | "MultiPolygon";
  coordinates: unknown;
}

interface AreaItem {
  notation: string;
  label: string;
  description?: string;
  county?: string;
  floodWatchArea?: string;
}

/**
 * Warning areas name their parent alert area in `floodWatchArea`, and their codes
 * have "FW" after the three-digit prefix (063FWT23WestminC); alert areas have neither.
 */
export function floodAreaKind(item: {
  notation: string;
  floodWatchArea?: string;
}): FloodAreaKind {
  return item.floodWatchArea || /^\d{3}FW/.test(item.notation)
    ? "warning"
    : "alert";
}

/**
 * Flood areas whose extent is within `distKm` of a point. EA matches on extent,
 * so this can include areas whose outline is further away; check the outline after.
 */
export async function fetchFloodAreasNear(
  latitude: number,
  longitude: number,
  distKm: number,
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<FloodArea[]> {
  const url = `${BASE_URL}?lat=${latitude}&long=${longitude}&dist=${distKm}`;
  const body = await getJson<{ items?: unknown }>(
    url,
    fetchFn,
    timeoutMs,
    "EA flood areas",
  );
  if (!body || !Array.isArray(body.items)) {
    throw new Error("EA flood areas response has no items array");
  }
  return (body.items as AreaItem[]).map((item) => ({
    id: item.notation,
    kind: floodAreaKind(item),
    label: item.label,
    description: item.description ?? null,
    county: item.county ?? null,
  }));
}

/** The outline of one flood area. Throws if EA does not return a polygon. */
export async function fetchFloodAreaPolygon(
  id: string,
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<AreaGeometry> {
  const url = `${BASE_URL}/${encodeURIComponent(id)}/polygon`;
  const body = await getJson<{ features?: { geometry?: AreaGeometry }[] }>(
    url,
    fetchFn,
    timeoutMs,
    `EA flood area ${id} polygon`,
  );
  const geometry = body?.features?.[0]?.geometry;
  if (
    !geometry ||
    (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")
  ) {
    throw new Error(`EA flood area ${id} has no polygon`);
  }
  return geometry;
}

/** One flood area's details by code, or null if EA does not know it. */
export async function fetchFloodArea(
  id: string,
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<FloodArea | null> {
  const body = await getJson<{ items?: AreaItem }>(
    `${BASE_URL}/${encodeURIComponent(id)}`,
    fetchFn,
    timeoutMs,
    `EA flood area ${id}`,
  );
  const item = body?.items;
  if (!item) return null;
  return {
    id: item.notation,
    kind: floodAreaKind(item),
    label: item.label,
    description: item.description ?? null,
    county: item.county ?? null,
  };
}
