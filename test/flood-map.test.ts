import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  fitZoom,
  HEIGHT,
  osmTiles,
  type Outline,
  project,
  renderMap,
  rings,
  type TileSource,
  WIDTH,
} from "../src/map/render.js";

/** The real outline of the Tidal Thames at Westminster warning area. */
const WESTMINSTER = (
  JSON.parse(
    readFileSync(
      new URL(
        "./fixtures/ea-flood/flood-area-063FWT23WestminC-polygon.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { features: { geometry: Outline }[] }
).features[0]!.geometry;
const SW1A_1AA = { lat: 51.50101, lon: -0.141563 };

/** Plain grey tiles, counting requests: no network in tests. */
function greyTiles() {
  const asked: string[] = [];
  const tile = sharp({
    create: {
      width: 256,
      height: 256,
      channels: 3,
      background: { r: 200, g: 200, b: 200 },
    },
  })
    .png()
    .toBuffer();
  const source: TileSource = async (z, x, y) => {
    asked.push(`${z}/${x}/${y}`);
    return tile;
  };
  return { asked, source };
}

async function countPixels(
  png: Buffer,
  match: (r: number, g: number, b: number) => boolean,
): Promise<number> {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let n = 0;
  for (let i = 0; i < data.length; i += info.channels)
    if (match(data[i]!, data[i + 1]!, data[i + 2]!)) n++;
  return n;
}

describe("map geometry", () => {
  it("projects like Web Mercator tiles", () => {
    expect(project({ lat: 0, lon: 0 }, 0)).toEqual({ x: 128, y: 128 });
    const london = project(SW1A_1AA, 16);
    // Tile 16/32742/21794 covers Buckingham Palace (standard slippy-map formula).
    expect(Math.floor(london.x / 256)).toBe(32742);
    expect(Math.floor(london.y / 256)).toBe(21794);
  });

  it("reads Polygon and MultiPolygon outlines, and refuses others", () => {
    expect(rings(WESTMINSTER).length).toBeGreaterThan(0);
    expect(
      rings({
        type: "MultiPolygon",
        coordinates: [
          [
            [
              [0, 0],
              [1, 0],
              [0, 1],
            ],
          ],
          [
            [
              [2, 2],
              [3, 2],
              [2, 3],
            ],
          ],
        ],
      }),
    ).toHaveLength(2);
    expect(() =>
      rings({ type: "Polygon", coordinates: [[["a", "b"]]] }),
    ).toThrow(/lon, lat/);
  });

  it("zooms in as far as the area and pin allow", () => {
    expect(fitZoom([SW1A_1AA])).toBe(16);
    expect(fitZoom([...rings(WESTMINSTER).flat(), SW1A_1AA])).toBe(14);
    // Most of England: far out.
    expect(
      fitZoom([
        { lat: 50, lon: -5 },
        { lat: 55, lon: 1 },
      ]),
    ).toBeLessThanOrEqual(7);
  });
});

describe("renderMap", () => {
  it("draws the area and the pin on the tiles it needs, at 800×600", async () => {
    const tiles = greyTiles();
    const png = await renderMap(WESTMINSTER, SW1A_1AA, tiles.source);

    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([
      WIDTH,
      HEIGHT,
      "png",
    ]);
    // An 800×600 window covers at most 4×3 whole tiles, plus one row and column cut.
    expect(tiles.asked.length).toBeLessThanOrEqual(20);
    expect(new Set(tiles.asked).size).toBe(tiles.asked.length);
    // The pin is red, the area tinted blue.
    expect(
      await countPixels(png, (r, g, b) => r > 190 && g < 70 && b < 70),
    ).toBeGreaterThan(100);
    expect(
      await countPixels(png, (r, g, b) => b > r + 20 && b > g + 5),
    ).toBeGreaterThan(5_000);
  });

  it("fails if a tile cannot be had, so the caller can skip the map", async () => {
    await expect(
      renderMap(WESTMINSTER, SW1A_1AA, async () => {
        throw new Error("tile server down");
      }),
    ).rejects.toThrow("tile server down");
  });
});

describe("osmTiles", () => {
  it("names us in the User-Agent, caches tiles and stops on an HTTP error", async () => {
    const fetchFn = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        expect(new Headers(init?.headers).get("user-agent")).toMatch(
          /^PostcodeAlert\//,
        );
        return String(url).endsWith("/1/0/0.png")
          ? new Response(new Uint8Array([1, 2, 3]))
          : new Response("", { status: 429 });
      },
    );
    const tiles = osmTiles(fetchFn as typeof fetch);

    expect([...(await tiles(1, 0, 0))]).toEqual([1, 2, 3]);
    await tiles(1, 0, 0);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]![0]).toBe(
      "https://tile.openstreetmap.org/1/0/0.png",
    );
    await expect(tiles(1, 1, 0)).rejects.toThrow("HTTP 429");
  });
});
