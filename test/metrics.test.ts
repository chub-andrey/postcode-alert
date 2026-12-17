import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Channel } from "../src/channels/channel.js";
import { RecipientGoneError } from "../src/channels/channel.js";
import { FEEDS } from "../src/feeds.js";
import { recordFailure, recordSuccess } from "../src/ingest/feed-health.js";
import { weeklyMetricsReport } from "../src/maintainer/weekly.js";
import { metricsMessage } from "../src/messages/maintainer.js";
import { type Metrics, ukDate, weekMetrics } from "../src/metrics.js";
import { sendTo } from "../src/notify/send.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("metrics");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query(
    "TRUNCATE users, sent_messages, feed_poll_days, maintenance_runs CASCADE",
  );
});

// Thursday 17 Dec 2026, 10:00 UK: the week counted is Thu 10 – Wed 16 Dec.
const NOW = new Date("2026-12-17T10:00:00Z");

async function person(
  joined: string,
  postcodes: [string, string | null][],
  blocked = false,
): Promise<string> {
  const user = await db.query<{ id: string }>(
    `INSERT INTO users (channel, channel_user_id, created_at, blocked_at)
     VALUES ('telegram', $1, $2, $3) RETURNING id`,
    [`chat-${Math.random()}`, joined, blocked ? joined : null],
  );
  for (const [i, [postcode, country]] of postcodes.entries()) {
    await db.query(
      `INSERT INTO subscriptions (user_id, postcode, label, location, district, country)
       VALUES ($1, $2, $3, ST_MakePoint(-0.14, 51.5)::geography, split_part($2, ' ', 1), $4)`,
      [user.rows[0]!.id, postcode, `Place ${i}`, country],
    );
  }
  return user.rows[0]!.id;
}

async function sent(kind: string, at: string, channel = "telegram") {
  await db.query(
    "INSERT INTO sent_messages (kind, channel, sent_at) VALUES ($1, $2, $3)",
    [kind, channel, at],
  );
}

async function polls(source: string, day: string, ok: number, failed = 0) {
  await db.query(
    "INSERT INTO feed_poll_days (source, day, ok, failed) VALUES ($1, $2, $3, $4)",
    [source, day, ok, failed],
  );
}

describe("counting", () => {
  it("counts each poll of a feed for today, worked or failed", async () => {
    await recordSuccess(db, "ea_flood");
    await recordSuccess(db, "ea_flood");
    await recordFailure(db, "ea_flood", new Error("HTTP 503"));
    const rows = await db.query(
      "SELECT source, day::text, ok, failed FROM feed_poll_days",
    );
    expect(rows.rows).toEqual([
      { source: "ea_flood", day: ukDate(new Date()), ok: 2, failed: 1 },
    ]);
  });

  it("counts a message only when it was sent, with no link to the person", async () => {
    const channel: Channel = {
      name: "test",
      async send(to) {
        if (to === "gone") throw new RecipientGoneError("blocked");
      },
    };
    const channels = { telegram: channel };
    await sendTo(
      db,
      channels,
      { channel: "telegram", channel_user_id: "1" },
      "cold_health",
      "Cold",
    );
    await sendTo(
      db,
      channels,
      { channel: "telegram", channel_user_id: "gone" },
      "flood",
      "Flood",
    );
    await sendTo(
      db,
      channels,
      { channel: "whatsapp", channel_user_id: "1" },
      "flood",
      "No such channel",
    );
    const rows = await db.query("SELECT * FROM sent_messages");
    expect(rows.rows.map(({ kind, channel }) => ({ kind, channel }))).toEqual([
      { kind: "cold_health", channel: "telegram" },
    ]);
    expect(Object.keys(rows.rows[0]!).sort()).toEqual([
      "channel",
      "kind",
      "sent_at",
    ]);
  });
});

