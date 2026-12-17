import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Channel } from "../src/channels/channel.js";
import { RecipientGoneError } from "../src/channels/channel.js";
import { pollHealthAlerts } from "../src/ingest/poll-ukhsa.js";
import {
  fetchHealthAlerts,
  normaliseHealthAlerts,
  plainText,
} from "../src/ingest/ukhsa-health-alerts.js";
import {
  healthAlertsFor,
  notifyHealthAlerts,
} from "../src/notify/health-alerts.js";
import { inSeason } from "../src/ingest/ukhsa-health-alerts.js";
import { statusMessage } from "../src/messages/status.js";
import { postcodeStatus } from "../src/status.js";
import { freshTestDb } from "./helpers/test-db.js";

const fixture = (name: string) =>
  readFileSync(
    new URL(`./fixtures/ukhsa-health-alerts/${name}`, import.meta.url),
    "utf8",
  );
const COLD_LIST = JSON.parse(fixture("cold-list-2026-12-17.json")) as Record<
  string,
  unknown
>[];
const COLD_LONDON = JSON.parse(
  fixture("cold-london-2026-12-17.json"),
) as Record<string, unknown>;

/**
 * A fake UKHSA built from the real answers of 17 Dec (all green). No alert was in force
 * then, so an alert for London is made by changing only status, risk score and dates.
 */
function ukhsa(
  london: { status: string; start?: string; end?: string } | null,
  options: { kind?: string; failDetail?: boolean } = {},
) {
  const asked: string[] = [];
  const fetchFn = (async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname;
    asked.push(path);
    const kind = options.kind ?? "cold";
    if (path === `/api/proxy/alerts/v1/${kind}`)
      return new Response(
        JSON.stringify(
          COLD_LIST.map((r) =>
            r.geography_code === "E12000007" && london
              ? { ...r, status: london.status }
              : r,
          ),
        ),
      );
    if (path === `/api/proxy/alerts/v1/${kind}/E12000007` && london) {
      if (options.failDetail)
        return new Response(fixture("unknown-region-500.txt"), { status: 500 });
      return new Response(
        JSON.stringify({
          ...COLD_LONDON,
          status: london.status,
          risk_score: 11,
          text: "<p>Significant impacts are likely.</p><ul><li>Rise in deaths</li><li>Pressure on services</li></ul>",
          period_start: london.start ?? "2027-01-05T09:00:00Z",
          period_end: london.end ?? "2027-01-09T09:00:00Z",
        }),
      );
    }
    throw new Error(`Unexpected request ${path}`);
  }) as typeof fetch;
  return { fetchFn, asked };
}

const JAN_4 = new Date("2027-01-04T10:00:00Z");

