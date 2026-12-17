import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Channel } from "../src/channels/channel.js";
import {
  assertSandbox,
  openSandbox,
  resetSandbox,
  sandboxUrl,
} from "../src/sandbox/db.js";
import { fakeSource } from "../src/sandbox/fake-source.js";
import { runScenario, SCENARIOS } from "../src/sandbox/scenarios.js";
import { CHECKLIST } from "../src/sandbox/checklist.js";
import { testChannel } from "../src/sandbox/test-channel.js";
import { Tester } from "../src/sandbox/tester.js";
import { createTestDb } from "./helpers/test-db.js";

const fixture = (path: string) =>
  readFileSync(new URL(`./fixtures/${path}`, import.meta.url), "utf8");

/** Offline: postcodes.io and EA flood areas from saved answers; anything else fails. */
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
  // River gauges are not saved for these areas: none found.
  if (url.pathname.startsWith("/flood-monitoring/id/stations"))
    return new Response(JSON.stringify({ items: [] }));
  throw new Error(`Offline test: unexpected request ${url.href}`);
}) as typeof fetch;

const ME = "999";

function telegram() {
  const sent: { to: string; text: string; buttons?: unknown }[] = [];
  const channel: Channel = {
    name: "telegram",
    async send(to, text, buttons) {
      sent.push({ to, text, buttons });
    },
  };
  return { sent, channel };
}

let base: string;
let working: pg.Client;
let sandbox: pg.Pool;

beforeAll(async () => {
  // The "working" database of this test, and the sandbox made beside it.
  base = await createTestDb("sandbox_working");
  working = new pg.Client({ connectionString: base });
  await working.connect();
  const { migrate } = await import("../src/db/migrate.js");
  await migrate(working);
  sandbox = await openSandbox(base);
}, 60_000);

afterAll(async () => {
  await working?.end();
  await sandbox?.end();
});

describe("the sandbox database", () => {
  it("is the working database's name plus _sandbox, on the same server", () => {
    expect(sandboxUrl("postgres://u:p@localhost:5432/postcode_alert")).toBe(
      "postgres://u:p@localhost:5432/postcode_alert_sandbox",
    );
    expect(() => sandboxUrl("postgres://u:p@localhost/x_sandbox")).toThrow(
      "sandbox already",
    );
    expect(() => sandboxUrl("postgres://u:p@localhost/")).toThrow(
      "names no database",
    );
  });

  it("refuses to reset or play anything in the working database", async () => {
    await working.query(
      "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', 'real person')",
    );
    await expect(assertSandbox(working)).rejects.toThrow(
      "not a sandbox database",
    );
    await expect(resetSandbox(working)).rejects.toThrow("not a sandbox");
    const { channel } = telegram();
    await expect(
      runScenario(working, SCENARIOS[0]!, {
        chat: ME,
        channel,
        fetchFn: offline,
      }),
    ).rejects.toThrow("not a sandbox");
    const users = await working.query("SELECT channel_user_id FROM users");
    expect(users.rows).toEqual([{ channel_user_id: "real person" }]);
  });

  it("is a database of its own", async () => {
    const c = await sandbox.connect();
    try {
      const name = await c.query<{ n: string }>(
        "SELECT current_database() AS n",
      );
      // The real database's name with _sandbox added.
      expect(name.rows[0]!.n).toBe(
        `${new URL(base).pathname.slice(1)}_sandbox`,
      );
      expect(name.rows[0]!.n).toMatch(
        /^postcode_alert_test_sandbox_working(_w\d+)?_sandbox$/,
      );
    } finally {
      c.release();
    }
  });
});

describe("test messages", () => {
  it("go only to the maintainer, marked [TEST], with only the help button", async () => {
    const { sent, channel } = telegram();
    const test = testChannel(channel, ME);
    await test.send(ME, "Flood Warning", [
      [{ text: "What help can I get?", data: "help" }],
      [{ text: "Is this my house?", data: "home:12" }],
    ]);
    expect(sent).toEqual([
      {
        to: ME,
        text: "[TEST] Flood Warning",
        buttons: [[{ text: "What help can I get?", data: "help" }]],
      },
    ]);
    await expect(test.send("someone else", "x")).rejects.toThrow(
      "only go to the maintainer",
    );
  });

  it("use the replaced answer only for its own address", async () => {
    const asked: string[] = [];
    const real = (async (u: string | URL | Request) => {
      asked.push(String(u));
      return new Response("live");
    }) as typeof fetch;
    const source = fakeSource({ "https://example.org/feed": "fake" }, real);
    expect(
      await (await source.fetch("https://example.org/feed?x=1")).text(),
    ).toBe("fake");
    expect(await (await source.fetch("https://example.org/other")).text()).toBe(
      "live",
    );
    expect([...source.used]).toEqual(["https://example.org/feed"]);
    expect(asked).toEqual(["https://example.org/other"]);
  });
});

async function play(id: string, now?: Date) {
  const scenario = SCENARIOS.find((s) => s.id === id)!;
  const { sent, channel } = telegram();
  const c = await sandbox.connect();
  try {
    const result = await runScenario(c, scenario, {
      chat: ME,
      channel: testChannel(channel, ME),
      fetchFn: offline,
      now,
    });
    return { result, texts: sent.map((m) => m.text) };
  } finally {
    c.release();
  }
}