describe("weekMetrics", () => {
  it("counts the 7 whole UK days before today", async () => {
    await person("2026-11-01T12:00:00Z", [
      ["SW1A 1AA", "England"],
      ["CF10 1AA", "Wales"],
    ]);
    // Joined at 00:30 UK on Thursday 10 Dec: inside the week.
    await person("2026-12-10T00:30:00Z", [["LS1 3EX", "England"]]);
    // Joined today: next week's number.
    await person("2026-12-17T08:00:00Z", [["EH1 1YZ", "Scotland"]]);
    await person(
      "2026-12-12T08:00:00Z",
      [["BT1 5GS", "Northern Ireland"]],
      true,
    );
    await person("2026-12-12T08:00:00Z", []);

    await sent("flood", "2026-12-09T23:59:00Z"); // Wed 9 Dec: the week before
    await sent("flood", "2026-12-10T00:01:00Z");
    await sent("flood", "2026-12-12T07:00:00Z");
    await sent("power_cut", "2026-12-16T23:59:00Z");
    await sent("flood", "2026-12-17T00:01:00Z"); // today

    for (let d = 10; d <= 16; d++) await polls("ea_flood", `2026-12-${d}`, 288);
    await polls("ukpn", "2026-12-14", 280, 8);
    await polls("ukpn", "2026-12-09", 0, 288); // the week before

    const m = await weekMetrics(db, NOW);
    expect(m).toMatchObject({
      from: "2026-12-10",
      to: "2026-12-16",
      days: 7,
      countingSince: "2026-12-09",
      // Active: has a postcode and has not blocked the bot.
      users: { active: 3, joined: 3, blocked: 1 },
      postcodes: {
        total: 4,
        byCountry: [
          { country: "England", count: 2 },
          { country: "Scotland", count: 1 },
          { country: "Wales", count: 1 },
        ],
      },
      sent: [
        { kind: "flood", channel: "telegram", count: 2 },
        { kind: "power_cut", channel: "telegram", count: 1 },
      ],
      rounds: { made: 2016, expected: 2016 },
    });
    expect(m.feeds).toHaveLength(FEEDS.length);
    expect(m.feeds.find((f) => f.name.startsWith("UK Power Networks"))).toEqual(
      expect.objectContaining({ ok: 280, failed: 8 }),
    );
  });
});

describe("before a whole week is counted", () => {
  it("leaves out the days before counting began, and its first partial day", async () => {
    await polls("ea_flood", "2026-12-17", 100);
    const first = await weekMetrics(db, NOW);
    expect(first).toMatchObject({ days: 0, countingSince: "2026-12-17" });
    const text = metricsMessage(first);
    expect(text).toContain("Counting started Thu 17 Dec.");
    expect(text).not.toMatch(/⚠️|Bot running|polls worked/);

    await polls("ea_flood", "2026-12-18", 288);
    await polls("ea_flood", "2026-12-19", 144);
    const saturday = new Date("2026-12-20T10:00:00Z");
    const two = await weekMetrics(db, saturday);
    expect(two).toMatchObject({
      from: "2026-12-18",
      to: "2026-12-19",
      days: 2,
      rounds: { made: 432, expected: 576 },
    });
    expect(metricsMessage(two)).toContain(
      "<b>📊 Week of Fri 18 Dec – Sat 19 Dec (2 days: counting started Thu 17 Dec)</b>",
    );
  });

  it("tells a stopped bot from a broken feed", () => {
    const off = metricsMessage({
      from: "2026-12-10",
      to: "2026-12-16",
      days: 7,
      countingSince: "2026-12-01",
      users: { active: 1, joined: 0, blocked: 0 },
      activity: { people: 0, actions: [] },
      postcodes: { total: 1, byCountry: [{ country: "England", count: 1 }] },
      sent: [],
      feeds: [{ name: "UK Power Networks", ok: 0, failed: 0 }],
      rounds: { made: 0, expected: 2016 },
    });
    expect(off).toContain(
      "🤖 Bot running: not at all in these days, so nothing was checked.",
    );
    expect(off).not.toContain("⚠️");
    expect(off).not.toContain("Other 0 feeds");
  });
});

