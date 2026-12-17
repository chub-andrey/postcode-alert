import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Channel } from "../src/channels/channel.js";
import {
  fetchMetOfficeFeed,
  fetchMetOfficeWarnings,
  type MetOfficeFeature,
  normaliseMetOfficeWarning,
  parseMetOfficeFeed,
  parseMetOfficeWarnings,
} from "../src/ingest/met-office-warnings.js";
import {
  newMetOfficePollState,
  pollMetOfficeWarnings,
} from "../src/ingest/poll-met-office.js";
import { notifyWeather } from "../src/notify/weather.js";
import { freshTestDb } from "./helpers/test-db.js";

const fixture = (name: string) =>
  readFileSync(
    new URL(`./fixtures/met-office/${name}`, import.meta.url),
    "utf8",
  );
const FEED = fixture("feed-no-warnings-2026-12-16.xml");
const NONE = fixture("issued-no-warnings-2026-12-16.json");
const ISSUED_URL =
  "https://data.hub.api.metoffice.gov.uk/nswws/v1.1/objects/issued/ceaab482-fd2d-431c-91bb-a835044765bc/";

// Thursday 17 Dec 2026, 10:00 UK time (UTC in winter).
const NOW = new Date("2026-12-17T10:00:00Z");

/** A square of about 20 km around a point, as a Met Office MultiPolygon. */
function square(lon: number, lat: number, d = 0.15) {
  return {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [lon - d, lat - d],
          [lon + d, lat - d],
          [lon + d, lat + d],
          [lon - d, lat + d],
          [lon - d, lat - d],
        ],
      ],
    ],
  };
}

// No warning was in force when the fixtures were saved (16 Dec 2026), so warnings are built
// here from the fields the Met Office documents. The wording is ours, not the Met Office's.
const OSWESTRY = { lon: -3.0, lat: 52.76 };
function warning(
  props: Partial<MetOfficeFeature["properties"]> = {},
  geometry: unknown = square(OSWESTRY.lon, OSWESTRY.lat),
): MetOfficeFeature {
  return {
    type: "Feature",
    geometry: geometry as MetOfficeFeature["geometry"],
    properties: {
      warningId: "7f9b2c1e-0000-4000-8000-000000000001",
      warningVersion: "1.0",
      warningLevel: "YELLOW",
      warningStatus: "ISSUED",
      warningImpact: 2,
      warningLikelihood: 3,
      weatherType: ["WIND"],
      validFromDate: "2026-12-18T06:00:00Z",
      validToDate: "2026-12-18T21:00:00Z",
      issuedDate: "2026-12-17T09:30:00Z",
      modifiedDate: "2026-12-17T09:30:00Z",
      warningHeadline: "Test headline: strong winds may cause disruption.",
      whatToExpect: [
        "Test line one: delays to travel are possible.",
        "Test line two: some short power cuts may occur.",
      ],
      warningFurtherDetails: "Test further details.",
      affectedAreas: [],
      ...props,
    },
  };
}

const issued = (...features: MetOfficeFeature[]) =>
  JSON.stringify({ type: "FeatureCollection", features });