describe("flood scenarios, from EA's answer to the message", () => {
  it("every checklist scenario exists", () => {
    for (const item of CHECKLIST.filter((i) => i.scenario))
      expect(SCENARIOS.map((s) => s.id)).toContain(item.scenario);
  });

  it("sends a new Flood Warning for the test place", async () => {
    const { result, texts } = await play("flood_warning");
    expect(result).toEqual({ sent: 1, held: 0, failed: 0 });
    expect(texts[0]).toMatch(/^\[TEST\] /);
    expect(texts[0]).toContain("Flood Warning");
    expect(texts[0]).toContain("Test place");
    expect(texts[0]).toContain("Tidal Thames at Westminster");
  });

  it("sends a new Flood Alert for the wide area", async () => {
    const { result, texts } = await play("flood_alert");
    expect(result.sent).toBe(1);
    expect(texts[0]).toContain("Flood Alert");
  });

  it("plays the earlier steps silently and sends only the change", async () => {
    const raised = await play("flood_raised");
    expect(raised.texts).toHaveLength(1);
    expect(raised.texts[0]).toMatch(/raised/i);
    const lowered = await play("flood_lowered");
    expect(lowered.texts[0]).toMatch(/lowered/i);
    const removed = await play("flood_removed");
    expect(removed.texts[0]).toMatch(/removed/i);
  });

  it("breaks through quiet hours for Severe only", async () => {
    expect((await play("flood_severe_quiet")).result).toMatchObject({
      sent: 1,
      held: 0,
    });
    expect((await play("flood_quiet_held")).result).toEqual({
      sent: 0,
      held: 1,
      failed: 0,
    });
  });

  it("starts every scenario clean", async () => {
    await play("flood_warning");
    await play("flood_warning");
    const c = await sandbox.connect();
    try {
      const users = await c.query("SELECT 1 FROM users");
      expect(users.rowCount).toBe(1);
    } finally {
      c.release();
    }
  });
});

describe("every other source, from its answer to the message", () => {
  const first = async (id: string, now?: Date) => {
    const { result, texts } = await play(id, now);
    expect(result.failed).toBe(0);
    return { result, text: texts[texts.length - 1] ?? "" };
  };

  it("Met Office warnings: new, raised, cancelled", async () => {
    for (const level of ["yellow", "amber", "red"]) {
      const { result, text } = await first(`weather_${level}`);
      expect(result.sent).toBe(1);
      expect(text).toMatch(/^\[TEST\] /);
      expect(text.toLowerCase()).toContain(level);
    }
    expect((await first("weather_raised")).text).toMatch(/raised/i);
    expect((await first("weather_cancelled")).text).toMatch(/cancelled/i);
  });

  it("UKHSA cold and heat alerts", async () => {
    const amber = await first("cold_amber");
    expect(amber.text).toContain("Amber cold-health alert: Test place");
    expect(amber.text).toContain("Cold Weather Payment");
    expect((await first("cold_raised")).text).toContain(
      "Raised from Amber to Red",
    );
    expect((await first("cold_new_dates")).text).toContain("New dates");
    expect((await first("cold_ended")).text).toContain("has ended");
    expect((await first("cold_yellow")).result.sent).toBe(0);
    const heat = await first("heat_amber");
    expect(heat.text).toContain("heat-health alert");
    expect(heat.text).not.toContain("Cold Weather Payment");
  });

  it("UKPN power cuts: cut, new time, restored, planned", async () => {
    const cut = await first("power_cut");
    expect(cut.result.sent).toBe(1);
    expect(cut.text).toContain("SW1A 1AA");
    expect(cut.text).toContain("105");
    for (const id of ["power_etr", "power_restored", "power_planned"])
      expect((await first(id)).result.sent).toBe(1);
  });

  it("DEFRA air pollution", async () => {
    const air = await first("air_high");
    expect(air.result.sent).toBe(1);
    expect(air.text).toContain("High");
  });

  it("GOV.UK Emergency Alerts for the test place's district", async () => {
    const alert = await first("emergency");
    expect(alert.result.sent).toBe(1);
    expect(alert.text).toContain("PostcodeAlert test");
  });

  it("the monthly check-in, in the daytime", async () => {
    const noon = new Date();
    noon.setUTCHours(12, 0, 0, 0);
    expect((await first("checkin", noon)).result.sent).toBe(1);
  });

  it("feed down and back, new user", async () => {
    expect((await first("feed_down")).text).toContain(
      "Feed down: Environment Agency flood warnings",
    );
    const back = await play("feed_back");
    expect(back.texts).toHaveLength(1);
    expect(back.texts[0]).toContain("Feed working again");
    expect((await first("new_user")).text).toBe(
      "[TEST] <b>👤 New user: 1 postcode (England)</b>\nPeople receiving alerts now: 1, not counting you.",
    );
  });
});

describe("the /test checklist", () => {
  it("marks items, takes a bug note, and counts", async () => {
    const posted: string[] = [];
    const { channel } = telegram();
    const tester = new Tester(sandbox, {
      chat: ME,
      channel,
      post: async (r) => {
        posted.push(r.text);
      },
    });
    await tester.callback("t:clear!");
    expect((await tester.menu()).text).toMatch(
      new RegExp(`^🧪 Test plan: 0 of ${CHECKLIST.length} checked`),
    );
    await tester.callback("t:ok:add_postcode");
    const bug = await tester.callback("t:bug:status_one");
    expect(bug.reply?.forceReply).toBe(true);
    const card = await tester.note(bug.reply!.text, "Air line missing");
    expect(card?.text).toContain("❌ Marked bug: Air line missing");
    expect((await tester.menu()).text).toMatch(
      /^🧪 Test plan: 2 of \d+ checked \(✅ 1, ❌ 1\)/,
    );
    // Not a reply to the prompt: not a note.
    expect(await tester.note("Some other message", "SW1A 1AA")).toBeNull();
    // A stale or unknown button does nothing.
    expect(await tester.callback("t:ok:no_such_item")).toEqual({});
  });
});
