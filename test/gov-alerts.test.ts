import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Channel } from "../src/channels/channel.js";
import { saveFloodArea } from "../src/flood-relevance.js";
import type { AreaGeometry } from "../src/ingest/ea-flood-areas.js";
import {
  areaNames,
  fetchGovAlertsFeed,
  normaliseGovAlerts,
  parseGovAlerts,
} from "../src/ingest/gov-alerts.js";
import { pollGovAlerts } from "../src/ingest/poll-gov-alerts.js";
import { notifyEmergencyAlerts } from "../src/notify/emergency.js";
import { freshTestDb } from "./helpers/test-db.js";

const FEED = readFileSync(
  new URL("./fixtures/gov-alerts/feed-2026-12-17.atom", import.meta.url),
  "utf8",
);
const answer = (body: string, status = 200) =>
  (async () => new Response(body, { status })) as typeof fetch;

/**
 * The real feed with one alert still being sent: GOV.UK shows that by leaving out the
 * "Stopped sending at" line (no alert was live on the day the feed was saved).
 */
function liveFeed(url: string): string {
  const entries = FEED.split("<entry>");
  return entries
    .map((entry) =>
      entry.includes(`<id>${url}</id>`)
        ? entry.replace(
            /<p>\s*<strong>Stopped sending at[^<]*<\/strong>\s*<\/p>/,
            "",
          )
        : entry,
    )
    .join("<entry>");
}

const CORNWALL = "https://www.gov.uk/alerts/8-jan-2026-2";
const STORM_DARRAGH = "https://www.gov.uk/alerts/6-dec-2024";
const WILDFIRE = "https://www.gov.uk/alerts/14-aug-2026-2";
const FLOOD_ALERT = "https://www.gov.uk/alerts/23-may-2024";

describe("parseGovAlerts", () => {
  const alerts = parseGovAlerts(FEED);

  it("reads every entry of the real feed", () => {
    expect(alerts).toHaveLength(18);
    const cornwall = alerts.find((a) => a.url === CORNWALL)!;
    expect(cornwall).toMatchObject({
      area: "Cornwall",
      names: ["Cornwall"],
      stopped: true,
      test: false,
    });
    expect(cornwall.text).toMatch(
      /^Issued by the UK Government\.\s+A RED warning for wind/,
    );
    expect(cornwall.text).not.toContain("Stopped sending");
    expect(cornwall.sentAt.toISOString()).toBe("2026-01-08T17:00:08.160Z");
  });

  it("keeps council names with their own comma together", () => {
    expect(alerts.find((a) => a.url === STORM_DARRAGH)!.names).toEqual([
      "Bath and North East Somerset",
      "Bristol, City of",
      "Devon",
      "North Somerset",
      "Somerset",
      "South Gloucestershire",
    ]);
    expect(areaNames("Herefordshire, County of, Powys")).toEqual([
      "Herefordshire, County of",
      "Powys",
    ]);
  });

  it("tells tests of the service from real alerts, in English and Welsh", () => {
    expect(alerts.filter((a) => a.test).map((a) => a.url)).toEqual([
      "https://www.gov.uk/alerts/25-may-2021",
      "https://www.gov.uk/alerts/25-may-2021-2",
      "https://www.gov.uk/alerts/29-jun-2021",
      "https://www.gov.uk/alerts/23-apr-2023",
      "https://www.gov.uk/alerts/23-apr-2023-2",
      "https://www.gov.uk/alerts/7-sep-2025",
    ]);
  });

  it("sees an alert still being sent", () => {
    const live = parseGovAlerts(liveFeed(CORNWALL)).find(
      (a) => a.url === CORNWALL,
    )!;
    expect(live.stopped).toBe(false);
  });

  it("normalises real alerts only, ended when stopped", () => {
    const events = normaliseGovAlerts(parseGovAlerts(liveFeed(CORNWALL)));
    expect(events).toHaveLength(12);
    expect(events.find((e) => e.sourceId === CORNWALL)).toMatchObject({
      type: "emergency_alert",
      status: "active",
      title: "Cornwall",
    });
    expect(events.filter((e) => e.status === "active")).toHaveLength(1);
  });

  it("stops on an entry it cannot read", () => {
    expect(() =>
      parseGovAlerts(
        FEED.replace("<published>2026-01-08T17:00", "<published>soon"),
      ),
    ).toThrow("bad time");
    expect(() =>
      parseGovAlerts(FEED.replace(/<link href="[^"]+"\/>/, "")),
    ).toThrow("without link");
  });
});

describe("fetchGovAlertsFeed", () => {
  it("returns the feed and stops on an error or another page", async () => {
    expect(await fetchGovAlertsFeed(answer(FEED))).toBe(FEED);
    await expect(fetchGovAlertsFeed(answer("", 503))).rejects.toThrow(
      "HTTP 503",
    );
    await expect(
      fetchGovAlertsFeed(
        answer("<!DOCTYPE html><title>Content not found</title>"),
      ),
    ).rejects.toThrow("not the Atom feed");
  });
});

// Forwarding, against the database.

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("gov_alerts");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query("TRUNCATE users, events, flood_areas, feed_health CASCADE");
});

const NOW = new Date("2026-01-08T17:10:00Z");

async function person(
  places: {
    postcode: string;
    country: string;
    district: string;
    county?: string;
  }[],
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
      `INSERT INTO subscriptions (user_id, postcode, label, location, district, country, admin_district, admin_county)
       VALUES ($1, $2, $3, ST_MakePoint(-5.05, 50.26)::geography, split_part($2, ' ', 1), $4, $5, $6)`,
      [
        user.rows[0]!.id,
        p.postcode,
        i === 0 ? "Home" : "Mum",
        p.country,
        p.district,
        p.county ?? null,
      ],
    );
  }
  return chat;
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