describe("Met Office feed and warnings", () => {
  it("reads the real feed's link to the current warnings", () => {
    expect(parseMetOfficeFeed(FEED)).toEqual({
      issuedUrl: ISSUED_URL,
      updated: new Date("2026-12-12T10:00:00Z"),
    });
  });

  it("reads a real empty list of warnings", () => {
    expect(parseMetOfficeWarnings(NONE)).toEqual([]);
  });

  it("throws on a feed that changed shape", () => {
    expect(() => parseMetOfficeFeed("<html></html>")).toThrow(/not an Atom/);
    expect(() =>
      parseMetOfficeFeed(FEED.replace('rel="related"', 'rel="other"')),
    ).toThrow(/no link/);
    expect(() => parseMetOfficeWarnings('{"features": []}')).toThrow(
      /FeatureCollection/,
    );
    const broken = warning();
    delete (broken.properties as Partial<MetOfficeFeature["properties"]>)
      .validToDate;
    expect(() => parseMetOfficeWarnings(issued(broken))).toThrow(
      /missing validToDate/,
    );
  });

  it("sends the key in the apikey header, and only to the Met Office", async () => {
    const seen: { url: string; key: string | null }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({
        url,
        key: new Headers(init?.headers).get("apikey"),
      });
      return new Response(FEED);
    }) as typeof fetch;

    await fetchMetOfficeFeed("test-key", fetchFn);
    expect(seen).toEqual([
      {
        url: "https://data.hub.api.metoffice.gov.uk/nswws/v1.1/objects/feed",
        key: "test-key",
      },
    ]);
    await expect(
      fetchMetOfficeWarnings(
        "https://example.com/issued/",
        "test-key",
        fetchFn,
      ),
    ).rejects.toThrow(/refusing to send the API key to example.com/);
    expect(seen).toHaveLength(1);
  });

  it("throws on HTTP errors and timeouts", async () => {
    const forbidden = (async () =>
      new Response("", { status: 403 })) as typeof fetch;
    await expect(fetchMetOfficeFeed("bad", forbidden)).rejects.toThrow(
      /HTTP 403/,
    );
    const slow = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal!.reason),
        ),
      )) as typeof fetch;
    await expect(fetchMetOfficeFeed("k", slow, 10)).rejects.toThrow(
      /timed out after 10 ms/,
    );
  });

  it("normalises a warning", () => {
    const event = normaliseMetOfficeWarning(
      warning({ warningLevel: "AMBER", weatherType: ["RAIN", "WIND"] }),
    );
    expect(event).toMatchObject({
      source: "met_office",
      sourceId: "7f9b2c1e-0000-4000-8000-000000000001",
      type: "weather",
      severity: "amber",
      status: "active",
      title: "Amber warning of rain and wind",
      details:
        "Test headline: strong winds may cause disruption.\nTest line one: delays to travel are possible.\nTest line two: some short power cuts may occur.\nTest further details.",
      validFrom: new Date("2026-12-18T06:00:00Z"),
      validTo: new Date("2026-12-18T21:00:00Z"),
      revision: "1.0",
    });
  });

  it("throws on a level, weather type or time it does not know", () => {
    expect(() =>
      normaliseMetOfficeWarning(warning({ warningLevel: "PURPLE" })),
    ).toThrow(/level PURPLE/);
    expect(() =>
      normaliseMetOfficeWarning(warning({ weatherType: ["HAIL"] })),
    ).toThrow(/weather type HAIL/);
    expect(() =>
      normaliseMetOfficeWarning(
        warning({ validFromDate: "2026-12-18T06:00:00" }),
      ),
    ).toThrow(/no time zone/);
  });
});

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("met_office");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query("TRUNCATE users, events, feed_health CASCADE");
});

/** A Met Office API stand-in: the feed points at a snapshot that changes when told to. */
function metOffice() {
  let snapshot = 0;
  let body = NONE;
  const calls: string[] = [];
  const fetchFn = (async (url: string) => {
    calls.push(url.includes("/feed") ? "feed" : "issued");
    if (url.includes("/feed")) {
      return new Response(
        FEED.replace(
          ISSUED_URL,
          ISSUED_URL.replace("ceaab482", `0000000${snapshot}`),
        ),
      );
    }
    return new Response(body);
  }) as typeof fetch;
  return {
    fetchFn,
    calls,
    publish(...features: MetOfficeFeature[]) {
      body = issued(...features);
      snapshot++;
    },
    fail() {
      body = "not json";
      snapshot++;
    },
  };
}

