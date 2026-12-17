import { readFileSync } from "node:fs";
import type pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BotLogic } from "../src/bot/logic.js";
import type { Channel } from "../src/channels/channel.js";
import type { TileSource } from "../src/map/render.js";
import {
  feedBackMessage,
  feedDownMessage,
  linkCheckMessage,
  metricsMessage,
  newUserMessage,
  radioCheckMessage,
} from "../src/messages/maintainer.js";
import { lookupPostcode } from "../src/postcodes-io.js";
import { openSandbox, resetSandbox } from "../src/sandbox/db.js";
import { runScenario, SCENARIOS } from "../src/sandbox/scenarios.js";
import { markupProblems } from "./helpers/markup.js";
import { createTestDb } from "./helpers/test-db.js";

// Every message the bot can send, checked the way Telegram reads HTML: tags it knows, closed
// in order, & and < escaped, no bare web addresses, within Telegram's length limits. Plays
// every /test scenario and every command, offline, and the maintainer's messages.

const fixture = (path: string) =>
  readFileSync(new URL(`./fixtures/${path}`, import.meta.url), "utf8");

/** Offline: postcodes.io and EA flood areas from saved answers, as in the sandbox tests. */
const offline = (async (input: string | URL | Request) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === "api.postcodes.io")
    return new Response(fixture("postcodes-io/lookup-sw1a-1aa.json"));
  if (url.pathname === "/flood-monitoring/id/floodAreas")
    return new Response(fixture("ea-flood/flood-areas-near-sw1a-1aa.json"));
  const polygon = /\/floodAreas\/([^/]+)\/polygon$/.exec(url.pathname);
  if (polygon)
    return new Response(
      fixture(`ea-flood/flood-area-${polygon[1]}-polygon.json`),
    );
  const area = /\/floodAreas\/([^/]+)$/.exec(url.pathname);
  if (area) {
    const all = JSON.parse(
      fixture("ea-flood/flood-areas-near-sw1a-1aa.json"),
    ) as { items: { notation: string }[] };
    const item = all.items.find((i) => i.notation === area[1]);
    if (item) return new Response(JSON.stringify({ items: item }));
  }
  if (url.pathname.startsWith("/flood-monitoring/id/stations"))
    return new Response(JSON.stringify({ items: [] }));
  // The home's risk band and ground height: not saved, so the hint is skipped.
  throw new Error(`Offline test: unexpected request ${url.href}`);
}) as typeof fetch;

const tile = sharp({
  create: { width: 256, height: 256, channels: 3, background: "#cccccc" },
})
  .png()
  .toBuffer();
const tiles: TileSource = async () => tile;

/** Every message seen, by where it came from. */
const seen: {
  from: string;
  text: string;
  caption?: boolean;
  /** The link check names broken addresses on purpose. */
  bareUrls?: boolean;
}[] = [];

function recorder(from: () => string): Channel {
  return {
    name: "telegram",
    async send(_to, text) {
      seen.push({ from: from(), text });
    },
    async sendImage(_to, _png, caption) {
      seen.push({ from: from(), text: caption, caption: true });
    },
  };
}

function record(
  from: string,
  reply: {
    text?: string;
    edit?: string | null;
    reply?: { text: string; images?: { caption: string }[] };
    images?: { caption: string }[];
  },
) {
  const r = reply.reply ?? reply;
  const text = "text" in r ? r.text : (reply.edit ?? undefined);
  if (text) seen.push({ from, text });
  for (const image of r.images ?? [])
    seen.push({ from, text: image.caption, caption: true });
}

let pool: pg.Pool;
let db: pg.PoolClient;

beforeAll(async () => {
  pool = await openSandbox(await createTestDb("markup"));
  db = await pool.connect();
}, 60_000);

afterAll(async () => {
  db?.release();
  await pool?.end();
});

