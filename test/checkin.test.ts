import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Channel } from "../src/channels/channel.js";
import { FEEDS } from "../src/feeds.js";
import { recordFailure, recordSuccess } from "../src/ingest/feed-health.js";
import { notifyCheckIns } from "../src/notify/checkin.js";
import { sendTo } from "../src/notify/send.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("checkin");
});

afterAll(async () => {
  await db?.end();
});

// 17 Dec 2026 is winter: UK time = UTC.
const NOON = new Date("2026-12-17T12:00:00Z");
const daysAgo = (d: number) => new Date(NOON.getTime() - d * 86_400_000);
/** Noon UTC, some days after the real clock: sends record the real time as last_pushed_at. */
function atNoon(daysAhead: number): Date {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  d.setUTCHours(12, 0, 0, 0);
  return d;
}

beforeEach(async () => {
  await db.query("TRUNCATE users, feed_health CASCADE");
  for (const f of FEEDS) await recordSuccess(db, f.source);
});

async function person(
  chat: string,
  joined: Date,
  postcodes: [label: string, postcode: string][],
  extra: {
    lastPushed?: Date;
    quiet?: [string, string];
    blocked?: boolean;
  } = {},
) {
  const user = await db.query<{ id: string }>(
    `INSERT INTO users (channel, channel_user_id, created_at, last_pushed_at,
                        quiet_hours_start, quiet_hours_end, blocked_at)
     VALUES ('telegram', $1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      chat,
      joined,
      extra.lastPushed ?? null,
      extra.quiet?.[0] ?? null,
      extra.quiet?.[1] ?? null,
      extra.blocked ? joined : null,
    ],
  );
  for (const [label, postcode] of postcodes) {
    await db.query(
      `INSERT INTO subscriptions (user_id, postcode, label, location, district)
       VALUES ($1, $2, $3, ST_MakePoint(0, 51.5)::geography, 'X')`,
      [user.rows[0]!.id, postcode, label],
    );
  }
}

function inbox() {
  const sent: { to: string; text: string }[] = [];
  const channel: Channel = {
    name: "test",
    async send(to, text) {
      sent.push({ to, text });
    },
  };
  return { sent, channels: { telegram: channel } };
}

describe("notifyCheckIns", () => {
  it("tells someone who has heard nothing for a month that all is quiet, once", async () => {
    await person("1", daysAgo(40), [
      ["Home", "SY10 8PG"],
      ["Work", "WR1 2NF"],
    ]);
    const box = inbox();

    expect(await notifyCheckIns(db, { ...box, now: NOON })).toEqual({
      sent: 1,
      held: 0,
      failed: 0,
    });
    expect(box.sent).toEqual([
      {
        to: "1",
        text: [
          "<b>✅ All quiet this month</b>",
          "No alerts for Home (SY10 8PG), Work (WR1 2NF).",
          "I'm still watching for floods, power cuts, severe weather and air pollution.",
          "What's happening now: /status",
        ].join("\n"),
      },
    ]);

    // Not again tomorrow, but again in a month.
    await notifyCheckIns(db, {
      ...box,
      now: atNoon(1),
    });
    expect(box.sent).toHaveLength(1);
    await notifyCheckIns(db, {
      ...box,
      now: atNoon(31),
    });
    expect(box.sent).toHaveLength(2);
  });

  it("skips people who had an alert this month, joined recently, follow nothing or blocked us", async () => {
    await person("alerted", daysAgo(90), [["Home", "SY10 8PG"]], {
      lastPushed: daysAgo(10),
    });
    await person("new", daysAgo(20), [["Home", "SY10 8PG"]]);
    await person("none", daysAgo(90), []);
    await person("gone", daysAgo(90), [["Home", "SY10 8PG"]], {
      blocked: true,
    });
    const box = inbox();

    expect(await notifyCheckIns(db, { ...box, now: NOON })).toEqual({
      sent: 0,
      held: 0,
      failed: 0,
    });
  });

  it("an alert counts as hearing from us", async () => {
    await person("1", daysAgo(90), [["Home", "SY10 8PG"]]);
    const box = inbox();
    await sendTo(
      db,
      box.channels,
      { channel: "telegram", channel_user_id: "1" },
      "flood",
      "alert",
    );

    await notifyCheckIns(db, {
      ...box,
      now: atNoon(29),
    });

    expect(box.sent.map((m) => m.text)).toEqual(["alert"]);
  });

  it("waits for the daytime and for the person's quiet hours to end", async () => {
    await person("1", daysAgo(40), [["Home", "SY10 8PG"]], {
      quiet: ["11:30", "12:30"],
    });
    const box = inbox();

    expect(
      (
        await notifyCheckIns(db, {
          ...box,
          now: new Date("2026-12-17T08:00:00Z"),
        })
      ).held,
    ).toBe(0); // before 10:00: nobody is even looked at
    expect((await notifyCheckIns(db, { ...box, now: NOON })).held).toBe(1);
    expect(
      (
        await notifyCheckIns(db, {
          ...box,
          now: new Date("2026-12-17T13:00:00Z"),
        })
      ).sent,
    ).toBe(1);
  });

  it.each([
    ["2026-12-17T09:59:00Z", 0],
    ["2026-12-17T10:00:00Z", 1],
    ["2026-12-17T18:59:00Z", 1],
    ["2026-12-17T19:00:00Z", 0],
    ["2026-07-17T08:59:00Z", 0], // 09:59 BST
    ["2026-07-17T09:00:00Z", 1], // 10:00 BST
  ] as const)(
    "at %s sends %i: only from 10:00 to 19:00 UK time",
    async (at, n) => {
      await person("1", daysAgo(400), [["Home", "SY10 8PG"]]);
      const box = inbox();
      await notifyCheckIns(db, { ...box, now: new Date(at) });
      expect(box.sent).toHaveLength(n);
    },
  );

  it("counts a failed send as failed, and tries again next time", async () => {
    await person("1", daysAgo(40), [["Home", "SY10 8PG"]]);
    const down: Channel = {
      name: "test",
      async send() {
        throw new Error("network down");
      },
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(
        await notifyCheckIns(db, { channels: { telegram: down }, now: NOON }),
      ).toEqual({ sent: 0, held: 0, failed: 1 });
    } finally {
      console.warn = warn;
    }
    const box = inbox();
    expect(await notifyCheckIns(db, { ...box, now: NOON })).toEqual({
      sent: 1,
      held: 0,
      failed: 0,
    });
  });

  it("says nothing while any feed is down or has never been polled", async () => {
    await person("1", daysAgo(40), [["Home", "SY10 8PG"]]);
    const box = inbox();

    await recordFailure(db, "nged", new Error("HTTP 503"));
    await notifyCheckIns(db, { ...box, now: NOON });
    await recordSuccess(db, "nged");
    await db.query("DELETE FROM feed_health WHERE source = 'met_office'");
    await notifyCheckIns(db, { ...box, now: NOON });
    expect(box.sent).toEqual([]);

    await recordSuccess(db, "met_office");
    await notifyCheckIns(db, { ...box, now: NOON });
    expect(box.sent).toHaveLength(1);
  });

  it("does not wait for a feed the bot does not poll, such as Met Office with no key", async () => {
    await person("1", daysAgo(40), [["Home", "SY10 8PG"]]);
    const box = inbox();
    await db.query("DELETE FROM feed_health WHERE source = 'met_office'");
    const polled = FEEDS.map((f) => f.source).filter((s) => s !== "met_office");

    await notifyCheckIns(db, { ...box, now: NOON, feeds: polled });

    expect(box.sent).toHaveLength(1);
  });
});
