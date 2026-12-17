import { readFileSync } from "node:fs";
import sharp from "sharp";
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
import { type Channel, RecipientGoneError } from "../src/channels/channel.js";
import type { NormalisedEvent } from "../src/events.js";
import { saveFloodArea } from "../src/flood-relevance.js";
import type { AreaGeometry } from "../src/ingest/ea-flood-areas.js";
import { syncEvents } from "../src/ingest/sync-events.js";
import { inQuietHours, notifyFloods } from "../src/notify/flood.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("notify_flood");
});

afterAll(async () => {
  await db?.end();
});

function fixtureText(name: string): string {
  return readFileSync(
    new URL(`./fixtures/ea-flood/${name}`, import.meta.url),
    "utf8",
  );
}

function polygon(id: string): AreaGeometry {
  return (
    JSON.parse(fixtureText(`flood-area-${id}-polygon.json`)) as {
      features: { geometry: AreaGeometry }[];
    }
  ).features[0]!.geometry;
}

// Real outlines: SW1A 1AA is 27 m from both of these.
const WARNING_AREA = "063FWT23WestminC";
const ALERT_AREA = "063WAT232N";
// Noon on a winter day, UK time = UTC.
const NOON = new Date("2026-12-15T12:00:00Z");

beforeEach(async () => {
  await db.query("TRUNCATE users, events, flood_areas CASCADE");
  await saveFloodArea(
    db,
    {
      id: WARNING_AREA,
      kind: "warning",
      label: "Tidal Thames at Westminster",
      description: null,
      county: null,
    },
    polygon(WARNING_AREA),
  );
  await saveFloodArea(
    db,
    {
      id: ALERT_AREA,
      kind: "alert",
      label: "Tidal Thames (north bank)",
      description: null,
      county: null,
    },
    polygon(ALERT_AREA),
  );
});

let nextUser = 1;

