import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { NormalisedEvent } from "../src/events.js";
import { syncEvents } from "../src/ingest/sync-events.js";
import { freshTestDb } from "./helpers/test-db.js";

// The rules every feed shares: what counts as new, changed, or the same event again.

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("sync_events");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query("TRUNCATE events CASCADE");
});

const event = (over: Partial<NormalisedEvent> = {}): NormalisedEvent => ({
  source: "ea_flood",
  sourceId: "031WAF114",
  type: "flood",
  severity: "flood_alert",
  status: "active",
  title: "River Teme",
  details: "River levels are rising.",
  validFrom: null,
  raw: {},
  ...over,
});

async function stored() {
  const rows = await db.query(
    "SELECT source_id, severity, title, version FROM events ORDER BY source_id",
  );
  return rows.rows;
}

describe("syncEvents", () => {
  it("keeps the first when the feed lists the same event twice", async () => {
    const changes = await syncEvents(db, "ea_flood", [
      event({ severity: "flood_warning" }),
      event({ severity: "flood_alert" }),
    ]);
    expect(changes.map((c) => c.kind)).toEqual(["new"]);
    expect(await stored()).toEqual([
      {
        source_id: "031WAF114",
        severity: "flood_warning",
        title: "River Teme",
        version: 1,
      },
    ]);
  });

  it("calls a change of title alone a text edit, with no new version", async () => {
    await syncEvents(db, "ea_flood", [event()]);
    const changes = await syncEvents(db, "ea_flood", [
      event({ title: "River Teme at Knightwick" }),
    ]);
    expect(changes.map((c) => [c.kind, c.version])).toEqual([["text_only", 1]]);
    expect((await stored())[0]).toMatchObject({
      title: "River Teme at Knightwick",
      version: 1,
    });
  });

  it("calls the same event again unchanged", async () => {
    await syncEvents(db, "ea_flood", [event()]);
    const changes = await syncEvents(db, "ea_flood", [event()]);
    expect(changes.map((c) => c.kind)).toEqual(["unchanged"]);
  });

  it("refuses an event from another feed", async () => {
    await expect(
      syncEvents(db, "ea_flood", [event({ source: "nged" })]),
    ).rejects.toThrow("Event from nged in ea_flood sync");
    expect(await stored()).toEqual([]);
  });
});
