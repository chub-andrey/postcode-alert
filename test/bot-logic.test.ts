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
import { BotLogic, type PendingPostcodes } from "../src/bot/logic.js";
import { text } from "../src/messages/bot.js";
import { syncEvents } from "../src/ingest/sync-events.js";
import type { PostcodeLookup } from "../src/postcodes-io.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("bot_logic");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query("TRUNCATE users, events, flood_areas CASCADE");
});

function fixtureText(name: string): string {
  return readFileSync(
    new URL(`./fixtures/ea-flood/${name}`, import.meta.url),
    "utf8",
  );
}

/** Fake EA with the real areas and outlines around SW1A 1AA. */
const fakeEa = vi.fn(async (url: string | URL | Request) => {
  const path = new URL(url.toString()).pathname;
  if (path === "/flood-monitoring/id/floodAreas") {
    return new Response(fixtureText("flood-areas-near-sw1a-1aa.json"));
  }
  const polygon = /\/floodAreas\/([^/]+)\/polygon$/.exec(path);
  if (polygon)
    return new Response(fixtureText(`flood-area-${polygon[1]}-polygon.json`));
  throw new Error(`Unexpected request: ${path}`);
});

/** Fake postcodes.io: SW1A 1AA and a few made-up ones, by first letters. */
async function lookup(input: string): Promise<PostcodeLookup> {
  const postcode = input.trim().toUpperCase();
  if (postcode === "HELLO") return { status: "invalid", input };
  if (postcode === "ZZ99 1ZZ") return { status: "not_found", postcode };
  if (postcode === "DOWN") throw new Error("postcodes.io timed out");
  return {
    status: "found",
    postcode,
    outcode: postcode.split(" ")[0]!,
    latitude: 51.50101,
    longitude: -0.141563,
    country: postcode.startsWith("CF")
      ? "Wales"
      : postcode.startsWith("BT")
        ? "Northern Ireland"
        : "England",
    region: postcode.startsWith("SW1A") ? "London" : null,
    adminCounty: null,
    adminDistrict: null,
  };
}

const bot = () => new BotLogic(db, { lookup, fetchFn: fakeEa });

