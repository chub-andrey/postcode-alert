import { readFileSync } from "node:fs";
import type pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { BotLogic } from "../src/bot/logic.js";
import { recordFailure, recordSuccess } from "../src/ingest/feed-health.js";
import {
  normalisePowerCut,
  parseNgedCsv,
} from "../src/ingest/nged-power-cuts.js";
import { pollAirQuality } from "../src/ingest/poll-defra-aq.js";
import { syncEvents } from "../src/ingest/sync-events.js";
import { statusMessage } from "../src/messages/status.js";
import { postcodeStatus } from "../src/status.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("status");
});

afterAll(async () => {
  await db?.end();
});

const fixture = (path: string) =>
  readFileSync(new URL(`./fixtures/${path}`, import.meta.url), "utf8");
const FAULT = parseNgedCsv(
  fixture("power-cuts/nged-live-detailed-power-cuts-2026-12-16.csv"),
).find((r) => r.fault_id === "INCD-80226-p")!;
// Real time of the saved feeds is 16 Dec 2026; "now" is that afternoon.
const NOW = new Date("2026-12-16T14:00:00Z");

beforeEach(async () => {
  await db.query("TRUNCATE users, events, aq_points, feed_health CASCADE");
  await pollAirQuality(
    db,
    vi.fn(
      async () =>
        new Response(
          fixture("defra-air-quality/forecast-2026-12-16-sample.xml"),
        ),
    ),
    10,
  );
  await syncEvents(db, "nged", [normalisePowerCut(FAULT)]);
  // The feeds last worked a few minutes before "now".
  await db.query("TRUNCATE feed_health");
  for (const source of ["ea_flood", "nged", "ukpn", "ssen", "npg", "defra_aq"])
    await recordSuccess(db, source);
  await db.query("UPDATE feed_health SET last_success_at = $1", [
    new Date(NOW.getTime() - 3 * 60_000),
  ]);
});

let nextUser = 1;

/** B37 7JL (a real power cut in the fixture), placed by Southampton Airport's forecast point. */
async function subscribe(floodStatus = "not_in_area", postcodes = ["B37 7JL"]) {
  const chat = `status-${nextUser++}`;
  const user = await db.query<{ id: string }>(
    "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', $1) RETURNING id",
    [chat],
  );
  const ids: string[] = [];
  for (const [i, postcode] of postcodes.entries()) {
    const sub = await db.query<{ id: string }>(
      `INSERT INTO subscriptions (user_id, postcode, label, location, district, country, flood_status)
       VALUES ($1, $2, $3, ST_MakePoint(-1.36, 50.96)::geography, 'X', 'England', $4) RETURNING id`,
      [user.rows[0]!.id, postcode, i === 0 ? "Mum" : `Place ${i}`, floodStatus],
    );
    ids.push(sub.rows[0]!.id);
  }
  return { chat, userId: user.rows[0]!.id, ids };
}

describe("/status summary", () => {
  it("shows floods, power, air quality and the local radio station", async () => {
    const { userId, ids } = await subscribe();
    await db.query(
      `UPDATE subscriptions SET region = 'South East', admin_county = 'Hampshire',
         admin_district = 'Eastleigh' WHERE id = $1`,
      [ids[0]],
    );

    const status = await postcodeStatus(db, ids[0]!, userId, NOW);

    expect(statusMessage(status!, NOW)).toBe(
      [
        "📍 Mum — B37 7JL, now",
        "",
        "🌊 Floods: no warnings in force.",
        "🕒 Updated 13:57 · next about 14:02",
        "",
        "⚡ Power: power cut since 09:10 yesterday, 1 home off. Expected back: not known yet.",
        "🕒 Updated 13:57 (NGED file 13:31) · next about 14:02",
        "",
        "💨 Air pollution: Low today (3 out of 10), Low tomorrow (3 out of 10).",
        "🕒 Forecast issued 06:00 today · next about 06:00 tomorrow",
        "",
        "📻 If the internet or power goes down: BBC Radio Solent, 96.1 FM",
      ].join("\n"),
    );
  });

  it("marks a restoration time that has passed as overdue", async () => {
    await syncEvents(db, "nged", [
      normalisePowerCut({ ...FAULT, etr: "2026-12-16T13:00:00" }),
    ]);
    const { userId, ids } = await subscribe();

    const text = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );

    expect(text).toContain("Expected back: 13:00 today (overdue).");
  });

  it("says when a feed is not working instead of 'all clear'", async () => {
    const { userId, ids } = await subscribe("not_in_area", ["B37 7JQ"]);
    await recordFailure(db, "nged", new Error("HTTP 503"));
    await db.query(
      "UPDATE feed_health SET last_success_at = $1 WHERE source = 'ea_flood'",
      [new Date(NOW.getTime() - 60 * 60_000)],
    );

    const text = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );

    expect(text).toContain(
      "🌊 Floods: no data right now (Environment Agency not responding).",
    );
    expect(text).toContain(
      "⚡ Power: no power cuts reported. National Grid Electricity Distribution not responding right now. (Covered so far: Midlands, South West, South Wales, London, South East, East of England, North of Scotland, central Southern England, North East, Yorkshire.)",
    );

    await recordFailure(db, "ukpn", new Error("HTTP 503"));
    await recordFailure(db, "ssen", new Error("HTTP 503"));
    await recordFailure(db, "npg", new Error("HTTP 503"));
    const allDown = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );
    expect(allDown).toContain(
      "⚡ Power: no data right now (National Grid Electricity Distribution, UK Power Networks, Scottish and Southern Electricity Networks and Northern Powergrid not responding).",
    );
  });

  it("is honest about coverage", async () => {
    const { userId, ids } = await subscribe("unavailable", ["B37 7JQ"]);

    const text = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );

    expect(text).toContain(
      "🌊 Floods: not available here yet (England only for now).",
    );
    expect(text).toContain(
      "⚡ Power: no power cuts reported. (Covered so far: Midlands, South West, South Wales, London, South East, East of England, North of Scotland, central Southern England, North East, Yorkshire.)",
    );
  });
});

