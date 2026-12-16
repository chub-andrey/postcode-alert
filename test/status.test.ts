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
  for (const source of ["ea_flood", "nged", "defra_aq"])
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
  it("shows floods, power and air quality for the postcode", async () => {
    const { userId, ids } = await subscribe();

    const status = await postcodeStatus(db, ids[0]!, userId, NOW);

    expect(statusMessage(status!, NOW)).toBe(
      [
        "📍 Mum — B37 7JL, now",
        "🌊 Floods: no warnings in force.",
        "⚡ Power: power cut since 09:10 yesterday, 1 home off. Expected back: not known yet.",
        "💨 Air pollution: Low today (3 out of 10), Low tomorrow (3 out of 10).",
        "",
        "🕒 Updated: floods 13:57, power 13:57 (NGED file 13:31), air pollution forecast 06:00 today.",
        "Next update: floods and power about 14:02, air pollution forecast about 06:00 tomorrow.",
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
      "⚡ Power: no data right now (National Grid Electricity Distribution not responding).",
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
      "⚡ Power: no power cuts reported. (Covers National Grid areas: Midlands, South West, South Wales.)",
    );
  });
});

describe("/status in the bot", () => {
  const bot = () => new BotLogic(db, { now: () => NOW });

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