describe("BotLogic", () => {
  it("adds a postcode in two steps and shows its flood status", async () => {
    const logic = bot();
    await logic.start("1");

    expect((await logic.text("1", "sw1a 1aa")).reply.text).toBe(
      "<b>SW1A 1AA: found.</b> What should I call it? Send a short name, e.g. Home, Mum or Work.",
    );
    const { reply, added } = await logic.text("1", "Home");

    expect(added).toBe(true);
    expect(reply.text).toBe(
      [
        "<b>✅ Added: Home · SW1A 1AA</b>",
        "",
        // SW1A 1AA's own point is 27 m outside the area: near it, not in it.
        "🌊 <b>Near a flood warning area.</b> Your postcode's spot is just outside it. You'll get flood alerts for Tidal Thames at Westminster.",
        "Nothing in force now.",
        "",
        "💨 Air pollution: no forecast yet. I'll tell you if it's forecast to be High.",
        "",
        // SW1A 1AA is 27 m from the area's edge: its own homes may be in or out.
        "📍 <b>Want flood alerts about your house, not the whole postcode?</b> The edge of a flood area runs near this postcode. Send your home's exact spot. Only that one point is kept.",
        "",
        "<blockquote><b>Worth knowing</b>",
        '• <a href="https://www.gov.uk/sign-up-for-flood-warnings">Sign up for free official flood warnings</a> by phone, text or email',
        '• <a href="https://www.gov.uk/check-long-term-flood-risk">Check the long-term flood risk</a> for your street',
        '• <a href="https://www.gov.uk/prepare-for-flooding">Get ready for a flood</a>',
        '🏠 <b>Flood insurance hard to get?</b> <a href="https://www.floodre.co.uk/find-an-insurer/">Flood Re</a> helps insurers offer lower-cost cover for many homes built before 2009.',
        "🕘 Past floods: no Flood Warnings for this area since 2006. <i>(Environment Agency records)</i>",
        "📻 No internet or power: <b>BBC Radio London 94.9 FM</b></blockquote>",
      ].join("\n"),
    );
    expect(reply.buttons).toEqual([
      [{ text: "What help can I get?", data: "help" }],
      [
        {
          text: "📍 Set my home's spot",
          data: expect.stringMatching(/^home:\d+$/),
        },
        { text: "Skip", data: expect.stringMatching(/^home-skip:\d+$/) },
      ],
    ]);
    expect((await logic.list("1")).text).toBe(
      "<b>Your postcodes</b>\n• Home · SW1A 1AA: near a flood warning area",
    );
  });

  it("answers What help can I get? for the person's postcodes, from the button or /support", async () => {
    const logic = bot();
    // No postcodes yet: everything.
    const all = (await logic.support("9")).text;
    expect(all).toMatch(
      /^<b>🤝 What help can I get\?<\/b>\n\n<b>⚡ Power cuts<\/b>\n\n💷 <b>Off for 12 hours/,
    );
    expect(all).toContain(
      "🤝 <b>Priority Services Register</b>: over State Pension age",
    );
    expect(all).toContain(
      "<b>🌊 Floods</b>\n<blockquote><b>Help after a flood</b>",
    );
    expect(all).not.toContain("helps insurers");

    await logic.text("9", "sw1a 1aa");
    await logic.text("9", "Home"); // in a flood warning area (fake EA)
    const pressed = await logic.callback("9", "help");
    expect(pressed.edit).toBeNull(); // the alert stays; only its button goes
    expect(pressed.reply?.text).toContain("Flood Re</a> helps insurers");
    expect(pressed.reply?.text).toBe((await logic.support("9")).text);
  });

  it("points Northern Ireland to NIE Networks, not to Ofgem or GOV.UK benefits", async () => {
    const logic = bot();
    await logic.text("7", "BT1 1AA");
    await logic.text("7", "Home");
    const text = (await logic.support("7")).text;
    expect(text).toContain("NIE Networks");
    expect(text).not.toContain("ofgem.gov.uk");
    expect(text).not.toContain("Cold Weather Payment");
    expect(text).not.toContain("Help after a flood");
    expect((await logic.support("6")).text).not.toContain("NIE Networks");
  });

  it("leaves out flood help and the Cold Weather Payment where they do not apply", async () => {
    const logic = bot();
    await logic.text("8", "CF10 1AA"); // Wales in the fake lookup
    await logic.text("8", "Work");
    const text = (await logic.support("8")).text;
    expect(text).not.toContain("Help after a flood");
    expect(text).toContain("⚡ Power cuts");
  });

  it("says 'in' only when the postcode's own point is inside the area, and how far otherwise", () => {
    const card = (
      kind: "in_warning_area" | "in_alert_area",
      metres: number,
      areas = ["River X"],
    ) => text.added("Home", "WR5 3UU", kind, areas, [], metres);
    expect(card("in_warning_area", 0)).toContain("Homes here can flood.");
    expect(card("in_alert_area", 0)).toContain(
      "You're in a wide flood alert area.",
    );
    expect(card("in_alert_area", 34)).toContain(
      "<b>Near a flood alert area.</b> Your postcode's spot is just outside it.",
    );
    expect(card("in_alert_area", 34)).not.toContain("You're in");
    // B15 2TT: 389 m away is not "just outside".
    expect(card("in_alert_area", 389)).toContain(
      "Your postcode's spot is about 390 m from it.",
    );
    expect(card("in_warning_area", 389)).not.toContain("homes nearby");
    expect(text.added("Home", "B1 1AA", "not_in_area")).toContain(
      "no Environment Agency flood areas within 500 m of this postcode",
    );
  });

  it("names at most three areas, nearest first", () => {
    const areas = ["A", "B", "C", "D", "E"];
    const t = text.added("Work", "YO1 9QL", "in_warning_area", areas, [], 0);
    expect(t).toContain(
      "You'll get flood alerts for A; B; C and 2 more areas.",
    );
    expect(
      text.added(
        "W",
        "YO1 9QL",
        "in_warning_area",
        ["A", "B", "C", "D"],
        [],
        0,
      ),
    ).toContain("for A; B; C and 1 more area.");
  });

  it("escapes a name that looks like HTML, so Telegram shows it as typed", async () => {
    const logic = bot();
    await logic.text("4", "SW1A 1AA");
    const { reply } = await logic.text("4", "<b>Mum & Dad</b>");
    expect(reply.text).toMatch(
      /^<b>✅ Added: &lt;b&gt;Mum &amp; Dad&lt;\/b&gt; · SW1A 1AA<\/b>/,
    );
    expect((await logic.list("4")).text).toContain("&lt;b&gt;Mum &amp; Dad");
  });

  it("remembers the postcode between updates, each handled by a new BotLogic", async () => {
    // As in the running bot: one shared memory, a fresh BotLogic per Telegram update.
    const pending: PendingPostcodes = new Map();
    const update = () => new BotLogic(db, { pending, lookup, fetchFn: fakeEa });
    await update().start("1");
    await update().text("1", "SY10 8PG");

    const { reply, added } = await update().text("1", "Home");

    expect(added).toBe(true);
    expect(reply.text).toMatch(/^<b>✅ Added: Home · SY10 8PG<\/b>/);
    // No county or district from the fake lookup: no radio tip rather than a guess.
    expect(reply.text).not.toMatch(/📻/);
  });

  it("says on the card when a warning is in force now", async () => {
    await syncEvents(db, "ea_flood", [
      {
        source: "ea_flood",
        sourceId: "063FWT23WestminC",
        type: "flood",
        severity: "flood_warning",
        status: "active",
        title: "Flood warning",
        details: "Flooding is expected.",
        validFrom: null,
        raw: {},
      },
    ]);
    const logic = bot();
    await logic.text("1", "SW1A 1AA");

    const { reply } = await logic.text("1", "Home");

    expect(reply.text).toMatch(
      /\n<b>Right now: Flood Warning in force<\/b> for Tidal Thames at Westminster\.\nDetails in the next message\.\n/,
    );
  });

  it("records whether postcodes.io works, for the maintainer's alerts", async () => {
    const health = async () =>
      (
        await db.query(
          "SELECT consecutive_failures FROM feed_health WHERE source = 'postcodes_io'",
        )
      ).rows;
    await db.query("DELETE FROM feed_health");
    const logic = bot();

    await logic.text("1", "hello"); // not a postcode: postcodes.io never asked
    expect(await health()).toEqual([]);
    await logic.text("1", "down");
    expect(await health()).toEqual([{ consecutive_failures: 1 }]);
    await logic.text("1", "SW1A 1AA");
    expect(await health()).toEqual([{ consecutive_failures: 0 }]);
  });

  it("explains postcodes it cannot add", async () => {
    const logic = bot();
    expect((await logic.text("1", "hello")).reply.text).toMatch(
      /doesn't look like a UK postcode/,
    );
    expect((await logic.text("1", "ZZ99 1ZZ")).reply.text).toMatch(
      /can't find ZZ99 1ZZ/,
    );
    expect((await logic.text("1", "down")).reply.text).toMatch(
      /couldn't check that postcode/,
    );
  });

  it("says flood alerts are England only for now", async () => {
    const logic = bot();
    await logic.text("1", "CF10 1EP");
    expect((await logic.text("1", "Cardiff")).reply.text).toMatch(
      /not available here yet/,
    );
  });

  it("asks again for a bad or repeated name, and refuses a repeated postcode", async () => {
    const logic = bot();
    await logic.text("1", "SW1A 1AA");
    await logic.text("1", "Home");
    await logic.text("1", "SW1A 2AA");

    expect((await logic.text("1", "home")).reply.text).toMatch(
      /already use the name "home"/,
    );
    expect((await logic.text("1", "x".repeat(31))).reply.text).toMatch(
      /up to 30 characters/,
    );
    expect((await logic.text("1", "Work")).added).toBe(true);
    await logic.text("1", "SW1A 1AA");
    expect((await logic.text("1", "Again")).reply.text).toBe(
      "You already follow SW1A 1AA.",
    );
  });

  it("forgets a half-added postcode on /cancel", async () => {
    const logic = bot();
    await logic.text("1", "SW1A 1AA");
    logic.cancel("1");
    // The next text is read as a postcode again, not as a name.
    expect((await logic.text("1", "hello")).reply.text).toMatch(
      /doesn't look like a UK postcode/,
    );
  });

  it("removes a postcode by button, and ignores the same button pressed again", async () => {
    const logic = bot();
    await logic.text("1", "SW1A 1AA");
    await logic.text("1", "Home");
    const { buttons } = await logic.remove("1");
    const data = buttons![0]![0]!.data;

    expect(await logic.callback("1", data)).toEqual({
      edit: "Removed Home · SW1A 1AA. No more alerts for it.",
      subscriptionsChanged: true,
    });
    expect((await logic.callback("1", data)).edit).toBe(
      "That postcode was already removed.",
    );
    expect((await logic.list("1")).text).toMatch(/don't follow any postcodes/);
  });

  it("cannot remove someone else's postcode", async () => {
    const logic = bot();
    await logic.text("1", "SW1A 1AA");
    await logic.text("1", "Home");
    const data = (await logic.remove("1")).buttons![0]![0]!.data;
    await logic.start("2");

    expect((await logic.callback("2", data)).edit).toBe(
      "That postcode was already removed.",
    );
    expect((await logic.list("1")).text).toMatch(/Home · SW1A 1AA/);
  });

  it("deletes all data only after confirmation", async () => {
    const logic = bot();
    await logic.text("1", "SW1A 1AA");
    await logic.text("1", "Home");

    expect((await logic.callback("1", "del:no")).edit).toBe("OK, cancelled.");
    expect((await logic.callback("1", "del:yes")).edit).toMatch(
      /^Done. All your data is deleted/,
    );
    const users = await db.query(
      "SELECT 1 FROM users WHERE channel_user_id = '1'",
    );
    expect(users.rowCount).toBe(0);
    expect((await logic.callback("1", "del:yes")).edit).toMatch(
      /nothing to delete/,
    );
  });
});