describe("/status summary, more cases", () => {
  it("names flood warnings in force", async () => {
    const { userId, ids } = await subscribe("in_warning_area", ["B37 7JQ"]);
    const { saveFloodArea } = await import("../src/flood-relevance.js");
    // A small square around the subscription point stands in for a flood area outline.
    await saveFloodArea(
      db,
      {
        id: "TESTAREA",
        kind: "warning",
        label: "River Test at Home",
        description: null,
        county: null,
      },
      {
        type: "Polygon",
        coordinates: [
          [
            [-1.37, 50.95],
            [-1.35, 50.95],
            [-1.35, 50.97],
            [-1.37, 50.97],
            [-1.37, 50.95],
          ],
        ],
      },
    );
    await syncEvents(db, "ea_flood", [
      {
        source: "ea_flood",
        sourceId: "TESTAREA",
        type: "flood",
        severity: "flood_warning",
        status: "active",
        title: "Flood warning",
        details: null,
        validFrom: null,
        raw: {},
      },
    ]);

    const text = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );

    expect(text).toContain(
      "🌊 Floods: Flood Warning in force — River Test at Home.",
    );
  });

  it("describes planned work", async () => {
    await syncEvents(db, "nged", [
      normalisePowerCut({
        ...FAULT,
        planned: "true",
        planned_outage_start_date: "2026-12-16T09:00:00",
        planned_outage_end_date: "2026-12-16T16:30:00",
        confirmed_off: "57",
      }),
    ]);
    const { userId, ids } = await subscribe();

    const text = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );

    expect(text).toContain(
      "⚡ Power: planned power cut until 16:30 today, 57 homes off.",
    );
  });

  it("says when the air pollution feed is not working", async () => {
    const { userId, ids } = await subscribe();
    await recordFailure(db, "defra_aq", new Error("timed out"));

    const text = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );

    expect(text).toContain(
      "💨 Air pollution: no forecast right now (Defra not responding).",
    );
  });

  it("says 'not yet' before any data has arrived, and promises no next update", async () => {
    await db.query("TRUNCATE feed_health, aq_points");
    const { userId, ids } = await subscribe();

    const text = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );

    expect(text).toContain(
      "🌊 Floods: no data right now (Environment Agency not responding).\n🕒 Updated not yet\n",
    );
    expect(text).toContain("🕒 Updated not yet (NGED file 13:31)\n");
    expect(text).toMatch(/🕒 Forecast issued not yet$/);
    expect(text).not.toContain("next about");
  });
});

describe("/status in the bot", () => {
  const bot = () => new BotLogic(db, { now: () => NOW });

  it("asks for a postcode first when there are none", async () => {
    await db.query(
      "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', 'nobody')",
    );
    expect((await bot().status("nobody")).text).toMatch(
      /don't follow any postcodes/,
    );
  });

  it("answers at once when there is one postcode", async () => {
    const { chat } = await subscribe();
    expect((await bot().status(chat)).text).toMatch(/^📍 Mum — B37 7JL, now\n/);
  });

  it("offers buttons when there are several, and shows the one pressed", async () => {
    const { chat, ids } = await subscribe("not_in_area", [
      "B37 7JL",
      "B37 7JQ",
    ]);

    const reply = await bot().status(chat);

    expect(reply.text).toBe("Which postcode?");
    expect(reply.buttons!.map((row) => row[0]!.data)).toEqual(
      ids.map((id) => `st:${id}`),
    );
    expect((await bot().callback(chat, `st:${ids[1]}`)).edit).toMatch(
      /^📍 Place 1 — B37 7JQ, now\n/,
    );
  });

  it("does not show someone else's postcode", async () => {
    const { ids } = await subscribe();
    const other = await subscribe();
    expect((await bot().callback(other.chat, `st:${ids[0]}`)).edit).toBe(
      "That postcode was already removed.",
    );
  });
});