describe("fetchHealthAlerts", () => {
  it("reads all 9 regions of the real list, asking for no detail when all are green", async () => {
    const { fetchFn, asked } = ukhsa(null);
    const alerts = await fetchHealthAlerts("cold", fetchFn);
    expect(alerts).toHaveLength(9);
    expect(alerts.map((a) => a.region)).toContain("Yorkshire and The Humber");
    expect(alerts.every((a) => a.level === null)).toBe(true);
    expect(asked).toEqual(["/api/proxy/alerts/v1/cold"]);
  });

  it("reads the detail of a region with an alert", async () => {
    const alerts = await fetchHealthAlerts(
      "cold",
      ukhsa({ status: "Amber" }).fetchFn,
    );
    expect(alerts.find((a) => a.region === "London")).toMatchObject({
      level: "amber",
      detail: {
        riskScore: 11,
        text: "Significant impacts are likely.\n• Rise in deaths\n• Pressure on services",
        periodStart: new Date("2027-01-05T09:00:00Z"),
      },
    });
  });

  it("reads the real heat answers, with times in +01:00", async () => {
    const heat = fixture("heat-list-2026-12-17.json");
    const alerts = await fetchHealthAlerts(
      "heat",
      (async () => new Response(heat)) as typeof fetch,
    );
    expect(alerts).toHaveLength(9);
    const detail = JSON.parse(fixture("heat-london-2026-12-17.json")) as {
      period_end: string;
    };
    expect(new Date(detail.period_end).toISOString()).toBe(
      "2026-08-18T08:00:00.000Z",
    );
  });

  it("stops on an error, an unknown status or region, or a short list", async () => {
    await expect(
      fetchHealthAlerts(
        "cold",
        ukhsa({ status: "Amber" }, { failDetail: true }).fetchFn,
      ),
    ).rejects.toThrow("HTTP 500");
    await expect(
      fetchHealthAlerts("cold", ukhsa({ status: "Purple" }).fetchFn),
    ).rejects.toThrow("unknown status Purple");
    const renamed = COLD_LIST.map((r) =>
      r.geography_code === "E12000003"
        ? { ...r, geography_name: "Yorkshire" }
        : r,
    );
    await expect(
      fetchHealthAlerts(
        "cold",
        (async () => new Response(JSON.stringify(renamed))) as typeof fetch,
      ),
    ).rejects.toThrow("unknown region E12000003 Yorkshire");
    await expect(
      fetchHealthAlerts(
        "cold",
        (async () =>
          new Response(JSON.stringify(COLD_LIST.slice(1)))) as typeof fetch,
      ),
    ).rejects.toThrow("8 regions instead of 9");
    await expect(
      fetchHealthAlerts(
        "cold",
        (async () => new Response("<html>Maintenance</html>")) as typeof fetch,
      ),
    ).rejects.toThrow("not answer in JSON");
  });
});

describe("normaliseHealthAlerts", () => {
  it("ends green regions and alerts past their end, keeps the rest", async () => {
    const alerts = await fetchHealthAlerts(
      "cold",
      ukhsa({ status: "Red" }).fetchFn,
    );
    const events = normaliseHealthAlerts(alerts, JAN_4);
    expect(events.filter((e) => e.status === "active")).toEqual([
      expect.objectContaining({
        source: "ukhsa_cold",
        sourceId: "E12000007",
        type: "cold_health",
        severity: "red",
        title: "London",
        validTo: new Date("2027-01-09T09:00:00Z"),
      }),
    ]);
    expect(
      normaliseHealthAlerts(alerts, new Date("2027-01-10T00:00:00Z")).every(
        (e) => e.status === "ended",
      ),
    ).toBe(true);
  });

  it("turns UKHSA's HTML into plain lines", () => {
    expect(plainText(COLD_LONDON.text as string)).toBe(
      "Little impact observed on health, healthcare services and social care provision. Business as usual.",
    );
  });
});

// Sending, against the database.

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("ukhsa_alerts");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query("TRUNCATE users, events, feed_health CASCADE");
});

async function person(
  places: { postcode: string; country: string; region: string | null }[],
  quiet = false,
): Promise<string> {
  const chat = `chat-${Math.random()}`;
  const user = await db.query<{ id: string }>(
    `INSERT INTO users (channel, channel_user_id, quiet_hours_start, quiet_hours_end)
     VALUES ('telegram', $1, $2, $3) RETURNING id`,
    [chat, quiet ? "00:00" : null, quiet ? "23:59" : null],
  );
  for (const [i, p] of places.entries()) {
    await db.query(
      `INSERT INTO subscriptions (user_id, postcode, label, location, district, country, region)
       VALUES ($1, $2, $3, ST_MakePoint(-0.14, 51.5)::geography, split_part($2, ' ', 1), $4, $5)`,
      [
        user.rows[0]!.id,
        p.postcode,
        i === 0 ? "Home" : "Work",
        p.country,
        p.region,
      ],
    );
  }
  return chat;
}

