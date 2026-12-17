import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { markMaintainer } from "../src/activity.js";
import { BotLogic } from "../src/bot/logic.js";
import type { Channel } from "../src/channels/channel.js";
import { newUserMessage } from "../src/messages/maintainer.js";
import { weekMetrics } from "../src/metrics.js";
import { sendTo } from "../src/notify/send.js";
import type { PostcodeLookup } from "../src/postcodes-io.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("activity");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query(
    "TRUNCATE users, user_actions, sent_messages, feed_poll_days, flood_areas CASCADE",
  );
});

/** Fake postcodes.io: every postcode is found, in England unless it starts with CF. */
async function lookup(input: string): Promise<PostcodeLookup> {
  const postcode = input.trim().toUpperCase();
  return {
    status: "found",
    postcode,
    outcode: postcode.split(" ")[0]!,
    latitude: 51.50101,
    longitude: -0.141563,
    country: postcode.startsWith("CF") ? "Wales" : "England",
    region: null,
    adminCounty: null,
    adminDistrict: null,
  };
}

/** No flood areas near anyone: keeps the test to what it is about. */
const noFloodAreas = (async () =>
  new Response(JSON.stringify({ items: [] }))) as unknown as typeof fetch;

const MAINTAINER = "999";
// Thursday 17 Dec 2026; the week counted is Thu 10 – Wed 16 Dec.
const NOW = new Date("2026-12-17T10:00:00Z");
const MONDAY = new Date("2026-12-14T10:00:00Z");

const logic = (now = MONDAY) =>
  new BotLogic(db, {
    lookup,
    fetchFn: noFloodAreas,
    maintainerChat: MAINTAINER,
    now: () => now,
  });

async function add(chat: string, postcode: string, label: string) {
  const l = logic();
  await l.start(chat);
  await l.text(chat, postcode);
  return l.text(chat, label);
}

describe("new users", () => {
  it("are announced once, on their first postcode, with nothing personal", async () => {
    const first = await add("1", "CF10 1AA", "Home");
    expect(first.newUser).toEqual({ country: "Wales", people: 1 });
    expect(newUserMessage(first.newUser!)).toBe(
      "<b>👤 New user: 1 postcode (Wales)</b>\nPeople receiving alerts now: 1, not counting you.",
    );
    expect((await add("1", "SW1A 1AA", "Mum")).newUser).toBeUndefined();

    // Removing every postcode and adding one again is not a new person.
    const subs = await db.query<{ id: string }>("SELECT id FROM subscriptions");
    for (const s of subs.rows) await logic().callback("1", `rm:${s.id}`);
    expect((await add("1", "SW1A 1AA", "Home")).newUser).toBeUndefined();
  });

  it("never include the maintainer", async () => {
    expect((await add(MAINTAINER, "SW1A 1AA", "Home")).newUser).toBeUndefined();
    const other = await add("2", "SW1A 1AA", "Home");
    await markMaintainer(db, "telegram", MAINTAINER);
    expect(other.newUser).toEqual({ country: "England", people: 2 });
    // Once marked, the maintainer is out of the head count too.
    expect((await add("3", "SW1A 2AA", "Home")).newUser).toEqual({
      country: "England",
      people: 2,
    });
  });
});

describe("activity", () => {
  it("counts people who used the bot and what they did, leaving out the maintainer", async () => {
    await add("1", "SW1A 1AA", "Home");
    await add("1", "SW1A 2AA", "Work");
    await add("2", "CF10 1AA", "Home");
    await add(MAINTAINER, "SW1A 1AA", "Home");
    await markMaintainer(db, "telegram", MAINTAINER);
    await logic().status("1"); // two postcodes: buttons, still a look
    await logic().status(MAINTAINER);
    const sub = await db.query<{ id: string }>(
      "SELECT s.id FROM subscriptions s JOIN users u ON u.id = s.user_id WHERE u.channel_user_id = '2'",
    );
    await logic().callback("2", `st:${sub.rows[0]!.id}`);
    await logic().callback("2", `rm:${sub.rows[0]!.id}`);

    // A person who only receives alerts is not active.
    const quiet = await add("4", "LS1 3EX", "Home");
    expect(quiet.added).toBe(true);
    await db.query(
      "UPDATE users SET last_active_at = '2026-12-01' WHERE channel_user_id = '4'",
    );

    // Counting began before the week.
    await db.query(
      "INSERT INTO feed_poll_days (source, day, ok) VALUES ('ea_flood', '2026-12-01', 1)",
    );
    const m = await weekMetrics(db, NOW);
    expect(m.activity.people).toBe(2);
    expect(m.activity.actions).toEqual([
      { action: "postcode_added", count: 4 },
      { action: "status", count: 2 },
      { action: "postcode_removed", count: 1 },
    ]);
    expect(m.users).toMatchObject({ active: 2 });
    expect(m.postcodes.total).toBe(3);

    // Nothing in the counts points back to a person.
    const columns = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'user_actions' ORDER BY column_name`,
    );
    expect(columns.rows.map((r) => r.column_name)).toEqual(["action", "at"]);
  });

  it("does not count messages sent to the maintainer", async () => {
    await add(MAINTAINER, "SW1A 1AA", "Home");
    await add("1", "SW1A 1AA", "Home");
    await markMaintainer(db, "telegram", MAINTAINER);
    const channel: Channel = { name: "test", async send() {} };
    for (const chat of [MAINTAINER, "1"])
      await sendTo(
        db,
        { telegram: channel },
        { channel: "telegram", channel_user_id: chat },
        "flood",
        "Flood",
      );
    const sent = await db.query("SELECT kind FROM sent_messages");
    expect(sent.rowCount).toBe(1);
  });

  it("moves the mark when the maintainer's chat changes, and drops it when unset", async () => {
    await add("1", "SW1A 1AA", "Home");
    await add("2", "SW1A 1AA", "Home");
    const marked = async () =>
      (
        await db.query<{ channel_user_id: string }>(
          "SELECT channel_user_id FROM users WHERE is_maintainer ORDER BY 1",
        )
      ).rows.map((r) => r.channel_user_id);
    await markMaintainer(db, "telegram", "1");
    expect(await marked()).toEqual(["1"]);
    await markMaintainer(db, "telegram", "2");
    expect(await marked()).toEqual(["2"]);
    await markMaintainer(db, "telegram", undefined);
    expect(await marked()).toEqual([]);
  });
});
