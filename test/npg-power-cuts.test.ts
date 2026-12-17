import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  fetchNpgPowerCuts,
  normaliseNpgPowerCuts,
  type NpgRow,
  parseNpgRows,
} from "../src/ingest/npg-power-cuts.js";
import { pollNpgPowerCuts } from "../src/ingest/poll-npg.js";
import { freshTestDb } from "./helpers/test-db.js";

const TEXT = readFileSync(
  new URL(
    "./fixtures/power-cuts/npg-live-power-cuts-2026-12-16.json",
    import.meta.url,
  ),
  "utf8",
);
const rows = parseNpgRows(JSON.parse(TEXT));
const events = normaliseNpgPowerCuts(rows);
const byRef = (ref: string) => events.find((e) => e.sourceId === ref)!;
const rowsOf = (ref: string) => rows.filter((r) => r.reference === ref);
const reply = (body: string, status = 200) =>
  vi.fn(async () => new Response(body, { status }));

describe("parseNpgRows", () => {
  it("reads every row of the real December export", () => {
    expect(rows).toHaveLength(274);
  });

  it("stops when a field we need is missing", () => {
    const changed: Record<string, unknown> = { ...rowsOf("INCD-849132-A")[0] };
    delete changed.isaffected;
    expect(() => parseNpgRows([changed])).toThrow(/missing fields: isaffected/);
  });

  it("stops when the body is not a list", () => {
    expect(() => parseNpgRows({ results: [] })).toThrow(/JSON array/);
  });
});

describe("normaliseNpgPowerCuts", () => {
  it("makes one event per incident", () => {
    expect(events).toHaveLength(39);
    expect(events.filter((e) => e.status === "active")).toHaveLength(13);
  });

  it("turns a fault into an event with its postcodes", () => {
    expect(byRef("INCD-849132-A")).toEqual({
      source: "npg",
      sourceId: "INCD-849132-A",
      type: "power_cut",
      severity: "fault",
      status: "active",
      title: "Power cut",
      details: null,
      validFrom: new Date("2026-12-16T09:06:00Z"),
      postcodes: ["DH8 0PE", "DH8 0QL"],
      etr: new Date("2026-12-16T16:30:00Z"),
      cause: "Localised Fault",
      homesOff: 47,
      validTo: null,
      raw: rowsOf("INCD-849132-A"),
    });
  });

  it("lists only postcodes still off when power comes back in stages", () => {
    // Real incident: one of eight postcodes still off.
    expect(byRef("INCD-849292-A").postcodes).toEqual(["BD13 1HF"]);
  });

  it("ends finished planned work and gives its times", () => {
    expect(byRef("PPCR81069")).toMatchObject({
      severity: "planned",
      status: "ended",
      validFrom: new Date("2026-12-16T09:00:00Z"),
      validTo: new Date("2026-12-16T13:30:00Z"),
    });
  });

  it("lists planned work that has not started yet (status 4, first seen 17 Dec)", () => {
    const later = normaliseNpgPowerCuts(
      parseNpgRows(
        JSON.parse(
          readFileSync(
            new URL(
              "./fixtures/power-cuts/npg-live-power-cuts-2026-12-17.json",
              import.meta.url,
            ),
            "utf8",
          ),
        ),
      ),
    );
    expect(later.find((e) => e.sourceId === "PPCR81258")).toMatchObject({
      severity: "planned",
      status: "active",
      validFrom: new Date("2026-12-17T09:00:00Z"),
      validTo: new Date("2026-12-17T13:30:00Z"),
    });
    expect(
      later.find((e) => e.sourceId === "PPCR81258")!.postcodes,
    ).toHaveLength(14);
  });

  it("does not claim a number of homes or a time it does not have", () => {
    expect(byRef("INCD-849143-A")).toMatchObject({ homesOff: null, etr: null });
  });

  it("refuses a kind or status it does not know", () => {
    const row = rowsOf("INCD-849132-A")[0]!;
    expect(() =>
      normaliseNpgPowerCuts([{ ...row, natureofoutage: "Other" }]),
    ).toThrow(/unknown kind of outage "Other"/);
    expect(() =>
      normaliseNpgPowerCuts([{ ...row, incidentstatus: 9 } as NpgRow]),
    ).toThrow(/unknown status 9/);
  });

  it("refuses a time without an offset", () => {
    const row = rowsOf("INCD-849132-A")[0]!;
    expect(() =>
      normaliseNpgPowerCuts([{ ...row, loggedtime: "2026-12-16T09:06:00" }]),
    ).toThrow(/without offset/);
  });
});

describe("fetchNpgPowerCuts", () => {
  it("returns the rows", async () => {
    await expect(fetchNpgPowerCuts(reply(TEXT))).resolves.toHaveLength(274);
  });

  it("throws on an HTTP error", async () => {
    await expect(fetchNpgPowerCuts(reply("busy", 503))).rejects.toThrow(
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
    await expect(fetchNpgPowerCuts(hang, 10)).rejects.toThrow(/timed out/);
  });
});

describe("pollNpgPowerCuts", () => {
  let db: pg.Client;
  beforeAll(async () => {
    db = await freshTestDb("npg");
  });
  afterAll(async () => {
    await db?.end();
  });

  it("stores live incidents and ends one when Northern Powergrid marks it finished", async () => {
    expect((await pollNpgPowerCuts(db, reply(TEXT))).ok).toBe(true);
    const active = await db.query(
      "SELECT count(*)::int AS n FROM events WHERE source = 'npg' AND status = 'active'",
    );
    expect(active.rows[0]).toEqual({ n: 13 });

    // The same incident with status 6 (built from the real rows).
    const finished = JSON.parse(TEXT).map((r: NpgRow) =>
      r.reference === "INCD-849132-A"
        ? { ...r, incidentstatus: 6, isaffected: 0 }
        : r,
    );
    await pollNpgPowerCuts(db, reply(JSON.stringify(finished)));
    const ended = await db.query(
      "SELECT status FROM events WHERE source_id = 'INCD-849132-A'",
    );
    expect(ended.rows[0]).toEqual({ status: "ended" });
  });

  it("records a failure and changes nothing when the feed is down", async () => {
    expect((await pollNpgPowerCuts(db, reply("busy", 503))).ok).toBe(false);
    const health = await db.query(
      "SELECT consecutive_failures FROM feed_health WHERE source = 'npg'",
    );
    expect(health.rows[0]).toEqual({ consecutive_failures: 1 });
  });
});