describe("notifyEmergencyAlerts", () => {
  it("forwards a live alert once to everyone in the area, through quiet hours", async () => {
    const truro = await person(
      [
        { postcode: "TR1 1AA", country: "England", district: "Cornwall" },
        { postcode: "TR18 2AA", country: "England", district: "Cornwall" },
      ],
      true,
    );
    const london = await person([
      { postcode: "SW1A 1AA", country: "England", district: "Westminster" },
    ]);
    const poll = await pollGovAlerts(db, answer(liveFeed(CORNWALL)));
    expect(poll.ok).toBe(true);

    const box = inbox();
    expect(
      await notifyEmergencyAlerts(db, { channels: box.channels, now: NOW }),
    ).toEqual({
      sent: 1,
      held: 0,
      failed: 0,
    });
    expect(box.sent.map((m) => m.to)).toEqual([truro]);
    expect(box.sent.map((m) => m.to)).not.toContain(london);
    const text = box.sent[0]!.text;
    expect(text.split("\n").slice(0, 2)).toEqual([
      "<b>🚨 EMERGENCY ALERT: Cornwall</b>",
      "For Home (TR1 1AA), Mum (TR18 2AA) · sent 17:00 today",
    ]);
    expect(text).toContain(
      "A RED warning for wind has been issued to large parts of Cornwall.",
    );
    expect(text).toContain(
      "It applies to you even if your phone did not show it. In danger: call <b>999</b>.",
    );
    expect(text).toContain(`<a href="${CORNWALL}">Official page on GOV.UK</a>`);

    // Never twice, even when the feed is read again.
    await pollGovAlerts(db, answer(liveFeed(CORNWALL)));
    const again = inbox();
    await notifyEmergencyAlerts(db, { channels: again.channels, now: NOW });
    expect(again.sent).toEqual([]);
  });

  it("matches a nation, a council with a comma, or a county", async () => {
    const wales = await person([
      { postcode: "CF10 1AA", country: "Wales", district: "Cardiff" },
    ]);
    const bristol = await person([
      { postcode: "BS1 1AA", country: "England", district: "Bristol, City of" },
    ]);
    const devon = await person([
      {
        postcode: "EX1 1AA",
        country: "England",
        district: "Exeter",
        county: "Devon",
      },
    ]);
    const scotland = await person([
      {
        postcode: "EH1 1AA",
        country: "Scotland",
        district: "City of Edinburgh",
      },
    ]);
    await pollGovAlerts(db, answer(liveFeed(STORM_DARRAGH)));
    const darragh = inbox();
    await notifyEmergencyAlerts(db, {
      channels: darragh.channels,
      now: new Date("2024-12-06T19:30:00Z"),
    });
    expect(darragh.sent.map((m) => m.to).sort()).toEqual(
      [bristol, devon].sort(),
    );
    expect(darragh.sent.find((m) => m.to === bristol)!.text).toMatch(
      /^<b>🚨 EMERGENCY ALERT: Bristol, City of<\/b>/,
    );

    // The next feed shows Storm Darragh stopped and the wildfire alert for England and Wales.
    await pollGovAlerts(db, answer(liveFeed(WILDFIRE)));
    const fire = inbox();
    await notifyEmergencyAlerts(db, {
      channels: fire.channels,
      now: new Date("2026-08-14T18:30:00Z"),
    });
    expect(fire.sent.map((m) => m.to).sort()).toEqual(
      [wales, bristol, devon].sort(),
    );
    expect(fire.sent.find((m) => m.to === wales)!.text).toMatch(
      /^<b>🚨 EMERGENCY ALERT: Wales<\/b>/,
    );
    expect(fire.sent.map((m) => m.to)).not.toContain(scotland);
  });

  it("matches an EA flood area named in the alert by where the postcode is", async () => {
    await saveFloodArea(
      db,
      {
        id: "011FWFNC6KRI",
        kind: "warning",
        label: "River Roe and River Ive from Highbridge to Stockdalewath",
        description: null,
        county: null,
      },
      {
        type: "Polygon",
        coordinates: [
          [
            [-5.06, 50.25],
            [-5.04, 50.25],
            [-5.04, 50.27],
            [-5.06, 50.27],
            [-5.06, 50.25],
          ],
        ],
      } as AreaGeometry,
    );
    const near = await person([
      { postcode: "CA5 7AA", country: "England", district: "Cumberland" },
    ]);
    await pollGovAlerts(db, answer(liveFeed(FLOOD_ALERT)));
    const box = inbox();
    await notifyEmergencyAlerts(db, {
      channels: box.channels,
      now: new Date("2024-05-23T03:30:00Z"),
    });
    expect(box.sent.map((m) => m.to)).toEqual([near]);
    expect(box.sent[0]!.text).toContain("Severe flooding is happening now");
  });

  it("sends nothing for stopped alerts or tests, and a feed outage ends nothing", async () => {
    await person([
      { postcode: "TR1 1AA", country: "England", district: "Cornwall" },
    ]);
    await pollGovAlerts(db, answer(FEED));
    const box = inbox();
    await notifyEmergencyAlerts(db, { channels: box.channels, now: NOW });
    expect(box.sent).toEqual([]);

    await pollGovAlerts(db, answer(liveFeed(CORNWALL)));
    const down = await pollGovAlerts(db, answer("", 502));
    expect(down.ok).toBe(false);
    const active = await db.query(
      "SELECT 1 FROM events WHERE source = 'gov_alerts' AND status = 'active'",
    );
    expect(active.rowCount).toBe(1);
  });
});