/** A user with one postcode at the given point (SW1A 1AA by default). */
async function subscribe(
  options: {
    label?: string;
    lat?: number;
    lon?: number;
    floodStatus?: string;
    quiet?: [string, string];
  } = {},
): Promise<string> {
  const chatId = `chat-${nextUser++}`;
  const user = await db.query<{ id: string }>(
    `INSERT INTO users (channel, channel_user_id, quiet_hours_start, quiet_hours_end)
     VALUES ('telegram', $1, $2, $3) RETURNING id`,
    [chatId, options.quiet?.[0] ?? null, options.quiet?.[1] ?? null],
  );
  await db.query(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district, country, flood_status)
     VALUES ($1, 'SW1A 1AA', $2, ST_MakePoint($3, $4)::geography, 'SW1A', 'England', $5)`,
    [
      user.rows[0]!.id,
      options.label ?? "Home",
      options.lon ?? -0.141563,
      options.lat ?? 51.50101,
      options.floodStatus ?? "in_warning_area",
    ],
  );
  return chatId;
}

function warning(
  sourceId: string,
  severity: string,
  details = "Tide levels are expected to be high.\nFlooding of property is expected.\nAvoid the riverside.",
): NormalisedEvent {
  return {
    source: "ea_flood",
    sourceId,
    type: "flood",
    severity: severity === "ended" ? "no_longer_in_force" : severity,
    status: severity === "ended" ? "ended" : "active",
    title: "Flood warning",
    details,
    validFrom: null,
    raw: {},
  };
}

/** A channel that records messages, optionally failing. */
function inbox(fail = false) {
  const sent: { to: string; text: string }[] = [];
  const channel: Channel = {
    name: "test",
    async send(to, text) {
      if (fail) throw new Error("network down");
      sent.push({ to, text });
    },
  };
  return { sent, channels: { telegram: channel } };
}

const noFetch = vi.fn(async () => {
  throw new Error("no network in this test");
});

async function notify(box = inbox(), now = NOON) {
  const result = await notifyFloods(db, {
    channels: box.channels,
    now,
    fetchFn: noFetch,
  });
  return { ...result, sent: box.sent };
}

describe("notifyFloods", () => {
  it("sends a new warning to postcodes near the area, and only to them", async () => {
    const home = await subscribe();
    await subscribe({ lat: 53.4808, lon: -2.2426 }); // Manchester: far away
    await subscribe({ floodStatus: "unavailable" }); // outside England
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);

    const { sent } = await notify();

    expect(sent.map((m) => m.to)).toEqual([home]);
    expect(sent[0]!.text).toBe(
      [
        "<b>🚨 Flood Warning: Home</b>",
        "SW1A 1AA · Tidal Thames at Westminster",
        "Flooding is expected. Immediate action required.",
        "",
        "<blockquote>Tide levels are expected to be high.",
        "Flooding of property is expected.",
        "Avoid the riverside.</blockquote>",
        "",
        '📞 Floodline <b>0345 988 1188</b> · <a href="https://check-for-flooding.service.gov.uk/target-area/063FWT23WestminC">🗺 Full warning and map</a>',
        "",
        "<blockquote><b>What to do now</b>",
        "• Move your family, pets and important items upstairs or to higher ground",
        "• Turn off gas, electricity and water if it's safe. Don't touch an electrical switch if you're standing in water",
        "• Use flood protection (barriers, air brick covers) if you have it",
        "• Don't drive through flood water",
        "• Follow advice from your council and the emergency services: you may be asked to leave",
        '<a href="https://www.gov.uk/help-during-flood">More on GOV.UK</a></blockquote>',
        "",
        "<i>Source: Environment Agency</i>",
      ].join("\n"),
    );
  });

  it("gives advice for new and raised levels, the link alone otherwise, and After a flood on removal", async () => {
    await subscribe();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_alert")]);
    const alert = await notify();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    const raised = await notify();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_alert")]);
    const lowered = await notify();
    await syncEvents(db, "ea_flood", [
      warning(WARNING_AREA, "severe_flood_warning"),
    ]);
    const severe = await notify();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "ended")]);
    const removed = await notify();

    expect(alert.sent[0]!.text).toContain(
      "<b>What to do now</b>\n• Be ready to follow your flood plan",
    );
    expect(raised.sent[0]!.text).toContain(
      "• Move your family, pets and important items upstairs",
    );
    expect(lowered.sent[0]!.text).not.toContain("What to do now");
    expect(lowered.sent[0]!.text).toContain(
      'ℹ️ <a href="https://www.gov.uk/help-during-flood">What to do in a flood</a>',
    );
    expect(severe.sent[0]!.text).toContain(
      "<b>Severe flooding. Danger to life.</b> Call 999 if anyone is in immediate danger.",
    );
    expect(severe.sent[0]!.text).toContain(
      "<b>What to do now</b>\n• Call 999 if you or someone else is in immediate danger",
    );
    expect(removed.sent[0]!.text).toContain(
      "<b>Before you go back</b>\n• Check with the emergency services that it's safe to return",
    );
    expect(removed.sent[0]!.text).not.toContain("ℹ️ What to do in a flood");
  });

  it("does not crash on a warning it cannot read: counts it as failed and retries", async () => {
    const home = await subscribe();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    await db.query("UPDATE events SET severity = 'purple'");

    expect(await notify()).toMatchObject({ failed: 1, sent: [] });

    await db.query("UPDATE events SET severity = 'flood_warning'");
    expect((await notify()).sent.map((m) => m.to)).toEqual([home]);
  });

  describe("map after the alert", () => {
    const tile = sharp({
      create: {
        width: 256,
        height: 256,
        channels: 3,
        background: { r: 200, g: 200, b: 200 },
      },
    })
      .png()
      .toBuffer();
    const tiles = async () => tile;

    function withImages() {
      const log: string[] = [];
      const channel: Channel = {
        name: "test",
        async send(_to, text) {
          log.push(`text: ${text.split("\n")[0]}`);
        },
        async sendImage(_to, png, caption) {
          expect(png.subarray(1, 4).toString()).toBe("PNG");
          log.push(`image: ${caption}`);
        },
      };
      return { log, channels: { telegram: channel } };
    }

    it("sends a map of the area after a new alert, not when it ends", async () => {
      await subscribe();
      const box = withImages();
      const run = (now = NOON) =>
        notifyFloods(db, {
          channels: box.channels,
          now,
          fetchFn: noFetch,
          tiles,
        });

      await syncEvents(db, "ea_flood", [
        warning(WARNING_AREA, "flood_warning"),
      ]);
      await run();
      expect(box.log).toEqual([
        expect.stringMatching(/^text: /),
        "image: 🗺 <b>Flood Warning area:</b> Tidal Thames at Westminster (shaded). 📍 Home · SW1A 1AA.",
      ]);

      box.log.length = 0;
      await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "ended")]);
      await run();
      expect(box.log).toEqual([expect.stringMatching(/^text: /)]);
    });

    it("pins the home's spot once it is set", async () => {
      await subscribe();
      await db.query(
        "UPDATE subscriptions SET home_location = ST_MakePoint(-0.1405, 51.5005)::geography",
      );
      const box = withImages();
      await syncEvents(db, "ea_flood", [
        warning(WARNING_AREA, "flood_warning"),
      ]);
      await notifyFloods(db, {
        channels: box.channels,
        now: NOON,
        fetchFn: noFetch,
        tiles,
      });
      expect(box.log[1]).toBe(
        "image: 🗺 <b>Flood Warning area:</b> Tidal Thames at Westminster (shaded). 📍 your home (Home).",
      );
    });

    it("still sends the alert, and counts it sent, when the map cannot be drawn", async () => {
      await subscribe();
      const box = withImages();
      await syncEvents(db, "ea_flood", [
        warning(WARNING_AREA, "flood_warning"),
      ]);
      const result = await notifyFloods(db, {
        channels: box.channels,
        now: NOON,
        fetchFn: noFetch,
        tiles: async () => {
          throw new Error("tile server down");
        },
      });
      expect(result).toMatchObject({ sent: 1, failed: 0 });
      expect(box.log).toEqual([expect.stringMatching(/^text: /)]);
    });
  });

  it("puts the What help can I get? button under the alert", async () => {
    await subscribe();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    const buttons: unknown[] = [];
    const channel: Channel = {
      name: "test",
      async send(_to, _text, b) {
        buttons.push(b);
      },
    };
    await notifyFloods(db, {
      channels: { telegram: channel },
      now: NOON,
      fetchFn: noFetch,
    });
    // SW1A 1AA is 27 m from the area's edge, so it also gets the home spot question.
    expect(buttons).toEqual([
      [
        [{ text: "What help can I get?", data: "help" }],
        [
          {
            text: "Is this my house?",
            data: expect.stringMatching(/^home:\d+$/),
          },
        ],
      ],
    ]);
  });

  it("adds the local radio station to a Severe Flood Warning only", async () => {
    await subscribe();
    await db.query("UPDATE subscriptions SET region = 'London'");
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    const warned = await notify();
    await syncEvents(db, "ea_flood", [
      warning(WARNING_AREA, "severe_flood_warning"),
    ]);
    const severe = await notify();

    expect(warned.sent[0]!.text).not.toMatch(/📻/);
    expect(severe.sent[0]!.text).toMatch(
      /\n\n📻 No internet or power: <b>BBC Radio London 94\.9 FM<\/b>\n\n<i>Source: Environment Agency<\/i>$/,
    );
  });

  it("never sends the same version twice, and stays quiet on text-only edits", async () => {
    await subscribe();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    await notify();

    expect((await notify()).sent).toEqual([]);
    await syncEvents(db, "ea_flood", [
      warning(WARNING_AREA, "flood_warning", "New wording."),
    ]);
    expect((await notify()).sent).toEqual([]);
  });

  it("says when a warning is raised or lowered", async () => {
    await subscribe();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_alert")]);
    await notify();

    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    expect((await notify()).sent[0]!.text).toMatch(
      /^<b>🔺 Raised to Flood Warning: Home<\/b>/,
    );

    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_alert")]);
    expect((await notify()).sent[0]!.text).toMatch(
      /^<b>🔻 Lowered to Flood Alert: Home<\/b>/,
    );
  });

  it("tells people a warning was removed, but only if they were told about it", async () => {
    const told = await subscribe();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    await notify();
    await subscribe({ label: "Work" }); // joins while it is in force, so is told too
    await notify();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "ended")]);
    const late = await subscribe({ label: "Mum" }); // joins after it ended

    const { sent } = await notify();

    expect(sent.map((m) => m.to)).not.toContain(late);
    expect(sent.map((m) => m.to)).toContain(told);
    expect(sent[0]!.text).toMatch(
      /^<b>✅ Flood Warning removed: Home<\/b>\nSW1A 1AA · Tidal Thames at Westminster\nNo longer in force\. Check it's safe before going back\./,
    );
  });

  it("gives a new subscriber the warnings already in force", async () => {
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_alert")]);
    await notify();
    const newcomer = await subscribe();

    expect((await notify()).sent.map((m) => m.to)).toEqual([newcomer]);
  });

  it("groups changes in several areas into one message per postcode", async () => {
    await subscribe();
    await syncEvents(db, "ea_flood", [
      warning(WARNING_AREA, "flood_warning"),
      warning(ALERT_AREA, "flood_alert"),
    ]);

    const { sent } = await notify();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toMatch(
      /^<b>🌊 Floods: Home<\/b>\nSW1A 1AA\n\n<b>🚨 Flood Warning<\/b>\n/,
    );
    expect(sent[0]!.text).toContain(
      "\n\n<b>⚠️ Flood Alert</b>\nTidal Thames (north bank)",
    );
    expect(sent[0]!.text.match(/Source: Environment Agency/g)).toHaveLength(1);
  });

  it("holds messages in quiet hours and sends them afterwards", async () => {
    await subscribe({ quiet: ["22:00", "07:00"] });
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    const night = new Date("2026-12-15T23:30:00Z");

    expect(await notify(inbox(), night)).toMatchObject({ sent: [], held: 1 });
    expect(
      (await notify(inbox(), new Date("2026-12-16T07:05:00Z"))).sent,
    ).toHaveLength(1);
  });

  it("lets a Severe Flood Warning through quiet hours", async () => {
    await subscribe({ quiet: ["22:00", "07:00"] });
    await syncEvents(db, "ea_flood", [
      warning(WARNING_AREA, "severe_flood_warning"),
    ]);

    const { sent } = await notify(inbox(), new Date("2026-12-15T23:30:00Z"));

    expect(sent[0]!.text).toMatch(/^<b>🆘 Severe Flood Warning: Home<\/b>/);
  });

  it("lets a Severe Flood Warning through quiet hours with the other changes for that postcode", async () => {
    await subscribe({ quiet: ["22:00", "07:00"] });
    await syncEvents(db, "ea_flood", [
      warning(WARNING_AREA, "severe_flood_warning"),
      warning(ALERT_AREA, "flood_alert"),
    ]);

    const { sent } = await notify(inbox(), new Date("2026-12-15T23:30:00Z"));

    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("🆘 Severe Flood Warning");
    expect(sent[0]!.text).toContain("⚠️ Flood Alert");
  });

  it("holds the news that a Severe Flood Warning was removed until quiet hours end", async () => {
    await subscribe({ quiet: ["22:00", "07:00"] });
    await syncEvents(db, "ea_flood", [
      warning(WARNING_AREA, "severe_flood_warning"),
    ]);
    await notify();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "ended")]);

    const night = await notify(inbox(), new Date("2026-12-15T23:30:00Z"));
    expect(night).toMatchObject({ sent: [], held: 1 });
    const morning = await notify(inbox(), new Date("2026-12-16T07:00:00Z"));
    expect(morning.sent).toHaveLength(1);
  });

  it("retries a message whose send failed", async () => {
    await subscribe();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await notify(inbox(true))).toMatchObject({ failed: 1 });
    expect((await notify()).sent).toHaveLength(1);
  });

  it("does not repeat a level the person already has (raised and lowered while held)", async () => {
    await subscribe({ quiet: ["22:00", "07:00"] });
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_alert")]);
    await notify();
    const night = new Date("2026-12-15T23:30:00Z");
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    await notify(inbox(), night);
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_alert")]);

    expect((await notify()).sent).toEqual([]);
  });

  it("fetches the outline of a flood area it has not seen", async () => {
    await subscribe();
    await db.query("DELETE FROM flood_areas WHERE id = $1", [WARNING_AREA]);
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    const fetchFn = vi.fn(
      async (url: string | URL | Request) =>
        new Response(
          fixtureText(
            url.toString().endsWith("/polygon")
              ? `flood-area-${WARNING_AREA}-polygon.json`
              : `flood-area-${WARNING_AREA}.json`,
          ),
        ),
    );
    const box = inbox();

    await notifyFloods(db, { channels: box.channels, now: NOON, fetchFn });

    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]!.text).toContain("Tidal Thames at Westminster");
  });
});

describe("notifyFloods with people who left", () => {
  it("marks a person who blocked the bot and keeps sending to others", async () => {
    const gone = await subscribe();
    const stays = await subscribe();
    await syncEvents(db, "ea_flood", [warning(WARNING_AREA, "flood_warning")]);
    const sent: string[] = [];
    const channel: Channel = {
      name: "test",
      async send(to) {
        if (to === gone) throw new RecipientGoneError("blocked");
        sent.push(to);
      },
    };

    await notifyFloods(db, {
      channels: { telegram: channel },
      now: NOON,
      fetchFn: noFetch,
    });

    expect(sent).toEqual([stays]);
    const blocked = await db.query(
      "SELECT 1 FROM users WHERE channel_user_id = $1 AND blocked_at IS NOT NULL",
      [gone],
    );
    expect(blocked.rowCount).toBe(1);
    // Not tried again on the next run.
    expect((await notify()).sent).toEqual([]);
  });
});

describe("inQuietHours", () => {
  // [start, end, now (UTC), quiet?]. UK time: GMT in winter, BST (UTC+1) in summer.
  it.each([
    ["22:00:00", "07:00:00", "2026-12-15T21:59:00Z", false], // a minute before
    ["22:00:00", "07:00:00", "2026-12-15T22:00:00Z", true], // at the start
    ["22:00:00", "07:00:00", "2026-12-15T23:30:00Z", true],
    ["22:00:00", "07:00:00", "2026-12-16T00:00:00Z", true], // midnight
    ["22:00:00", "07:00:00", "2026-12-16T06:59:00Z", true], // a minute before the end
    ["22:00:00", "07:00:00", "2026-12-15T07:00:00Z", false], // at the end
    ["22:00:00", "07:00:00", "2026-12-15T12:00:00Z", false],
    ["22:00:00", "07:00:00", "2026-07-01T21:30:00Z", true], // 22:30 BST
    ["22:00:00", "07:00:00", "2026-07-01T06:30:00Z", false], // 07:30 BST
    ["22:00:00", "07:00:00", "2027-03-28T05:59:00Z", true], // clocks went forward: 06:59 BST
    ["22:00:00", "07:00:00", "2027-03-28T06:00:00Z", false], // 07:00 BST
    ["22:00:00", "07:00:00", "2026-10-25T06:59:00Z", true], // clocks went back: 06:59 GMT
    ["22:00:00", "07:00:00", "2026-10-25T07:00:00Z", false],
    ["13:00:00", "14:00:00", "2026-12-15T12:59:00Z", false], // same-day window
    ["13:00:00", "14:00:00", "2026-12-15T13:00:00Z", true],
    ["13:00:00", "14:00:00", "2026-12-15T13:30:00Z", true],
    ["13:00:00", "14:00:00", "2026-12-15T14:00:00Z", false],
    ["13:00:00", "14:00:00", "2026-12-15T23:30:00Z", false],
  ] as const)("%s–%s at %s: %s", (start, end, now, quiet) => {
    expect(inQuietHours(start, end, new Date(now))).toBe(quiet);
  });

  it("is never quiet without both times", () => {
    expect(inQuietHours(null, null, NOON)).toBe(false);
    expect(inQuietHours("00:00:00", null, NOON)).toBe(false);
    expect(inQuietHours(null, "23:59:00", NOON)).toBe(false);
  });
});