describe("metricsMessage", () => {
  const base: Metrics = {
    from: "2026-12-10",
    to: "2026-12-16",
    days: 7,
    countingSince: "2026-11-30",
    users: { active: 5, joined: 2, blocked: 1 },
    activity: {
      people: 3,
      actions: [
        { action: "status", count: 9 },
        { action: "postcode_added", count: 1 },
      ],
    },
    postcodes: {
      total: 7,
      byCountry: [
        { country: "England", count: 6 },
        { country: "Wales", count: 1 },
      ],
    },
    sent: [
      { kind: "flood", channel: "telegram", count: 4 },
      { kind: "power_cut", channel: "telegram", count: 3 },
      { kind: "flood", channel: "whatsapp", count: 1 },
    ],
    feeds: [
      { name: "Environment Agency flood warnings", ok: 2000, failed: 0 },
      { name: "UK Power Networks", ok: 1990, failed: 26 },
      { name: "Northern Powergrid", ok: 0, failed: 0 },
      { name: "DEFRA air quality", ok: 168, failed: 0 },
    ],
    rounds: { made: 2000, expected: 2016 },
  };

  it("says 'The other feed' for one, not 'Other 1 feeds'", () => {
    const text = metricsMessage({
      ...base,
      feeds: [
        { name: "UK Power Networks", ok: 10, failed: 1 },
        { name: "Environment Agency flood warnings", ok: 11, failed: 0 },
      ],
    });
    expect(text).toContain("✅ The other feed: every poll worked");
    expect(text).not.toMatch(/1 feeds/);
  });

  it("never says 'Other 0 feeds'", () => {
    expect(
      metricsMessage({
        ...base,
        feeds: [{ name: "UK Power Networks", ok: 10, failed: 1 }],
      }),
    ).not.toMatch(/Other 0|All 0/);
  });

  it("gives the numbers, and names only the feeds that had trouble", () => {
    expect(metricsMessage(base)).toBe(
      [
        "<b>📊 Week of Thu 10 Dec – Wed 16 Dec</b>",
        "",
        "👥 <b>5</b> receiving alerts · <b>+2</b> joined · 1 blocked in all",
        "📍 <b>7</b> postcodes: England 6, Wales 1",
        "🙋 <b>3</b> people used the bot: opened /status 9 times, added a postcode 1 time",
        "✉️ <b>8</b> messages: floods 5, power cuts 3. By channel: telegram 7, whatsapp 1",
        "",
        "🤖 Bot ran <b>99.2%</b> of the time (2000 of 2016 rounds), off about 1 h (the bot stopped, or the computer slept). Feeds are judged only while it ran.",
        "⚠️ UK Power Networks: 98.7% of polls worked (26 of 2016 failed)",
        "⚠️ Northern Powergrid: not polled, though the bot ran",
        "✅ The other 2 feeds: every poll worked",
        "",
        "<i>Not counting you.</i>",
      ].join("\n"),
    );
  });

  it("says so when nothing was sent and every feed worked", () => {
    const quiet = metricsMessage({
      ...base,
      sent: [],
      feeds: base.feeds.slice(0, 1),
      rounds: { made: 2100, expected: 2016 },
    });
    expect(quiet).toContain("✉️ <b>0</b> messages\n");
    expect(quiet).toContain("<b>100%</b> of the time (2016 of 2016 rounds)\n");
    expect(quiet).toContain("✅ The feed: every poll worked");
    expect(quiet).not.toContain("By channel");
  });
});

describe("weeklyMetricsReport", () => {
  it("sends at once the first time, then once a week", async () => {
    const got: string[] = [];
    const send = async (text: string) => {
      got.push(text);
    };
    expect(await weeklyMetricsReport(db, send, NOW)).toBe("sent");
    // Nothing counted yet: no numbers, and no outage either.
    expect(got[0]).toContain("Counting has not started yet");
    await polls("ea_flood", "2026-12-17", 100);
    const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
    expect(await weeklyMetricsReport(db, send, later(6))).toBe("not_due");
    expect(await weeklyMetricsReport(db, send, later(7))).toBe("sent");
    expect(got[1]).toMatch(
      /^<b>📊 Week of Fri 18 Dec – Wed 23 Dec \(6 days: counting started Thu 17 Dec\)<\/b>/,
    );
  });

  it("tries again next round when the message did not go", async () => {
    const failing = async () => {
      throw new Error("Telegram down");
    };
    expect(await weeklyMetricsReport(db, failing, NOW)).toBe("failed");
    expect(await weeklyMetricsReport(db, async () => {}, NOW)).toBe("sent");
  });
});