function inbox(blocked: string[] = []) {
  const sent: { to: string; text: string }[] = [];
  const channel: Channel = {
    name: "test",
    async send(to, text) {
      if (blocked.includes(to)) throw new RecipientGoneError("blocked");
      sent.push({ to, text });
    },
  };
  return { sent, channels: { telegram: channel } };
}

async function round(
  london: { status: string; start?: string; end?: string } | null,
  now = JAN_4,
  box = inbox(),
) {
  const poll = await pollHealthAlerts(db, "cold", ukhsa(london).fetchFn, now);
  expect(poll.ok).toBe(true);
  const result = await notifyHealthAlerts(db, { channels: box.channels, now });
  return { box, result };
}

const LONDON = { postcode: "SW1A 1AA", country: "England", region: "London" };

describe("notifyHealthAlerts", () => {
  it("sends an amber alert once to everyone in the region, with what to do", async () => {
    const me = await person([LONDON, { ...LONDON, postcode: "EC1A 1BB" }]);
    const leeds = await person([
      {
        postcode: "LS1 3EX",
        country: "England",
        region: "Yorkshire and The Humber",
      },
    ]);
    const { box, result } = await round({ status: "Amber" });
    expect(result).toEqual({ sent: 1, held: 0, failed: 0 });
    expect(box.sent.map((m) => m.to)).toEqual([me]);
    expect(box.sent.map((m) => m.to)).not.toContain(leeds);
    const text = box.sent[0]!.text;
    expect(text.split("\n").slice(0, 2)).toEqual([
      "<b>🟠 Amber cold-health alert: Home, Work</b>",
      "London · SW1A 1AA, EC1A 1BB · from 09:00 tomorrow to 09:00 Sat 9 Jan",
    ]);
    expect(text).toContain("Significant impacts are likely.\n• Rise in deaths");
    expect(text).toContain(
      "• Heat the rooms you use most, like your living room and bedroom, to at least 18°C if you can",
    );
    expect(text).toContain("Cold Weather Payment");
    expect(text).toContain(
      '<a href="https://ukhsa-dashboard.data.gov.uk/weather-health-alerts/cold/london">Details on UKHSA</a>',
    );
    expect(text).toContain(
      "<i>UK Health Security Agency · Open Government Licence v3.0</i>",
    );

    const again = await round({ status: "Amber" });
    expect(again.box.sent).toEqual([]);
  });

  it("keeps a yellow alert out of messages, and says when it is raised", async () => {
    await person([LONDON]);
    expect((await round({ status: "Yellow" })).box.sent).toEqual([]);
    const raised = await round({ status: "Amber" });
    expect(raised.box.sent[0]!.text).toMatch(
      /^<b>🟠 Amber cold-health alert: Home<\/b>\nLondon · /,
    );
    const red = await round({ status: "Red" });
    expect(red.box.sent[0]!.text).toMatch(
      /^<b>🔺 Raised from Amber to Red: cold-health alert, Home<\/b>\nLondon · SW1A 1AA/,
    );
    expect(red.box.sent[0]!.text).toContain(
      "\nA significant risk to life, even for healthy people.\n",
    );
    const lowered = await round({ status: "Yellow" });
    expect(lowered.box.sent[0]!.text).toMatch(
      /^<b>🔻 Lowered from Red to Yellow: cold-health alert, Home<\/b>/,
    );
    expect(lowered.box.sent[0]!.text).not.toContain("What to do");
  });

  it("says when the dates change, and when an alert ends early", async () => {
    // The database stamps an end with its own clock, so this test runs on the real time.
    const now = new Date();
    const day = (n: number) =>
      new Date(now.getTime() + n * 86_400_000).toISOString();
    await person([LONDON]);
    await round({ status: "Amber", start: day(1), end: day(4) }, now);
    const longer = await round(
      { status: "Amber", start: day(1), end: day(6) },
      now,
    );
    expect(longer.box.sent[0]!.text.split("\n")[0]).toBe(
      "<b>🟠 New dates: Amber cold-health alert, Home</b>",
    );
    expect(longer.box.sent[0]!.text).not.toContain("What to do");
    const over = await round(null, now);
    expect(over.box.sent[0]!.text).toMatch(
      /^<b>✅ The Cold-Health Alert has ended: Home<\/b>\nLondon · SW1A 1AA/,
    );
    expect(over.box.sent).toHaveLength(1);
    // Said once only.
    expect((await round(null, now)).box.sent).toEqual([]);
  });

  it("does not say an alert ended to someone who never heard of it", async () => {
    const now = new Date();
    const day = (n: number) =>
      new Date(now.getTime() + n * 86_400_000).toISOString();
    await person([LONDON], true); // quiet all day: the alert is held
    await round({ status: "Amber", start: day(1), end: day(4) }, now);
    const over = await round(null, now);
    expect(over.box.sent).toEqual([]);
    expect(over.result).toEqual({ sent: 0, held: 0, failed: 0 });
  });

  it("says nothing when an alert simply runs out", async () => {
    await person([LONDON]);
    await round({ status: "Amber" });
    const after = new Date("2027-01-09T09:10:00Z");
    expect((await round({ status: "Amber" }, after)).box.sent).toEqual([]);
    expect((await round(null, after)).box.sent).toEqual([]);
  });

  it("tries again after a failed send, then sends once", async () => {
    const me = await person([LONDON]);
    const down: Channel = {
      name: "test",
      async send() {
        throw new Error("network down");
      },
    };
    const failed = await notifyHealthAlerts(db, {
      channels: { telegram: down },
      now: JAN_4,
    });
    // Nothing yet: the alert is not in the database before the first poll.
    expect(failed).toEqual({ sent: 0, held: 0, failed: 0 });
    await pollHealthAlerts(
      db,
      "cold",
      ukhsa({ status: "Amber" }).fetchFn,
      JAN_4,
    );
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(
        await notifyHealthAlerts(db, {
          channels: { telegram: down },
          now: JAN_4,
        }),
      ).toEqual({ sent: 0, held: 0, failed: 1 });
    } finally {
      console.warn = warn;
    }
    const box = inbox();
    expect(
      await notifyHealthAlerts(db, { channels: box.channels, now: JAN_4 }),
    ).toEqual({ sent: 1, held: 0, failed: 0 });
    expect(box.sent.map((m) => m.to)).toEqual([me]);
    expect((await round({ status: "Amber" })).box.sent).toEqual([]);
  });

  it("puts the help button under an alert, not under 'it has ended', and counts each as cold-health", async () => {
    await person([LONDON]);
    await db.query("DELETE FROM sent_messages");
    const buttons: unknown[] = [];
    const box: Channel = {
      name: "test",
      async send(_to, _text, b) {
        buttons.push(b);
      },
    };
    const now = new Date();
    const day = (n: number) =>
      new Date(now.getTime() + n * 86_400_000).toISOString();
    await pollHealthAlerts(
      db,
      "cold",
      ukhsa({ status: "Amber", start: day(1), end: day(4) }).fetchFn,
      now,
    );
    await notifyHealthAlerts(db, { channels: { telegram: box }, now });
    await pollHealthAlerts(db, "cold", ukhsa(null).fetchFn, now);
    await notifyHealthAlerts(db, { channels: { telegram: box }, now });

    expect(buttons).toEqual([
      [[{ text: "What help can I get?", data: "help" }]],
      undefined,
    ]);
    const kinds = await db.query<{ kind: string }>(
      "SELECT kind FROM sent_messages",
    );
    expect(kinds.rows.map((r) => r.kind)).toEqual([
      "cold_health",
      "cold_health",
    ]);
  });

  it("waits for the end of quiet hours, even when red", async () => {
    await person([LONDON], true);
    const { result, box } = await round({ status: "Red" });
    expect(result.held).toBe(1);
    expect(box.sent).toEqual([]);
  });

  it("sends nothing outside England, and keeps going past someone who blocked the bot", async () => {
    await person([{ postcode: "CF10 1AA", country: "Wales", region: null }]);
    const gone = await person([LONDON]);
    const stays = await person([LONDON]);
    const box = inbox([gone]);
    await round({ status: "Amber" }, JAN_4, box);
    expect(box.sent.map((m) => m.to)).toEqual([stays]);
  });

  it("lists alerts in force for /status, worst first", async () => {
    await person([LONDON]);
    await round({ status: "Yellow" });
    const sub = await db.query<{ id: string }>("SELECT id FROM subscriptions");
    expect(await healthAlertsFor(db, sub.rows[0]!.id, JAN_4)).toEqual([
      {
        alert: "cold",
        level: "yellow",
        validFrom: new Date("2027-01-05T09:00:00Z"),
        validTo: new Date("2027-01-09T09:00:00Z"),
      },
    ]);
  });

  it("changes nothing when UKHSA is down", async () => {
    await person([LONDON]);
    await round({ status: "Amber" });
    const down = await pollHealthAlerts(
      db,
      "cold",
      ukhsa({ status: "Amber" }, { failDetail: true }).fetchFn,
      JAN_4,
    );
    expect(down.ok).toBe(false);
    const active = await db.query(
      "SELECT 1 FROM events WHERE source = 'ukhsa_cold' AND status = 'active'",
    );
    expect(active.rowCount).toBe(1);
  });
});

