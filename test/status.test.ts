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
import { loadNetworkAreas } from "../src/network-areas.js";
import { postcodeStatus } from "../src/status.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("status");
  await loadNetworkAreas(db);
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
  for (const source of [
    "ea_flood",
    "nged",
    "ukpn",
    "ssen",
    "npg",
    "defra_aq",
    "met_office",
    "ukhsa_cold",
    "ukhsa_heat",
  ])
    await recordSuccess(db, source);
  await db.query("UPDATE feed_health SET last_success_at = $1", [
    new Date(NOW.getTime() - 3 * 60_000),
  ]);
});

let nextUser = 1;

/** B37 7JL (a real power cut in the fixture), in Solihull: NGED's area. */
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
       VALUES ($1, $2, $3, ST_MakePoint(-1.72, 52.48)::geography, 'X', 'England', $4) RETURNING id`,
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
      `UPDATE subscriptions SET region = 'West Midlands', admin_district = 'Solihull'
       WHERE id = $1`,
      [ids[0]],
    );

    const status = await postcodeStatus(db, ids[0]!, userId, NOW);

    expect(statusMessage(status!, NOW)).toBe(
      [
        "<b>📍 Mum · B37 7JL</b>",
        "<i>Checked 13:57</i>",
        "",
        "🟢 Floods: no warnings in force",
        "🟢 Weather: no Met Office warnings",
        "🟢 Cold-health alert: none",
        "⚡ <b>Power: power cut</b> since 09:10 yesterday, 1 home off. Expected back: not known yet (NGED file 13:31)",
        "🟢 Air: Low today (2/10), Low tomorrow (2/10)",
        "",
        '<blockquote><a href="https://weather.metoffice.gov.uk/warnings-and-advice/uk-warnings">🗺 Met Office warnings map</a>',
        '⚡ Network operator: <a href="https://powercuts.nationalgrid.co.uk/">National Grid Electricity Distribution</a>',
        "📻 No internet or power: <b>BBC Radio WM 95.6 FM</b></blockquote>",
      ].join("\n"),
    );
  });

  it("names Met Office warnings covering the postcode, and says when the feed is down", async () => {
    const { userId, ids } = await subscribe();
    // Built from the documented fields: no warning was in force when fixtures were saved.
    await syncEvents(db, "met_office", [
      {
        source: "met_office",
        sourceId: "test-warning",
        type: "weather",
        severity: "amber",
        status: "active",
        title: "Amber warning of wind",
        details: "Test text.",
        validFrom: new Date("2026-12-17T06:00:00Z"),
        validTo: new Date("2026-12-17T21:00:00Z"),
        revision: "1.0",
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [
              [
                [-1.8, 52.4],
                [-1.6, 52.4],
                [-1.6, 52.6],
                [-1.8, 52.6],
                [-1.8, 52.4],
              ],
            ],
          ],
        },
        raw: {},
      },
    ]);
    const status = async () =>
      statusMessage((await postcodeStatus(db, ids[0]!, userId, NOW))!, NOW);

    expect(await status()).toContain(
      "🟠 <b>Weather: Amber wind warning</b>, from 06:00 tomorrow until 21:00 tomorrow\n",
    );
    await recordFailure(db, "met_office", new Error("HTTP 403"));
    expect(await status()).toContain(
      "until 21:00 tomorrow (Met Office not responding right now)\n",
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

    expect(text).toContain("Expected back: 13:00 today (overdue)");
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
      "⚪ Floods: no data right now (Environment Agency not responding)",
    );
    // Only this postcode's own operator counts: the others are not its feeds.
    expect(text).toContain(
      "⚪ Power: no data right now (National Grid Electricity Distribution not responding)",
    );

    await recordSuccess(db, "nged");
    await recordFailure(db, "ukpn", new Error("HTTP 503"));
    const othersDown = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );
    expect(othersDown).toContain("🟢 Power: no cuts reported");
  });

  it("is honest about coverage", async () => {
    const { userId, ids } = await subscribe("unavailable", ["B37 7JQ"]);
    const status = async () =>
      statusMessage((await postcodeStatus(db, ids[0]!, userId, NOW))!, NOW);

    expect(await status()).toContain(
      "⚪ Floods: not available here yet (England only for now)",
    );
    expect(await status()).toContain(
      "🟢 Power: no cuts reported (NGED file 13:31)",
    );
    expect(await status()).toContain(
      '⚡ Network operator: <a href="https://powercuts.nationalgrid.co.uk/">National Grid Electricity Distribution</a>',
    );

    // Chester is SP Energy Networks', whose power cuts we do not read yet.
    await db.query(
      "UPDATE subscriptions SET location = ST_MakePoint(-2.8916, 53.1934)::geography",
    );
    expect(await status()).toContain(
      "⚪ Power cuts: not covered in your area yet. Power cut? Call <b>105</b> (free).",
    );
    expect(await status()).toContain(
      '⚡ Network operator: <a href="https://www.spenergynetworks.co.uk/pages/power_cuts.aspx">SP Energy Networks</a>',
    );

    // Northern Ireland is outside NESO's areas: NIE Networks, by country.
    await db.query(
      "UPDATE subscriptions SET location = ST_MakePoint(-5.93, 54.597)::geography, country = 'Northern Ireland'",
    );
    expect(await status()).toContain(
      '⚡ Network operator: <a href="https://powercheck.nienetworks.co.uk/">NIE Networks</a>',
    );

    // Somewhere we know no operator for: no link rather than a guess.
    await db.query(
      "UPDATE subscriptions SET location = ST_MakePoint(-6.3, 49.6)::geography, country = 'England'",
    );
    expect(await status()).toContain(
      "⚪ Power cuts: not covered in your area yet. Power cut? Call <b>105</b> (free).",
    );
    expect(await status()).not.toContain("Network operator");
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
            [-1.73, 52.47],
            [-1.71, 52.47],
            [-1.71, 52.49],
            [-1.73, 52.49],
            [-1.73, 52.47],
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
      "🚨 <b>Floods: Flood Warning in force</b>\nRiver Test at Home",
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
      "🔧 <b>Power: planned cut</b> until 16:30 today, 57 homes off",
    );
  });

  it("does not blame Defra when it works but has no forecast for here", async () => {
    await db.query("TRUNCATE aq_points");
    const { userId, ids } = await subscribe();
    const text = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );
    expect(text).toContain("⚪ Air: no forecast yet");
    expect(text).not.toContain("Defra not responding");
  });

  it("says when the air pollution feed is not working", async () => {
    const { userId, ids } = await subscribe();
    await recordFailure(db, "defra_aq", new Error("timed out"));

    const text = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );

    expect(text).toContain(
      "⚪ Air: no forecast right now (Defra not responding)",
    );
  });

  it("shows tomorrow's air quality on the night the clocks go back", async () => {
    const { userId, ids } = await subscribe();
    const night = new Date("2026-10-24T23:30:00Z"); // 00:30 BST on 25 Oct, a 25-hour day
    await db.query(
      "UPDATE aq_points SET issued_at = $1, forecast = $2::jsonb",
      [
        new Date("2026-10-24T05:00:00Z"),
        JSON.stringify([
          { date: "2026-10-25", index: 2 },
          { date: "2026-10-26", index: 7 },
        ]),
      ],
    );
    await db.query("UPDATE feed_health SET last_success_at = $1", [night]);

    const status = await postcodeStatus(db, ids[0]!, userId, night);

    expect(status!.air.days.map((d) => d.date)).toEqual([
      "2026-10-25",
      "2026-10-26",
    ]);
  });

  it("says 'not yet' before any data has arrived", async () => {
    await db.query("TRUNCATE feed_health, aq_points");
    const { userId, ids } = await subscribe();

    const text = statusMessage(
      (await postcodeStatus(db, ids[0]!, userId, NOW))!,
      NOW,
    );

    expect(text).toContain("<i>Checked not yet</i>");
    expect(text).toContain(
      "⚪ Floods: no data right now (Environment Agency not responding)",
    );
    expect(text).toContain(
      "⚪ Air: no forecast right now (Defra not responding)",
    );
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
    expect((await bot().status(chat)).text).toMatch(
      /^<b>📍 Mum · B37 7JL<\/b>\n/,
    );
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
      /^<b>📍 Place 1 · B37 7JQ<\/b>\n/,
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
