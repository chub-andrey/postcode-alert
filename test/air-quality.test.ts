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
import type { Channel } from "../src/channels/channel.js";
import { pollAirQuality } from "../src/ingest/poll-defra-aq.js";
import { airCardLine, placeName } from "../src/messages/air.js";
import {
  airQualityFor,
  decide,
  notifyAirQuality,
} from "../src/notify/air-quality.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("air_quality");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query("TRUNCATE users, aq_points, feed_health CASCADE");
});

const WINTER = readFileSync(
  new URL(
    "./fixtures/defra-air-quality/forecast-2026-12-16-sample.xml",
    import.meta.url,
  ),
  "utf8",
);
// Issued 16 Dec 2026 06:00 UK; "now" is that day at noon.
const NOON = new Date("2026-12-16T12:00:00Z");

/** Polls the real December feed with Southampton Airport's Wed/Thu values changed. */
async function forecast(wed: number, thu: number): Promise<void> {
  const real = "Wed: 3 Thu: 3 Fri: 3 Sat: 3 Sun: 2";
  expect(WINTER).toContain(real);
  const xml = WINTER.replace(
    real,
    `Wed: ${wed} Thu: ${thu} Fri: 3 Sat: 3 Sun: 2`,
  );
  const result = await pollAirQuality(
    db,
    vi.fn(async () => new Response(xml)),
    10,
  );
  expect(result).toEqual({ ok: true, points: 20 });
}

let nextUser = 1;