let nextUser = 1;
async function subscribe(
  where = OSWESTRY,
  quiet?: [string, string],
): Promise<string> {
  const chat = `weather-${nextUser++}`;
  const user = await db.query<{ id: string }>(
    `INSERT INTO users (channel, channel_user_id, quiet_hours_start, quiet_hours_end)
     VALUES ('telegram', $1, $2, $3) RETURNING id`,
    [chat, quiet?.[0] ?? null, quiet?.[1] ?? null],
  );
  await db.query(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district, country)
     VALUES ($1, 'SY10 8PG', 'Home', ST_MakePoint($2, $3)::geography, 'SY10', 'England')`,
    [user.rows[0]!.id, where.lon, where.lat],
  );
  return chat;
}

/** Buttons under each message sent, in order (kept apart so `sent` stays simple). */
let buttonsSent: unknown[] = [];

async function notify(now = NOW, down = false) {
  const sent: { to: string; text: string }[] = [];
  const channel: Channel = {
    name: "test",
    async send(to, text, buttons) {
      if (down) throw new Error("network down");
      sent.push({ to, text });
      buttonsSent.push(buttons);
    },
  };
  const result = await notifyWeather(db, {
    channels: { telegram: channel },
    now,
  });
  return { ...result, sent };
}

describe("pollMetOfficeWarnings", () => {
  it("fetches the warnings only when the feed points at a new list", async () => {
    const api = metOffice();
    const state = newMetOfficePollState();
    const clock = () => NOW.getTime();
    api.publish(warning());

    await pollMetOfficeWarnings(db, "k", state, api.fetchFn, clock);
    await pollMetOfficeWarnings(db, "k", state, api.fetchFn, clock);

    expect(api.calls).toEqual(["feed", "issued", "feed"]);
    const events = await db.query(
      "SELECT severity, status FROM events WHERE source = 'met_office'",
    );
    expect(events.rows).toEqual([{ severity: "yellow", status: "active" }]);
  });

  it("ends a warning as soon as the Met Office list drops it", async () => {
    const api = metOffice();
    const state = newMetOfficePollState();
    api.publish(warning());
    await pollMetOfficeWarnings(db, "k", state, api.fetchFn);
    api.publish();

    await pollMetOfficeWarnings(db, "k", state, api.fetchFn);

    const events = await db.query(
      "SELECT status FROM events WHERE source = 'met_office'",
    );
    expect(events.rows).toEqual([{ status: "ended" }]);
  });

  it("keeps warnings and records the failure when the list is broken", async () => {
    const api = metOffice();
    const state = newMetOfficePollState();
    api.publish(warning());
    await pollMetOfficeWarnings(db, "k", state, api.fetchFn);
    api.fail();

    const result = await pollMetOfficeWarnings(db, "k", state, api.fetchFn);

    expect(result.ok).toBe(false);
    const events = await db.query(
      "SELECT status FROM events WHERE source = 'met_office'",
    );
    expect(events.rows).toEqual([{ status: "active" }]);
    const health = await db.query(
      "SELECT consecutive_failures FROM feed_health WHERE source = 'met_office'",
    );
    expect(health.rows).toEqual([{ consecutive_failures: 1 }]);
  });
});

describe("notifyWeather", () => {
  async function publish(...features: MetOfficeFeature[]) {
    const api = metOffice();
    api.publish(...features);
    await pollMetOfficeWarnings(db, "k", newMetOfficePollState(), api.fetchFn);
  }

  it("sends a new warning to postcodes in its area, once", async () => {
    const home = await subscribe();
    await subscribe({ lon: -0.1276, lat: 51.5072 }); // London: outside
    await publish(warning());

    const { sent } = await notify();

    expect(sent).toEqual([
      {
        to: home,
        text: [
          "<b>🟡 Yellow wind warning: Home</b>",
          "SY10 8PG · from 06:00 tomorrow to 21:00 tomorrow",
          "Read the warning to check if it could affect you.",
          "",
          "<blockquote><b>Met Office:</b>",
          "Test headline: strong winds may cause disruption.",
          "Test line one: delays to travel are possible.",
          "Test line two: some short power cuts may occur.",
          "Test further details.</blockquote>",
          "",
          '<a href="https://weather.metoffice.gov.uk/warnings-and-advice/uk-warnings">🗺 Map and details</a>',
          "",
          "<i>Met Office Weather Warnings, issued 09:30 today. © Crown copyright 2026, Met Office</i>",
        ].join("\n"),
      },
    ]);
    expect((await notify()).sent).toEqual([]);
  });

  it("skips a warning it cannot read, and still sends the others", async () => {
    const home = await subscribe();
    await publish(
      warning(),
      warning({ warningId: "7f9b2c1e-0000-4000-8000-000000000002" }),
    );
    // As if a new level appeared in our own data: the first warning becomes unreadable.
    await db.query(
      "UPDATE events SET severity = 'purple' WHERE source_id LIKE '%0001'",
    );

    const result = await notify();

    expect(result.failed).toBe(1);
    expect(result.sent.map((m) => m.to)).toEqual([home]);
  });

  it("says what changed in a new version, and when the level goes up", async () => {
    await subscribe();
    await publish(warning());
    await notify();

    await publish(
      warning({
        warningVersion: "2.0",
        validToDate: "2026-12-19T06:00:00Z",
        warningUpdateDescription: "Test: end time extended.",
      }),
    );
    const updated = (await notify()).sent[0]!.text;
    await publish(warning({ warningVersion: "3.0", warningLevel: "AMBER" }));
    const raised = (await notify()).sent[0]!.text;

    expect(updated).toMatch(
      /^<b>🟡 Updated: Yellow wind warning, Home<\/b>\nSY10 8PG · from 06:00 tomorrow to 06:00 Sat 19 Dec\nRead the warning to check if it could affect you\.\n\n<b>What changed:<\/b> Test: end time extended\.\n/,
    );
    expect(raised).toMatch(
      /^<b>🔺 Raised to amber: wind warning, Home<\/b>\nSY10 8PG · from 06:00 tomorrow to 21:00 tomorrow\nWas yellow\. Think about changing your plans/,
    );
    // Advice on a new warning and a raised level, not on an update at the same level.
    expect(updated).not.toContain("What to do");
    expect(raised).toContain(
      [
        "<blockquote><b>What to do</b>",
        "• Secure or bring in bins, garden furniture and trampolines",
        "• Stay indoors as much as you can. Don't walk or shelter close to buildings and trees",
        "• If you must drive, slow down and give cyclists, motorbikes, lorries and buses more room",
        "• At the coast, keep back from large waves. Emergency: 999, ask for the Coastguard",
        '<a href="https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/stay-safe-in-strong-wind">More from the Met Office</a></blockquote>',
        "",
        '<a href="https://weather.metoffice.gov.uk/warnings-and-advice/uk-warnings">🗺 Map and details</a>',
      ].join("\n"),
    );
  });

  it("says once when a redrawn area no longer covers the postcode", async () => {
    await subscribe();
    await publish(warning());
    await notify();
    await publish(warning({ warningVersion: "2.0" }, square(-0.1276, 51.5072)));

    const { sent } = await notify();

    expect(sent.map((m) => m.text.split("\n")[0])).toEqual([
      "<b>✅ No longer covers Home: Yellow wind warning</b>",
    ]);
    expect((await notify()).sent).toEqual([]);
  });

  it("tells people a warning was cancelled, but not that it ran out", async () => {
    await subscribe();
    await publish(warning());
    await notify();
    await publish(); // gone the day before it was due to start: cancelled

    const cancelled = await notify();

    expect(cancelled.sent.map((m) => m.text.split("\n")[0])).toEqual([
      "<b>✅ Cancelled: Yellow wind warning, Home</b>",
    ]);

    await db.query("TRUNCATE events CASCADE");
    await publish(warning());
    await notify();
    await publish();
    // The list dropped it after its end time: it ran out.
    await db.query(
      "UPDATE events SET ended_at = valid_to + interval '1 minute'",
    );
    expect((await notify()).sent).toEqual([]);
    expect((await notify()).sent).toEqual([]);
  });

  it("puts the help button under a warning, not under 'cancelled' or 'no longer covers'", async () => {
    await subscribe();
    buttonsSent = [];
    await publish(warning());
    await notify();
    await publish(warning({ warningVersion: "2.0", warningLevel: "AMBER" }));
    await notify();
    await publish(warning({ warningVersion: "3.0" }, square(-0.1276, 51.5072)));
    await notify();
    const help = [[{ text: "What help can I get?", data: "help" }]];
    expect(buttonsSent).toEqual([help, help, undefined]);

    await db.query("TRUNCATE events CASCADE");
    buttonsSent = [];
    await publish(warning());
    await notify();
    await publish();
    await notify();
    expect(buttonsSent).toEqual([help, undefined]);
  });

  it("says 'cancelled' once, and never to someone who was not told about the warning", async () => {
    await subscribe();
    await subscribe(OSWESTRY, ["08:00", "12:00"]); // held: never told
    await publish(warning());
    expect((await notify()).sent).toHaveLength(1);
    await publish();

    expect((await notify()).sent).toHaveLength(1);
    expect((await notify()).sent).toEqual([]);
    expect((await notify(new Date("2026-12-17T12:30:00Z"))).sent).toEqual([]);
  });

  it("tries again after a failed send, then sends once", async () => {
    await subscribe();
    await publish(warning());
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await notify(NOW, true)).toMatchObject({ sent: [], failed: 1 });
    } finally {
      console.warn = warn;
    }
    expect((await notify()).sent).toHaveLength(1);
    expect((await notify()).sent).toEqual([]);
  });

  it("holds yellow and amber in quiet hours, but not red", async () => {
    await subscribe(OSWESTRY, ["08:00", "12:00"]);
    await publish(warning());
    const held = await notify();
    expect(held.held).toBe(1);
    expect(held.sent).toEqual([]);

    await publish(warning({ warningVersion: "2.0", warningLevel: "RED" }));
    const { sent } = await notify();
    expect(sent[0]!.text).toMatch(/^<b>🔴 Red wind warning: Home<\/b>\n/);
  });

  it("does not warn about a warning that is already over", async () => {
    await subscribe();
    await publish(warning());
    expect((await notify(new Date("2026-12-18T21:30:00Z"))).sent).toEqual([]);
  });
});
