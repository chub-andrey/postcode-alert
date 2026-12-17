import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordFailure, recordSuccess } from "../src/ingest/feed-health.js";
import { checkFeeds } from "../src/maintainer/feed-alerts.js";
import { feedDownMessage } from "../src/messages/maintainer.js";
import { checkFloodOutlines } from "../src/maintainer/flood-outlines.js";
import { problemReporter } from "../src/maintainer/problems.js";
import {
  monthlyEntitlementsReminder,
  monthlyFloodArchiveReminder,
  monthlyRadioCheck,
} from "../src/maintainer/monthly.js";
import { radioChanges } from "../src/radio/check.js";
import { parseOfcomFm, type Transmitter } from "../src/radio/ofcom.js";
import { TRANSMITTERS } from "../src/radio/transmitters.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("maintainer");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query(
    "TRUNCATE feed_health, maintenance_runs, events, flood_areas CASCADE",
  );
});

const NOW = new Date("2026-12-17T10:00:00Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

function inbox(fail = false) {
  const sent: string[] = [];
  return {
    sent,
    send: async (text: string) => {
      if (fail) throw new Error("Telegram down");
      sent.push(text);
    },
  };
}

async function worked(source: string, at: Date) {
  await recordSuccess(db, source);
  await db.query(
    "UPDATE feed_health SET last_success_at = $2 WHERE source = $1",
    [source, at],
  );
}

describe("checkFeeds", () => {
  it("says nothing while feeds work", async () => {
    await worked("nged", minutesAgo(3));
    await worked("met_office", minutesAgo(1));
    const box = inbox();

    expect(await checkFeeds(db, box.send, NOW)).toEqual({
      down: [],
      recovered: [],
    });
    expect(box.sent).toEqual([]);
  });

  it("reports a feed down after three failures in a row, once, and when it is back", async () => {
    await worked("nged", minutesAgo(12));
    await recordFailure(db, "nged", new Error("HTTP 503"));
    await recordFailure(db, "nged", new Error("HTTP 503"));
    const box = inbox();
    await checkFeeds(db, box.send, NOW);
    expect(box.sent).toEqual([]); // two failures: could be a blip

    await recordFailure(db, "nged", new Error("HTTP 503"));
    await checkFeeds(db, box.send, NOW);
    await checkFeeds(db, box.send, NOW);
    expect(box.sent).toEqual([
      [
        "<b>⚠️ Feed down: National Grid Electricity Distribution power cuts</b>",
        "3 failures in a row · last worked 09:48 today",
        "<code>HTTP 503</code>",
        "Users see “no data right now” for it in /status until it works again.",
      ].join("\n"),
    ]);

    const later = new Date(NOW.getTime() + 25 * 60_000);
    await worked("nged", later);
    await checkFeeds(db, box.send, later);
    expect(box.sent[1]).toBe(
      "<b>✅ Feed working again: National Grid Electricity Distribution power cuts</b>\nReported down 25 min ago.",
    );
  });

  it("does not say 'last worked never' for a feed that has not worked yet", () => {
    const text = feedDownMessage("UK Power Networks", null, 3, "HTTP 503", NOW);
    expect(text).toContain(
      "3 failures in a row · no success since the bot started",
    );
    expect(text).not.toContain("never");
  });

  it("reports a feed that has gone quiet without failing", async () => {
    await worked("met_office", minutesAgo(11)); // polled every 2 minutes
    const box = inbox();

    await checkFeeds(db, box.send, NOW);

    expect(box.sent[0]).toBe(
      [
        "<b>⚠️ Feed quiet: Met Office weather warnings</b>",
        "No poll has failed: it has not been polled since, or its polls hang · last worked 09:49 today",
        "Users see “no data right now” for it in /status until it works again.",
      ].join("\n"),
    );
  });

  it("does not blame a feed for time the bot was asleep", async () => {
    // The Mac slept from 09:49 to 09:58: the first round after waking finds Met Office
    // quiet for 11 minutes, but the bot itself was not running for most of them.
    await worked("met_office", minutesAgo(11));
    const box = inbox();
    const woke = minutesAgo(2);
    await checkFeeds(db, box.send, NOW, woke);
    expect(box.sent).toEqual([]);

    // Still quiet 10 minutes after waking: now it is the feed.
    await checkFeeds(
      db,
      box.send,
      new Date(woke.getTime() + 11 * 60_000),
      woke,
    );
    expect(box.sent[0]).toMatch(
      /^<b>⚠️ Feed quiet: Met Office weather warnings<\/b>\n/,
    );
  });

  it("stamps feed health with this process's clock, not the database's", async () => {
    const at = new Date("2026-12-17T12:43:00Z");
    await recordSuccess(db, "met_office", at);
    await recordFailure(db, "ukpn", new Error("HTTP 503"), at);
    const rows = await db.query<{ source: string; t: Date }>(
      `SELECT source, coalesce(last_success_at, last_failure_at) AS t FROM feed_health
       WHERE source IN ('met_office', 'ukpn') ORDER BY source`,
    );
    expect(rows.rows.map((r) => r.t.toISOString())).toEqual([
      at.toISOString(),
      at.toISOString(),
    ]);
  });

  it("reports postcodes.io after failed lookups, but never as quiet", async () => {
    await worked("postcodes_io", minutesAgo(60 * 24 * 7)); // nobody added a postcode for a week
    const box = inbox();
    await checkFeeds(db, box.send, NOW);
    expect(box.sent).toEqual([]);

    for (let i = 0; i < 3; i++)
      await recordFailure(db, "postcodes_io", new Error("timed out"));
    await checkFeeds(db, box.send, NOW);
    expect(box.sent[0]).toMatch(
      /^<b>⚠️ Feed down: postcodes.io lookups<\/b>\n/,
    );
  });

  it("tries again next round when the message could not be sent", async () => {
    await worked("ukpn", minutesAgo(30));
    expect(await checkFeeds(db, inbox(true).send, NOW)).toEqual({
      down: [],
      recovered: [],
    });
    const box = inbox();
    await checkFeeds(db, box.send, NOW);
    expect(box.sent).toHaveLength(1);
  });
});

const OFCOM = readFileSync(
  new URL(
    "./fixtures/radio/ofcom-txparamsvhf-excerpt-2026-12-16.csv",
    import.meta.url,
  ),
  "utf8",
);

describe("radioChanges", () => {
  const shropshire = parseOfcomFm(OFCOM).filter(
    (t) => t.station === "BBC Radio Shropshire",
  );

  it("lists new, changed and removed transmitters", () => {
    const wrekin = shropshire.find((t) => t.site === "The Wrekin")!;
    const before: Transmitter[] = [
      ...shropshire.filter((t) => t.site !== "Clun" && t !== wrekin),
      { ...wrekin, mhz: 95.9 },
      { ...wrekin, site: "Old Mast" },
    ];

    const changes = radioChanges(before, shropshire).filter(
      (c) => !c.startsWith("!"),
    );

    expect(changes).toEqual([
      "+ BBC Radio Shropshire @ Clun: 104.1 MHz",
      "~ BBC Radio Shropshire @ The Wrekin: 95.9 → 96 MHz",
      "- BBC Radio Shropshire @ Old Mast",
    ]);
  });

  it("flags a station we name that has no transmitter left", () => {
    expect(radioChanges(TRANSMITTERS, TRANSMITTERS)).toEqual([]);
    const withoutWales = TRANSMITTERS.filter(
      (t) => t.station !== "BBC Radio Wales",
    );
    expect(radioChanges(withoutWales, withoutWales)).toEqual([
      "! no transmitters for BBC Radio Wales (BBC Radio Wales)",
    ]);
  });
});

describe("monthlyRadioCheck", () => {
  /** A real excerpt of Ofcom's file: against our full list it shows many removals. */
  const excerpt = (async () => new Response(OFCOM)) as unknown as typeof fetch;

  it("runs once a month and reports what it found", async () => {
    const box = inbox();
    expect(await monthlyRadioCheck(db, box.send, NOW, excerpt)).toBe("ran");
    expect(box.sent[0]).toMatch(
      /^📻 Monthly radio check: \d+ changes in Ofcom's FM list for our BBC stations\.\n/,
    );
    expect(box.sent[0]).toMatch(
      /\nUpdate with: npm run radio:check -- --write$/,
    );

    const in29Days = new Date(NOW.getTime() + 29 * 86_400_000);
    expect(await monthlyRadioCheck(db, box.send, in29Days, excerpt)).toBe(
      "not_due",
    );
    const in30Days = new Date(NOW.getTime() + 30 * 86_400_000);
    expect(await monthlyRadioCheck(db, box.send, in30Days, excerpt)).toBe(
      "ran",
    );
  });

  it("says when the check failed and tries again the next day", async () => {
    const box = inbox();
    const down = (async () =>
      new Response("", { status: 503 })) as unknown as typeof fetch;

    expect(await monthlyRadioCheck(db, box.send, NOW, down)).toBe("failed");
    expect(box.sent).toEqual([
      "⚠️ Monthly radio check failed: Ofcom FM list failed with HTTP 503. I'll try again tomorrow.",
    ]);
    const later = new Date(NOW.getTime() + 12 * 3_600_000);
    expect(await monthlyRadioCheck(db, box.send, later, down)).toBe("not_due");
    const tomorrow = new Date(NOW.getTime() + 86_400_000);
    expect(await monthlyRadioCheck(db, box.send, tomorrow, excerpt)).toBe(
      "ran",
    );
  });
});

describe("problemReporter", () => {
  it("sends the same kind of problem at most once an hour", async () => {
    const box = inbox();
    let clock = NOW.getTime();
    const report = problemReporter(box.send, () => clock);

    await report("round", "crash 1");
    await report("round", "crash 2");
    await report("sends", "sends failed");
    clock += 61 * 60_000;
    await report("round", "crash 3");

    expect(box.sent).toEqual(["crash 1", "sends failed", "crash 3"]);
  });

  it("never throws, and tries again if the message did not go", async () => {
    const report = problemReporter(inbox(true).send);
    await expect(report("round", "crash")).resolves.toBeUndefined();
  });
});

describe("checkFloodOutlines", () => {
  async function warningSeen(areaId: string, at: Date) {
    await db.query(
      `INSERT INTO events (source, source_id, type, severity, title, raw, first_seen_at)
       VALUES ('ea_flood', $1, 'flood', 'flood_warning', 'Flood warning', '{}', $2)`,
      [areaId, at],
    );
  }

  it("reports a warning nobody can get because its area has no outline", async () => {
    await warningSeen("063FWT23WestminC", minutesAgo(45));
    await warningSeen("064WAF28Recent", minutesAgo(5)); // may still be fetched
    const box = inbox();

    const missing = await checkFloodOutlines(
      db,
      problemReporter(box.send),
      NOW,
    );

    expect(missing).toEqual(["063FWT23WestminC"]);
    expect(box.sent).toEqual([
      "⚠️ No outline for flood area 063FWT23WestminC after 30 minutes: nobody can get these warnings until it is fetched.",
    ]);
  });

  it("is quiet when every outline is there", async () => {
    await warningSeen("063FWT23WestminC", minutesAgo(45));
    await db.query(
      `INSERT INTO flood_areas (id, label, kind, geometry)
       VALUES ('063FWT23WestminC', 'Test', 'warning', ST_GeomFromText('POINT(-0.14 51.5)', 4326)::geography)`,
    );
    expect(
      await checkFloodOutlines(db, problemReporter(inbox().send), NOW),
    ).toEqual([]);
  });
});

describe("monthlyFloodArchiveReminder", () => {
  it("reminds once a month when the archive is over two quarters old", async () => {
    const box = inbox();
    expect(
      await monthlyFloodArchiveReminder(db, box.send, "2026-06-25", NOW), // 175 days
    ).toBe("not_due");
    expect(
      await monthlyFloodArchiveReminder(db, box.send, "2026-05-31", NOW),
    ).toBe("sent");
    expect(
      await monthlyFloodArchiveReminder(db, box.send, "2026-05-31", NOW),
    ).toBe("not_due");
    expect(box.sent).toEqual([
      "🕘 The flood history archive ends on 2026-05-31; the Environment Agency has likely published a newer one. Update with: npm run flood-history",
    ]);
  });
});

describe("monthlyEntitlementsReminder", () => {
  it("reminds monthly from 1 April until the amounts are updated", async () => {
    const box = inbox();
    expect(
      await monthlyEntitlementsReminder(db, box.send, "2027-04-01", NOW),
    ).toBe("not_due");
    const april = new Date("2027-04-01T09:00:00Z");
    expect(
      await monthlyEntitlementsReminder(db, box.send, "2027-04-01", april),
    ).toBe("sent");
    expect(
      await monthlyEntitlementsReminder(db, box.send, "2027-04-01", april),
    ).toBe("not_due");
    expect(box.sent[0]).toMatch(
      /^💷 The amounts users are told about are for 2026\/27 and were due for a check on 2027-04-01\.\n.*src\/entitlements\.ts\./,
    );
  });
});