/** A user with one postcode about 1 km from Southampton Airport's forecast point. */
async function subscribe(
  quiet?: [string, string],
): Promise<{ chat: string; id: string }> {
  const chat = `aq-${nextUser++}`;
  const user = await db.query<{ id: string }>(
    `INSERT INTO users (channel, channel_user_id, quiet_hours_start, quiet_hours_end)
     VALUES ('telegram', $1, $2, $3) RETURNING id`,
    [chat, quiet?.[0] ?? null, quiet?.[1] ?? null],
  );
  const sub = await db.query<{ id: string }>(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district, country)
     VALUES ($1, 'SO18 2NL', 'Home', ST_MakePoint(-1.36, 50.96)::geography, 'SO18', 'England')
     RETURNING id`,
    [user.rows[0]!.id],
  );
  return { chat, id: sub.rows[0]!.id };
}

async function notify(now = NOON) {
  const sent: { to: string; text: string }[] = [];
  const channel: Channel = {
    name: "test",
    async send(to, text) {
      sent.push({ to, text });
    },
  };
  const result = await notifyAirQuality(db, {
    channels: { telegram: channel },
    now,
  });
  return { ...result, sent };
}

describe("notifyAirQuality", () => {
  it("says nothing on clean-air days", async () => {
    await forecast(3, 3);
    await subscribe();
    expect((await notify()).sent).toEqual([]);
  });

  it("sends a High forecast once, with both days", async () => {
    await forecast(4, 7);
    const { chat } = await subscribe();

    const { sent } = await notify();

    expect(sent).toEqual([
      {
        to: chat,
        text: [
          "<b>💨 High air pollution: Home</b>",
          "SO18 2NL · today 4/10 (Moderate), tomorrow 7/10 (High)",
          "",
          "<blockquote><b>What to do</b>",
          "• Try to cut your exposure to air pollution, especially if you have symptoms",
          "• Lung or heart condition, or older? Adapt physically demanding activities outdoors and follow your plan, e.g. an asthma action plan",
          "• New or worse symptoms, or not better after a week? Speak to your doctor or nurse",
          '<a href="https://www.gov.uk/government/publications/health-effects-of-air-pollution/health-advice-for-the-daily-air-quality-index-daqi">Defra advice</a></blockquote>',
          "",
          "<i>Defra UK-AIR forecast for Southampton Airport</i>",
        ].join("\n"),
      },
    ]);
    expect((await notify()).sent).toEqual([]);
  });

  it("follows the level up, down and back to normal", async () => {
    await subscribe();
    await forecast(7, 7);
    await notify();

    await forecast(7, 10);
    expect((await notify()).sent[0]!.text).toMatch(
      /^<b>🔺 Air pollution raised to Very High: Home<\/b>/,
    );
    await forecast(8, 8);
    expect((await notify()).sent[0]!.text).toMatch(
      /^<b>🔻 Air pollution lowered to High: Home<\/b>/,
    );
    await forecast(5, 3);
    expect((await notify()).sent[0]!.text).toBe(
      [
        "<b>✅ Air quality improving: Home</b>",
        "SO18 2NL · today 5/10 (Moderate), tomorrow 3/10 (Low)",
        "Air pollution is forecast back to Moderate.",
        "",
        "<i>Defra UK-AIR forecast for Southampton Airport</i>",
      ].join("\n"),
    );
    expect((await notify()).sent).toEqual([]);
  });

  it("only says it improved to people who were told it was bad", async () => {
    await forecast(7, 7);
    await notify(); // nobody subscribed yet
    await subscribe();
    await forecast(3, 3);
    expect((await notify()).sent).toEqual([]);
  });

  it("holds messages in quiet hours and sends them afterwards", async () => {
    await forecast(8, 8);
    await subscribe(["22:00", "07:00"]);

    expect(await notify(new Date("2026-12-16T06:30:00Z"))).toMatchObject({
      sent: [],
      held: 1,
    });
    expect((await notify(new Date("2026-12-16T07:30:00Z"))).sent).toHaveLength(
      1,
    );
  });

  it("ignores a forecast more than two days old", async () => {
    await forecast(9, 9);
    await subscribe();
    expect((await notify(new Date("2026-12-18T12:00:00Z"))).sent).toEqual([]);
  });
});

describe("pollAirQuality", () => {
  it("keeps the last forecast when the feed fails, and records the failure", async () => {
    await forecast(3, 3);

    const result = await pollAirQuality(
      db,
      vi.fn(async () => new Response("", { status: 503 })),
      10,
    );

    expect(result).toEqual({
      ok: false,
      error: "DEFRA air quality failed with HTTP 503",
    });
    expect((await db.query("SELECT 1 FROM aq_points")).rowCount).toBe(20);
    const health = await db.query(
      "SELECT consecutive_failures FROM feed_health WHERE source = 'defra_aq'",
    );
    expect(health.rows[0]).toEqual({ consecutive_failures: 1 });
  });
});

describe("the postcode card", () => {
  it("names the forecast point and today's level", async () => {
    await forecast(3, 3);
    const { id } = await subscribe();

    expect(airCardLine(await airQualityFor(db, id, NOON))).toBe(
      "💨 Air pollution today: Low (3 out of 10). Forecast for Southampton Airport, 1 km away. I'll tell you if it's forecast to be High.",
    );
  });

  it("shows today's level, not tomorrow's, and none from a stale forecast", async () => {
    await forecast(2, 8);
    const { id } = await subscribe();

    expect((await airQualityFor(db, id, NOON))?.today).toMatchObject({
      index: 2,
      band: "low",
    });
    // Next day: Thursday's 8 is now today.
    expect(
      (await airQualityFor(db, id, new Date("2026-12-17T12:00:00Z")))?.today,
    ).toMatchObject({ index: 8, band: "high" });
    expect(
      airCardLine(
        await airQualityFor(db, id, new Date("2026-12-19T12:00:00Z")),
      ),
    ).toMatch(/no forecast yet/);
  });

  it("says when there is no forecast yet", async () => {
    const { id } = await subscribe();
    expect(airCardLine(await airQualityFor(db, id, NOON))).toMatch(
      /no forecast yet/,
    );
  });
});

describe("decide", () => {
  it("covers every case", () => {
    expect(decide(null, "low")).toBeNull();
    expect(decide(null, "moderate")).toBeNull();
    expect(decide(null, "high")).toEqual({ change: "new", told: "high" });
    expect(decide(null, "very_high")).toEqual({
      change: "new",
      told: "very_high",
    });
    expect(decide("high", "high")).toBeNull();
    expect(decide("high", "very_high")).toEqual({
      change: "raised",
      told: "very_high",
    });
    expect(decide("very_high", "high")).toEqual({
      change: "lowered",
      told: "high",
    });
    expect(decide("very_high", "moderate")).toEqual({
      change: "improving",
      told: null,
    });
  });
});

describe("placeName", () => {
  it("turns feed names into place names", () => {
    expect(placeName("WESTBURY (SHROPSHIRE)")).toBe("Westbury (Shropshire)");
    expect(placeName("EDINBURGH CENTRAL YOUTH HOSTEL")).toBe(
      "Edinburgh Central Youth Hostel",
    );
  });
});
