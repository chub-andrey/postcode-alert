import sharp, { type OverlayOptions } from "sharp";

// Draws a small map: a flood area outline over OpenStreetMap tiles, with a pin for the
// postcode (or the home's spot). OSM tiles are free to use with attribution, an identifying
// User-Agent and caching; heavy use needs the OSM Foundation's OK
// (https://operations.osmfoundation.org/policies/tiles/), so tiles are cached here and a
// launch at scale should move to a tile provider or our own tiles.

export const WIDTH = 800;
export const HEIGHT = 600;
const TILE = 256;
const PADDING = 60;
const MAX_ZOOM = 16;
const TILE_URL = "https://tile.openstreetmap.org";
const USER_AGENT =
  "PostcodeAlert/0.1 (+https://github.com/chub-andrey/postcode-alert)";
const TILE_TIMEOUT_MS = 10_000;
/** The tile policy asks for at least 7 days of caching. */
const TILE_TTL_MS = 7 * 86_400_000;
const MAX_CACHED_TILES = 2_000;
export const ATTRIBUTION = "© OpenStreetMap contributors";

type Fetch = typeof fetch;

export interface Point {
  lat: number;
  lon: number;
}

/** A GeoJSON Polygon or MultiPolygon, as EA gives area outlines. */
export interface Outline {
  type: "Polygon" | "MultiPolygon";
  coordinates: unknown;
}

/** Web Mercator: a point's position in pixels on the whole world map at this zoom. */
export function project(p: Point, zoom: number): { x: number; y: number } {
  const size = TILE * 2 ** zoom;
  const lat = Math.max(-85.0511, Math.min(85.0511, p.lat)) * (Math.PI / 180);
  return {
    x: ((p.lon + 180) / 360) * size,
    y: ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * size,
  };
}

/** The outline's rings as lists of points. Throws on a shape it does not know. */
export function rings(outline: Outline): Point[][] {
  const toRing = (ring: unknown): Point[] => {
    if (!Array.isArray(ring)) throw new Error("Outline ring is not a list");
    return ring.map((c: unknown) => {
      if (
        !Array.isArray(c) ||
        typeof c[0] !== "number" ||
        typeof c[1] !== "number"
      )
        throw new Error("Outline point is not [lon, lat]");
      return { lon: c[0], lat: c[1] };
    });
  };
  const polygons =
    outline.type === "Polygon"
      ? [outline.coordinates]
      : (outline.coordinates as unknown[]);
  if (!Array.isArray(polygons)) throw new Error("Outline has no polygons");
  return polygons.flatMap((polygon) => {
    if (!Array.isArray(polygon))
      throw new Error("Outline polygon is not a list");
    return polygon.map(toRing);
  });
}

/** The highest zoom at which every point fits inside the image, with some margin. */
export function fitZoom(points: Point[]): number {
  for (let zoom = MAX_ZOOM; zoom > 0; zoom--) {
    const xy = points.map((p) => project(p, zoom));
    const w = Math.max(...xy.map((q) => q.x)) - Math.min(...xy.map((q) => q.x));
    const h = Math.max(...xy.map((q) => q.y)) - Math.min(...xy.map((q) => q.y));
    if (w <= WIDTH - 2 * PADDING && h <= HEIGHT - 2 * PADDING) return zoom;
  }
  return 1;
}

export type TileSource = (z: number, x: number, y: number) => Promise<Buffer>;

