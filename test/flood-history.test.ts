import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type FloodArchive,
  parseArchive,
  summariseArchive,
} from "../src/history/flood-archive.js";
import { floodHistoryFor } from "../src/history/flood-history.js";
import { floodHistoryLine } from "../src/messages/history.js";
import { freshTestDb } from "./helpers/test-db.js";

const XML = readFileSync(
  new URL(
    "./fixtures/flood-history/content-excerpt-2026-07.xml",
    import.meta.url,
  ),
  "utf8",
);

describe("parseArchive (real excerpt)", () => {
  const rows = parseArchive(XML);

  it("reads every row with its date, code and level", () => {
    expect(rows).toHaveLength(13);
    expect(rows[0]).toEqual({
      date: "2006-01-31",
      code: "113WACT2A", // "113WACT2a" in the file: codes are matched in upper case
      level: "alert", // "Flood Watch", the name of a Flood Alert before 2010
      update: false,
    });
    expect(rows.find((r) => r.code === "063WAT23WEST")).toBeDefined(); // leading space trimmed
    expect(rows.filter((r) => r.update).map((r) => r.level)).toEqual([
      "severe",
      "warning",
      "alert",
    ]);
  });

  it("summarises counts (updates not counted) and the last date per area", () => {
    const summary = summariseArchive(rows);
    expect(summary.coversTo).toBe("2026-04-02");
    expect(summary.areas["031FSFS5SC"]).toEqual({ severe: [3, "2008-01-21"] });
    expect(summary.areas["122FWC006"]).toEqual({ warning: [1, "2025-10-22"] });
    // Only an update in the file: the warning was in force here, so it counts once.
    expect(summary.areas["031FWFWY0A"]).toEqual({ warning: [1, "2011-01-13"] });
  });

  it("throws when the columns or a message type change", () => {
    expect(() =>
      parseArchive(
        XML.replace("<text:p>TYPE</text:p>", "<text:p>KIND</text:p>"),
      ),
    ).toThrow(/Unexpected archive columns/);
    expect(() =>
      parseArchive(
        XML.replace(
          "<text:p>Flood Watch</text:p>",
          "<text:p>Flood Watch Plus</text:p>",
        ),
      ),
    ).toThrow(/Unexpected archive row/);
    expect(() => parseArchive("<table:table></table:table>")).toThrow(
      /No header/,
    );
  });
});

describe("floodHistoryFor", () => {
  let db: pg.Client;
  let userId: string;

  beforeAll(async () => {
    db = await freshTestDb("flood_history");
    userId = (
      await db.query<{ id: string }>(
        "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', '1') RETURNING id",
      )
    ).rows[0]!.id;
  });

  afterAll(async () => {
    await db?.end();
  });

  beforeEach(async () => {
    await db.query("TRUNCATE subscriptions, flood_areas, events CASCADE");
  });

  /** A square flood area around (0, 51.5), about 1 km across. */
  async function area(id: string, kind: "warning" | "alert", offset = 0) {
    await db.query(
      `INSERT INTO flood_areas (id, label, kind, geometry) VALUES ($1, $1, $2,
         ST_MakeEnvelope($3 - 0.007, 51.495, $3 + 0.007, 51.505, 4326)::geography)`,
      [id, kind, offset],
    );
  }

  async function subscription(): Promise<string> {
    const sub = await db.query<{ id: string }>(
      `INSERT INTO subscriptions (user_id, postcode, label, location, district)
       VALUES ($1, 'X1 1XX', 'Home', ST_MakePoint(0, 51.5)::geography, 'X') RETURNING id`,
      [userId],
    );
    return sub.rows[0]!.id;
  }

  async function seen(areaId: string, severity: string, at: string) {
    await db.query(
      `INSERT INTO events (source, source_id, type, severity, title, raw, first_seen_at, status, ended_at)
       VALUES ('ea_flood', $1, 'flood', $2, 't', '{}', $3, 'ended', $3)`,
      [areaId, severity, at],
    );
  }

  const ARCHIVE: FloodArchive = {
    coversTo: "2026-06-25",
    areas: {
      "063FWF23ONE": {
        warning: [6, "2024-03-02"],
        severe: [1, "2016-01-05"],
        alert: [9, "2025-01-01"],
      },
      "063FWF23TWO": { warning: [2, "2025-02-10"] },
      "063WAF23WIDE": { alert: [31, "2025-12-04"] },
    },
  };

  it("takes the area with the most warnings, plus what we saw after the archive ends", async () => {
    await area("063FWF23ONE", "warning");
    await area("063FWF23TWO", "warning", 0.002);
    await area("063WAF23WIDE", "alert");
    await seen("063FWF23ONE", "flood_warning", "2026-06-20T10:00:00Z"); // already in the archive
    await seen("063FWF23ONE", "flood_warning", "2026-11-03T10:00:00Z");
    await seen("063FWF23ONE", "flood_alert", "2026-11-01T10:00:00Z");
    const id = await subscription();

    const history = await floodHistoryFor(db, id, "in_warning_area", ARCHIVE);

    expect(history).toEqual({
      kind: "warning",
      main: { count: 7, last: "2026-11-03" },
      severe: { count: 1, last: "2016-01-05" },
    });
    expect(floodHistoryLine(history)).toBe(
      "🕘 Past floods: 7 Flood Warnings for this area since 2006, the last in November 2026. Also 1 Severe Flood Warning since 2006, in January 2016. <i>(Environment Agency records)</i>",
    );
  });

  it("shows Flood Alerts for a postcode only in a wide alert area", async () => {
    await area("063WAF23WIDE", "alert");
    const history = await floodHistoryFor(
      db,
      await subscription(),
      "in_alert_area",
      ARCHIVE,
    );

    expect(floodHistoryLine(history)).toBe(
      "🕘 Past floods: 31 Flood Alerts for this wider area since 2006, the last in December 2025. <i>(Environment Agency records)</i>",
    );
  });

  it("says so when the area has had none", async () => {
    await area("063FWF23NEW", "warning");
    const history = await floodHistoryFor(
      db,
      await subscription(),
      "in_warning_area",
      ARCHIVE,
    );

    expect(floodHistoryLine(history)).toBe(
      "🕘 Past floods: no Flood Warnings for this area since 2006. <i>(Environment Agency records)</i>",
    );
  });

  it("has nothing to say outside flood areas", async () => {
    const id = await subscription();
    for (const status of ["not_in_area", "unavailable", "unknown"] as const) {
      expect(await floodHistoryFor(db, id, status, ARCHIVE)).toBeNull();
    }
    expect(floodHistoryLine(null)).toBeNull();
  });

  it("reads the shipped archive", async () => {
    await area("063FWT230", "warning");
    const history = await floodHistoryFor(
      db,
      await subscription(),
      "in_warning_area",
    );
    expect(history?.main.count).toBeGreaterThan(0);
    expect(
      floodHistoryLine({
        kind: "warning",
        main: { count: 1, last: "2008-02-23" },
        severe: { count: 0, last: null },
      }),
    ).toBe(
      "🕘 Past floods: 1 Flood Warning for this area since 2006, in February 2008. <i>(Environment Agency records)</i>",
    );
  });
});