describe("every message's markup", () => {
  it("plays every /test scenario", async () => {
    let current = "";
    const channel = recorder(() => current);
    for (const scenario of SCENARIOS) {
      current = `scenario ${scenario.id}`;
      await runScenario(db, scenario, {
        chat: "me",
        channel,
        fetchFn: offline,
        tiles,
      });
    }
    // Some scenarios hold their message (quiet hours, yellow), but most send one.
    expect(seen.length).toBeGreaterThan(SCENARIOS.length / 2);
  }, 120_000);

  it("goes through every command, with a name that looks like HTML", async () => {
    await resetSandbox(db);
    const pending = new Map();
    const pendingHomes = new Map();
    const bot = () =>
      new BotLogic(db, {
        pending,
        pendingHomes,
        tiles,
        fetchFn: offline,
        lookup: (input) => lookupPostcode(input, offline),
      });
    const chat = "person";
    record("/start", await bot().start(chat));
    record("not a postcode", await bot().text(chat, "hello"));
    record("postcode", await bot().text(chat, "sw1a 1aa"));
    record("name too long", await bot().text(chat, "x".repeat(60)));
    record("added", await bot().text(chat, "<b>Mum & Dad</b>"));
    record("/help", bot().help());
    record("/list", await bot().list(chat));
    record("/status", await bot().status(chat));
    record("/support", await bot().support(chat));
    record("/quiet", await bot().quiet(chat));
    record("quiet set", await bot().callback(chat, "qh:22:00-07:00"));
    record("/quiet on", await bot().quiet(chat));
    record("quiet off", await bot().callback(chat, "qh:off"));
    const home = await bot().home(chat);
    record("/home", home);
    record("home too far", await bot().location(chat, 52.0, -1.0));
    record("/cancel", await bot().cancel(chat));
    const remove = await bot().remove(chat);
    record("/remove", remove);
    record("removed", await bot().callback(chat, remove.buttons![0]![0]!.data));
    record(
      "removed again",
      await bot().callback(chat, remove.buttons![0]![0]!.data),
    );
    record("/delete", bot().delete());
    record("delete no", await bot().callback(chat, "del:no"));
    record("delete yes", await bot().callback(chat, "del:yes"));
    record("/status, nothing", await bot().status(chat));
    expect(seen.some((m) => m.text.includes("&lt;b&gt;Mum &amp; Dad"))).toBe(
      true,
    );
  });

  it("covers the maintainer's messages, with error text that looks like HTML", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    const before = new Date(now.getTime() - 20 * 60_000);
    for (const [from, text] of [
      [
        "feed down",
        feedDownMessage("EA <floods>", before, 3, "<html> & 503", now),
      ],
      ["feed never worked", feedDownMessage("UKPN", null, 3, null, now)],
      ["feed quiet", feedDownMessage("Met Office", before, 0, null, now)],
      ["feed back", feedBackMessage("EA & co", before, now)],
      ["new user", newUserMessage({ country: "England", people: 4 })],
      ["new user, no country", newUserMessage({ country: null, people: 1 })],
      [
        "radio check",
        radioCheckMessage(["BBC Hereford & Worcester: 104.0 → 104.4"]),
      ],
      [
        "link check",
        linkCheckMessage(12, ["https://a.example/?x=1&y=<2>: 404"]),
      ],
      [
        "weekly",
        metricsMessage({
          from: "2026-12-10",
          to: "2026-12-16",
          days: 7,
          countingSince: "2026-12-01",
          users: { active: 12, joined: 3, blocked: 1 },
          activity: { people: 5, actions: [{ action: "status", count: 9 }] },
          postcodes: {
            total: 2,
            byCountry: [{ country: "England", count: 2 }],
          },
          sent: [{ kind: "flood", channel: "telegram", count: 4 }],
          feeds: [
            { name: "EA & floods", ok: 10, failed: 1 },
            { name: "UKPN", ok: 11, failed: 0 },
          ],
          rounds: { made: 2000, expected: 2016 },
        }),
      ],
    ] as const)
      seen.push({ from, text, bareUrls: from === "link check" });
  });

  it("has no markup problems in any of them", () => {
    const problems = seen.flatMap((m) =>
      markupProblems(m.text, {
        limit: m.caption ? 1024 : 4096,
        bareUrls: m.bareUrls,
      }).map((p) => `${m.from}: ${p}`),
    );
    expect(problems).toEqual([]);
    expect(seen.length).toBeGreaterThan(40);
  });
});

describe("the markup check itself", () => {
  it("catches what Telegram would reject or show wrongly", () => {
    expect(markupProblems("<b>Fine</b> &amp; <i>fine</i>")).toEqual([]);
    expect(markupProblems("<b>open")).toContain("not closed: b");
    expect(markupProblems("<b><i>x</b></i>")).toContain(
      "</b> closes the wrong tag",
    );
    expect(markupProblems("<u>x</u>")).toContain(
      "tag <u> Telegram does not know",
    );
    expect(markupProblems("Mum & Dad")).toContain("& not written as &amp;");
    expect(markupProblems("1 < 2")).toContain("< not written as &lt;");
    expect(markupProblems("Mum &amp;amp; Dad")).toContain(
      "escaped twice: an entity shows as text",
    );
    expect(markupProblems("See https://gov.uk")).toContain(
      "a bare web address: links should be words",
    );
    expect(markupProblems("x".repeat(1025), { limit: 1024 })).toContain(
      "1025 characters, over 1024",
    );
    expect(markupProblems("Back: undefined")).toContain('shows "undefined"');
  });
});
