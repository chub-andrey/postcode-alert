import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  fetchFloodAreaPolygon,
  fetchFloodAreasNear,
  floodAreaKind,
} from "../src/ingest/ea-flood-areas.js";

function fixture(name: string): Response {
  return new Response(
    readFileSync(
      new URL(`./fixtures/ea-flood/${name}`, import.meta.url),
      "utf8",
    ),
  );
}

describe("fetchFloodAreasNear", () => {
  it("lists the flood areas from a real response", async () => {
    const fetchFn = vi.fn(async () =>
      fixture("flood-areas-near-sw1a-1aa.json"),
    );

    const areas = await fetchFloodAreasNear(51.50101, -0.141563, 1, fetchFn);

    expect(fetchFn).toHaveBeenCalledWith(
      "https://environment.data.gov.uk/flood-monitoring/id/floodAreas?lat=51.50101&long=-0.141563&dist=1",
      expect.anything(),
    );
    expect(areas).toHaveLength(8);
    expect(areas[0]).toEqual({
      id: "063FWT23WestminC",
      kind: "warning",
      label: "Tidal Thames at Westminster",
      description: expect.stringContaining("Westminster"),
      county: "Greater London, Westminster",
    });
  });

  it("throws when EA fails", async () => {
    const fetchFn = vi.fn(async () => new Response("", { status: 500 }));

    await expect(fetchFloodAreasNear(51.5, -0.14, 1, fetchFn)).rejects.toThrow(
      "HTTP 500",
    );
  });
});

describe("fetchFloodAreaPolygon", () => {
  it("returns a Polygon or MultiPolygon from real responses", async () => {
    const polygon = await fetchFloodAreaPolygon("063FWT23WestminC", async () =>
      fixture("flood-area-063FWT23WestminC-polygon.json"),
    );
    const multi = await fetchFloodAreaPolygon("064FAG99SElondon", async () =>
      fixture("flood-area-064FAG99SElondon-polygon.json"),
    );

    expect(polygon.type).toBe("Polygon");
    expect(multi.type).toBe("MultiPolygon");
  });

  it("throws when the area has no polygon", async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({ type: "FeatureCollection", features: [] }),
    );

    await expect(fetchFloodAreaPolygon("X", fetchFn)).rejects.toThrow(
      "has no polygon",
    );
  });
});

describe("floodAreaKind", () => {
  it("tells Flood Warning areas from Flood Alert areas in a real response", async () => {
    const areas = await fetchFloodAreasNear(51.50101, -0.141563, 1, async () =>
      fixture("flood-areas-near-sw1a-1aa.json"),
    );

    expect(Object.fromEntries(areas.map((a) => [a.id, a.kind]))).toEqual({
      "063FWT23WestminC": "warning",
      "063FWT23WestminB": "warning",
      "063FWT23BermH": "warning",
      "063FWT23WestminA": "warning",
      "063WAT232S": "alert",
      "063WAT232N": "alert",
      "063WAT23Central": "alert",
      "064FAG99SElondon": "alert",
    });
  });

  it("uses the code when floodWatchArea is missing", () => {
    expect(floodAreaKind({ notation: "031FWFVY50" })).toBe("warning");
    expect(floodAreaKind({ notation: "031WAF114" })).toBe("alert");
  });
});