/** OSM tiles, fetched with our own User-Agent and kept in memory for 7 days. */
export function osmTiles(fetchFn: Fetch = fetch): TileSource {
  const cache = new Map<string, { png: Buffer; at: number }>();
  return async (z, x, y) => {
    const key = `${z}/${x}/${y}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TILE_TTL_MS) return hit.png;
    const response = await fetchFn(`${TILE_URL}/${key}.png`, {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(TILE_TIMEOUT_MS),
    });
    if (!response.ok)
      throw new Error(`OSM tile ${key} failed with HTTP ${response.status}`);
    const png = Buffer.from(await response.arrayBuffer());
    if (cache.size >= MAX_CACHED_TILES)
      cache.delete(cache.keys().next().value!);
    cache.set(key, { png, at: Date.now() });
    return png;
  };
}

/** The corners of a square this many metres from the pin each way. */
export function boxAround(pin: Point, metres: number): Point[] {
  const dLat = metres / 111_320;
  const dLon = metres / (111_320 * Math.cos((pin.lat * Math.PI) / 180));
  return [
    { lat: pin.lat - dLat, lon: pin.lon - dLon },
    { lat: pin.lat + dLat, lon: pin.lon + dLon },
  ];
}

/**
 * A PNG map of the outline with a pin, and the OSM attribution in the corner. It shows the
 * whole outline, or with aroundMetres only the ground that far around the pin, so the edge
 * of a big area near the pin can be seen.
 */
export async function renderMap(
  outline: Outline,
  pin: Point,
  tiles: TileSource,
  aroundMetres?: number,
): Promise<Buffer> {
  const shape = rings(outline);
  const shown =
    aroundMetres === undefined
      ? [...shape.flat(), pin]
      : boxAround(pin, aroundMetres);
  const zoom = fitZoom(shown);
  const all = shown.map((p) => project(p, zoom));
  const minX = Math.min(...all.map((q) => q.x));
  const maxX = Math.max(...all.map((q) => q.x));
  const minY = Math.min(...all.map((q) => q.y));
  const maxY = Math.max(...all.map((q) => q.y));
  // The image's top-left corner on the world map, centring what we show.
  const left = Math.round((minX + maxX) / 2 - WIDTH / 2);
  const top = Math.round((minY + maxY) / 2 - HEIGHT / 2);

  const worldTiles = 2 ** zoom;
  const tx0 = Math.floor(left / TILE);
  const ty0 = Math.floor(top / TILE);
  const tx1 = Math.floor((left + WIDTH - 1) / TILE);
  const ty1 = Math.floor((top + HEIGHT - 1) / TILE);
  const gridW = (tx1 - tx0 + 1) * TILE;
  const gridH = (ty1 - ty0 + 1) * TILE;

  const layers: OverlayOptions[] = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      if (ty < 0 || ty >= worldTiles) continue;
      const wrapped = ((tx % worldTiles) + worldTiles) % worldTiles;
      layers.push({
        input: await tiles(zoom, wrapped, ty),
        left: (tx - tx0) * TILE,
        top: (ty - ty0) * TILE,
      });
    }
  }

  // Outline and pin, drawn on the tile grid's own pixels.
  const ox = tx0 * TILE;
  const oy = ty0 * TILE;
  const path = shape
    .map(
      (ring) =>
        ring
          .map((p, i) => {
            const q = project(p, zoom);
            return `${i === 0 ? "M" : "L"}${(q.x - ox).toFixed(1)} ${(q.y - oy).toFixed(1)}`;
          })
          .join(" ") + " Z",
    )
    .join(" ");
  const at = project(pin, zoom);
  const px = at.x - ox;
  const py = at.y - oy;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${gridW}" height="${gridH}">
  <path d="${path}" fill="#1d6fd8" fill-opacity="0.25" fill-rule="evenodd" stroke="#1d4fa8" stroke-width="3" stroke-linejoin="round"/>
  <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="11" fill="#d62828" stroke="#ffffff" stroke-width="4"/>
  <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3" fill="#ffffff"/>
</svg>`;
  layers.push({ input: Buffer.from(svg), left: 0, top: 0 });

  const grid = await sharp({
    create: {
      width: gridW,
      height: gridH,
      channels: 4,
      background: { r: 230, g: 230, b: 230, alpha: 1 },
    },
  })
    .composite(layers)
    .png()
    .toBuffer();

  const credit = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="230" height="24">
  <rect width="230" height="24" fill="#ffffff" fill-opacity="0.85"/>
  <text x="8" y="17" font-family="sans-serif" font-size="13" fill="#333333">${ATTRIBUTION}</text>
</svg>`,
  );
  return sharp(grid)
    .extract({ left: left - ox, top: top - oy, width: WIDTH, height: HEIGHT })
    .composite([{ input: credit, left: WIDTH - 230, top: HEIGHT - 24 }])
    .png()
    .toBuffer();
}

/** Rejects if the work takes longer than this; maps are extra and must never hold anything up. */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`timed out after ${ms} ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