describe("/status", () => {
  async function statusOf(chat: string, now: Date) {
    const ids = await db.query<{ sub: string; user_id: string }>(
      `SELECT s.id AS sub, u.id AS user_id FROM subscriptions s JOIN users u ON u.id = s.user_id
       WHERE u.channel_user_id = $1`,
      [chat],
    );
    const row = ids.rows[0]!;
    const status = await postcodeStatus(db, row.sub, row.user_id, now);
    return statusMessage(status!, now).split("\n");
  }

  it("shows a yellow alert, which is not sent as a message", async () => {
    const me = await person([LONDON]);
    await round({ status: "Yellow" });
    await pollHealthAlerts(
      db,
      "heat",
      ukhsa(null, { kind: "heat" }).fetchFn,
      JAN_4,
    );
    const lines = await statusOf(me, JAN_4);
    expect(lines).toContain(
      "🟡 <b>Cold-health alert: Yellow</b>, from 09:00 tomorrow until 09:00 Sat 9 Jan",
    );
    // Heat is out of season and quiet: no line.
    expect(lines.some((l) => l.includes("Heat-health"))).toBe(false);
  });

  it("says none in season, says when UKHSA is not responding, and leaves out Wales", async () => {
    const me = await person([LONDON]);
    const wales = await person([
      { postcode: "CF10 1AA", country: "Wales", region: null },
    ]);
    expect(await statusOf(me, JAN_4)).toContain(
      "⚪ Cold-health alert: no data right now (UKHSA not responding)",
    );
    // Feed health is stamped with the real clock: move it to just before "now".
    await round(null);
    await db.query("UPDATE feed_health SET last_success_at = $1", [
      new Date(JAN_4.getTime() - 60_000),
    ]);
    expect(await statusOf(me, JAN_4)).toContain("🟢 Cold-health alert: none");
    expect(
      (await statusOf(wales, JAN_4)).some((l) => l.includes("Cold-health")),
    ).toBe(false);
  });

  it("knows the seasons", () => {
    expect(inSeason("cold", "2026-11-01")).toBe(true);
    expect(inSeason("cold", "2027-03-31")).toBe(true);
    expect(inSeason("cold", "2027-04-01")).toBe(false);
    expect(inSeason("heat", "2027-06-01")).toBe(true);
    expect(inSeason("heat", "2027-10-01")).toBe(false);
  });
});
