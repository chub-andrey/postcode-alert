import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pollUkpnPowerCuts } from "../src/ingest/poll-ukpn.js";
import {
  fetchUkpnPowerCuts,
  normaliseUkpnPowerCut,
  parseUkpnRecords,
  type UkpnRecord,
} from "../src/ingest/ukpn-power-cuts.js";
import { freshTestDb } from "./helpers/test-db.js";

const TEXT = readFileSync(
  new URL(
    "./fixtures/power-cuts/ukpn-live-faults-2026-12-16.json",
    import.meta.url,
  ),
  "utf8",
);
const records = parseUkpnRecords(JSON.parse(TEXT));
const byRef = (ref: string) =>
  records.find((r) => r.incidentreference === ref)!;
const reply = (body: string, status = 200) =>
  vi.fn(async () => new Response(body, { status }));

describe("parseUkpnRecords", () => {
  it("reads every record of the real December export", () => {
    expect(records).toHaveLength(100);
  });

  it("stops when a field we need is missing", () => {
    const changed: Record<string, unknown> = { ...byRef("INCD-84593-N") };
    delete changed.restoreddatetime;
    expect(() => parseUkpnRecords([changed])).toThrow(
      /missing fields: restoreddatetime/,
    );
  });

  it("stops when the body is not a list", () => {
    expect(() => parseUkpnRecords({ results: [] })).toThrow(/JSON array/);
  });
});

describe("normaliseUkpnPowerCut", () => {
  it("turns a fault into an event with its postcodes", () => {
    expect(normaliseUkpnPowerCut(byRef("INCD-84593-N"))).toEqual({
      source: "ukpn",
      sourceId: "INCD-84593-N",
      type: "power_cut",
      severity: "fault",
      status: "active",
      title: "Power cut",
      details: null,
      // UK local time; in December that is UTC.
      validFrom: new Date("2026-12-16T10:04:00Z"),
      postcodes: ["SE20 7QS"],
      etr: new Date("2026-12-16T16:30:00Z"),
      cause:
        "A fault has occurred on an underground electricity cable affecting the local area, we may have to dig up the road to carry out repairs.",
      homesOff: 26,
      validTo: null,
      raw: byRef("INCD-84593-N"),
    });
  });

  it("describes planned work by its planned start and end", () => {
    expect(normaliseUkpnPowerCut(byRef("INCD-113020-C"))).toMatchObject({
      severity: "planned",
      status: "active",
      title: "Planned power cut",
      validFrom: new Date("2026-12-16T10:00:00Z"),
      validTo: new Date("2026-12-16T14:00:00Z"),
      postcodes: ["SG1 3BL", "SG1 3BP"],
      homesOff: 26,
    });
  });

  it("ends planned work that has a restoration time", () => {
    expect(normaliseUkpnPowerCut(byRef("INCD-328845-U"))).toMatchObject({
      severity: "planned",
      status: "ended",
      homesOff: 184,
    });
  });

  it("ends a fault listed as restored", () => {
    expect(normaliseUkpnPowerCut(byRef("INCD-653374-Z"))).toMatchObject({
      severity: "fault",
      status: "ended",
    });
  });

  it("does not claim a number of homes when UKPN gives zero", () => {
    expect(normaliseUkpnPowerCut(byRef("INCD-654478-Z"))?.homesOff).toBeNull();
  });

  it("skips group records, whose incidents are listed on their own", () => {
    const group = records.find((r) => r.powercuttype === "Multiple")!;
    expect(normaliseUkpnPowerCut(group)).toBeNull();
  });

  it("refuses a type it does not know", () => {
    expect(() =>
      normaliseUkpnPowerCut({
        ...byRef("INCD-84593-N"),
        powercuttype: "Other",
      }),
    ).toThrow(/unknown power cut type "Other"/);
  });

  it("reads summer times as British Summer Time", () => {
    // The real record with only the dates moved to July.
    const summer: UkpnRecord = {
      ...byRef("INCD-84593-N"),
      receiveddate: "2026-07-16T10:04:00",
      estimatedrestorationdate: "2026-07-16T16:30:00",
    };
    expect(normaliseUkpnPowerCut(summer)).toMatchObject({
      validFrom: new Date("2026-07-16T09:04:00Z"),
      etr: new Date("2026-07-16T15:30:00Z"),
    });
  });
});

describe("fetchUkpnPowerCuts", () => {
  it("returns the records", async () => {
    await expect(fetchUkpnPowerCuts(reply(TEXT))).resolves.toHaveLength(100);
  });

  it("throws on an HTTP error", async () => {
    await expect(fetchUkpnPowerCuts(reply("busy", 503))).rejects.toThrow(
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
    await expect(fetchUkpnPowerCuts(hang, 10)).rejects.toThrow(/timed out/);
  });
});

describe("pollUkpnPowerCuts", () => {
  let db: pg.Client;
  beforeAll(async () => {
    db = await freshTestDb("ukpn");
  });
  afterAll(async () => {
    await db?.end();
  });

  it("stores live cuts, and ends one when UKPN lists it as restored", async () => {
    const first = await pollUkpnPowerCuts(db, reply(TEXT));
    expect(first.ok).toBe(true);

    const active = await db.query<{ source_id: string; homes_off: number }>(
      "SELECT source_id, homes_off FROM events WHERE source = 'ukpn' AND status = 'active'",
    );
    // Restored incidents seen for the first time are not stored: there is nothing to end.
    expect(active.rows).toHaveLength(17);
    expect(active.rows).toContainEqual({
      source_id: "INCD-84593-N",
      homes_off: 26,
    });

    // The same fault, now restored (built from the real record).
    const restored = JSON.parse(TEXT).map((r: UkpnRecord) =>
      r.incidentreference === "INCD-84593-N"
        ? {
            ...r,
            powercuttype: "Restored",
            statusid: 5,
            restoreddatetime: "2026-12-16T16:10:00",
          }
        : r,
    );
    await pollUkpnPowerCuts(db, reply(JSON.stringify(restored)));
    const ended = await db.query(
      "SELECT status FROM events WHERE source_id = 'INCD-84593-N'",
    );
    expect(ended.rows[0]).toEqual({ status: "ended" });
  });

  it("records a failure and changes nothing when the feed is down", async () => {
    const result = await pollUkpnPowerCuts(db, reply("busy", 503));
    expect(result.ok).toBe(false);
    const health = await db.query(
      "SELECT consecutive_failures FROM feed_health WHERE source = 'ukpn'",
    );
    expect(health.rows[0]).toEqual({ consecutive_failures: 1 });
  });
});
