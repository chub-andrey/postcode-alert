import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseCsv } from "../src/csv.js";
import {
  fetchNgedPowerCuts,
  normalisePowerCut,
  parseNgedCsv,
} from "../src/ingest/nged-power-cuts.js";

const DETAILED = readFileSync(
  new URL(
    "./fixtures/power-cuts/nged-live-detailed-power-cuts-2026-12-16.csv",
    import.meta.url,
  ),
  "utf8",
);
const OCTOBER_SIMPLE = readFileSync(
  new URL("./fixtures/power-cuts/nged-live-power-cuts.csv", import.meta.url),
  "utf8",
);

const rows = parseNgedCsv(DETAILED);
const byId = (id: string) => rows.find((r) => r.fault_id === id)!;

describe("parseNgedCsv", () => {
  it("reads every row of the real December file", () => {
    expect(rows).toHaveLength(50);
    expect(byId("INCD-80226-p")).toMatchObject({
      licence_area: "West Midlands",
      planned: "false",
      postcode: "B37 7JL",
    });
  });

  it("stops when a column we need is missing (the October simple file lacks them)", () => {
    expect(() => parseNgedCsv(OCTOBER_SIMPLE)).toThrow(
      /missing columns: fault_id/,
    );
  });
});

describe("normalisePowerCut", () => {
  it("turns a fault into an event with its postcodes", () => {
    expect(normalisePowerCut(byId("INCD-80226-p"))).toEqual({
      source: "nged",
      sourceId: "INCD-80226-p",
      type: "power_cut",
      severity: "fault",
      status: "active",
      title: "Power cut",
      details: null,
      // 09:10 UK time in December is 09:10 UTC.
      validFrom: new Date("2026-12-15T09:10:00Z"),
      postcodes: ["B37 7JL"],
      etr: null,
      cause: "LV UNDERGROUND",
      homesOff: 1,
      validTo: null,
      raw: byId("INCD-80226-p"),
    });
  });

  it("marks planned work, starting from its planned start, with duplicates removed", () => {
    const event = normalisePowerCut(byId("INCD-366005-f"));

    expect(event).toMatchObject({
      severity: "planned",
      title: "Planned power cut",
      validFrom: new Date("2026-12-16T09:00:00Z"),
    });
    expect(event.postcodes).toContain("SY8 4EJ");
    expect(new Set(event.postcodes).size).toBe(event.postcodes!.length);
  });

  it("reads an estimated restoration time as UK local time", () => {
    // Built from a real row with only the ETR filled in; summer time is UTC+1.
    const event = normalisePowerCut({
      ...byId("INCD-80226-p"),
      etr: "2026-07-01T18:30:00",
    });
    expect(event.etr).toEqual(new Date("2026-07-01T17:30:00Z"));
  });

  it("throws on a planned value it does not know", () => {
    expect(() =>
      normalisePowerCut({ ...byId("INCD-80226-p"), planned: "maybe" }),
    ).toThrow(/unexpected planned value/);
  });

  it("normalises every real row", () => {
    const events = rows.map(normalisePowerCut);
    expect(events.filter((e) => e.severity === "planned")).toHaveLength(39);
    expect(events.every((e) => e.postcodes!.length > 0)).toBe(true);
  });
});

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, commas and newlines in fields", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi""\nthere"\r\n')).toEqual([
      { a: "x, y", b: 'say "hi"\nthere' },
    ]);
  });

  it("throws on a broken row", () => {
    expect(() => parseCsv("a,b\n1,2,3\n")).toThrow(/3 fields/);
    expect(() => parseCsv('a\n"open\n')).toThrow(/unclosed quote/);
  });
});

describe("fetchNgedPowerCuts", () => {
  it("fetches and parses the feed", async () => {
    const fetchFn = vi.fn(async () => new Response(DETAILED));
    expect(await fetchNgedPowerCuts(fetchFn)).toHaveLength(50);
  });

  it("throws on an HTTP error", async () => {
    const fetchFn = vi.fn(async () => new Response("", { status: 502 }));
    await expect(fetchNgedPowerCuts(fetchFn)).rejects.toThrow(/HTTP 502/);
  });

  it("throws on a timeout", async () => {
    const hang = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason),
          ),
        ),
    );
    await expect(fetchNgedPowerCuts(hang, 20)).rejects.toThrow(
      /timed out after 20 ms/,
    );
  });

  it("throws on a page that is not the CSV", async () => {
    const fetchFn = vi.fn(async () => new Response("<html>Maintenance</html>"));
    await expect(fetchNgedPowerCuts(fetchFn)).rejects.toThrow(
      /missing columns/,
    );
  });
});

describe("storing power cuts", () => {
  // Creates a database inside the test, which is slow while other files do the same.
  it("keeps postcodes, restoration time and cause on the event", async () => {
    const { freshTestDb } = await import("./helpers/test-db.js");
    const { syncEvents } = await import("../src/ingest/sync-events.js");
    const db = await freshTestDb("nged_store");
    try {
      const event = normalisePowerCut({
        ...byId("INCD-80226-p"),
        etr: "2026-12-16T18:00:00",
      });
      await syncEvents(db, "nged", [event]);

      const stored = await db.query(
        "SELECT postcodes, etr, cause FROM events WHERE source_id = 'INCD-80226-p'",
      );
      expect(stored.rows[0]).toEqual({
        postcodes: ["B37 7JL"],
        etr: new Date("2026-12-16T18:00:00Z"),
        cause: "LV UNDERGROUND",
      });
    } finally {
      await db.end();
    }
  }, 20_000);
});
