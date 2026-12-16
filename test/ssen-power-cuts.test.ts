import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pollSsenPowerCuts } from "../src/ingest/poll-ssen.js";
import {
  fetchSsenPowerCuts,
  normaliseSsenPowerCut,
  parseSsenFaults,
} from "../src/ingest/ssen-power-cuts.js";
import { freshTestDb } from "./helpers/test-db.js";

const TEXT = readFileSync(
  new URL(
    "./fixtures/power-cuts/ssen-getallfaults-2026-12-16.json",
    import.meta.url,
  ),
  "utf8",
);
const BODY = JSON.parse(TEXT);
const faults = parseSsenFaults(BODY);
const byRef = (ref: string) => faults.find((f) => f.reference === ref)!;
const reply = (body: string, status = 200) =>
  vi.fn(async () => new Response(body, { status }));

describe("parseSsenFaults", () => {
  it("reads every fault of the real December response", () => {
    expect(faults).toHaveLength(24);
  });

  it("stops when a field we need is missing", () => {
    const changed: Record<string, unknown> = { ...byRef("UQ1476") };
    delete changed.affectedAreas;
    expect(() => parseSsenFaults({ ...BODY, faults: [changed] })).toThrow(
      /missing fields: affectedAreas/,
    );
  });

  it("stops when SSEN reports an error or the shape changes", () => {
    expect(() =>
      parseSsenFaults({ ...BODY, errorMessage: "Service unavailable" }),
    ).toThrow(/Service unavailable/);
    expect(() => parseSsenFaults([])).toThrow(/faults list/);
  });
});

describe("normaliseSsenPowerCut", () => {
  it("turns a fault into an event with its postcodes", () => {
    expect(normaliseSsenPowerCut(byRef("UQ1476"))).toEqual({
      source: "ssen",
      sourceId: "UQ1476",
      type: "power_cut",
      severity: "fault",
      status: "active",
      title: "Power cut",
      details: null,
      validFrom: new Date("2026-12-16T15:58:00Z"),
      postcodes: ["GU33 7BU", "GU33 7BW", "GU33 7BX", "GU33 7RA", "GU33 7RB"],
      etr: new Date("2026-12-16T20:30:00Z"),
      cause: null,
      homesOff: 21,
      validTo: null,
      raw: byRef("UQ1476"),
    });
  });

  it("describes planned work (PSI) by its planned start and end", () => {
    expect(normaliseSsenPowerCut(byRef("257620"))).toMatchObject({
      severity: "planned",
      title: "Planned power cut",
      validFrom: new Date("2026-12-16T09:00:00Z"),
      validTo: new Date("2026-12-16T16:30:00Z"),
      postcodes: ["AB13 0HS", "AB15 9EN", "AB15 9EU"],
      homesOff: 8,
    });
  });

  it("does not claim a number of homes when SSEN gives zero", () => {
    expect(normaliseSsenPowerCut(byRef("UQ0513"))?.homesOff).toBeNull();
  });

  it("skips a job merged into another", () => {
    // Seen live at 15:45 the same day: "Closed by manual merge" (built from a real fault).
    expect(
      normaliseSsenPowerCut({
        ...byRef("UQ1476"),
        mergedTo: "Closed by manual merge",
      }),
    ).toBeNull();
  });

  it("refuses a type or time it does not know", () => {
    expect(() =>
      normaliseSsenPowerCut({ ...byRef("UQ1476"), type: "EHV" }),
    ).toThrow(/unknown fault type "EHV"/);
    expect(() =>
      normaliseSsenPowerCut({
        ...byRef("UQ1476"),
        loggedAtUtc: "2026-12-16T15:58:00",
      }),
    ).toThrow(/not UTC/);
  });
});

describe("fetchSsenPowerCuts", () => {
  it("returns the faults", async () => {
    await expect(fetchSsenPowerCuts(reply(TEXT))).resolves.toHaveLength(24);
  });

  it("throws on an HTTP error", async () => {
    await expect(fetchSsenPowerCuts(reply("busy", 503))).rejects.toThrow(
      /HTTP 503/,
    );
  });

  it("throws on a timeout", async () => {
    const hang = vi.fn(
      (_: unknown, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason),
          ),
        ),
    );
    await expect(fetchSsenPowerCuts(hang, 10)).rejects.toThrow(/timed out/);
  });
});

describe("pollSsenPowerCuts", () => {
  let db: pg.Client;
  beforeAll(async () => {
    db = await freshTestDb("ssen");
  });
  afterAll(async () => {
    await db?.end();
  });

  it("stores every live cut and records the feed as working", async () => {
    expect((await pollSsenPowerCuts(db, reply(TEXT))).ok).toBe(true);
    const stored = await db.query(
      "SELECT count(*)::int AS n FROM events WHERE source = 'ssen' AND status = 'active'",
    );
    expect(stored.rows[0]).toEqual({ n: 24 });
  });

  it("records a failure and changes nothing when the feed is down", async () => {
    expect((await pollSsenPowerCuts(db, reply("busy", 503))).ok).toBe(false);
    const health = await db.query(
      "SELECT consecutive_failures FROM feed_health WHERE source = 'ssen'",
    );
    expect(health.rows[0]).toEqual({ consecutive_failures: 1 });
    const stored = await db.query(
      "SELECT count(*)::int AS n FROM events WHERE source = 'ssen' AND status = 'active'",
    );
    expect(stored.rows[0]).toEqual({ n: 24 });
  });
});
