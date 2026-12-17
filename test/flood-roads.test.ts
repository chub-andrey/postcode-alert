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
import type { Channel } from "../src/channels/channel.js";
import { saveFloodArea } from "../src/flood-relevance.js";
import { roadsThroughFloodArea } from "../src/flood-roads.js";
import type { AreaGeometry } from "../src/ingest/ea-flood-areas.js";
import {
  fetchRoadsNear,
  osmRoads,
  type RoadSource,
} from "../src/ingest/osm-roads.js";
import { syncEvents } from "../src/ingest/sync-events.js";
import { floodRoadsMessage } from "../src/messages/flood.js";
import { notifyFloods } from "../src/notify/flood.js";
import { freshTestDb } from "./helpers/test-db.js";

const fixture = (name: string) =>
  readFileSync(
    new URL(`./fixtures/osm-roads/${name}`, import.meta.url),
    "utf8",
  );
const ROADS = fixture("overpass-al2-2dy-1500m.json");
const AREA = JSON.parse(
  fixture("ea-area-062WAF28UpColne-clipped.json"),
) as AreaGeometry;
const AREA_ID = "062WAF28UpColne";
const AL2 = { lat: 51.709037, lon: -0.316453 };

const answer = (body: string, status = 200) =>
  (async () => new Response(body, { status })) as typeof fetch;

describe("fetchRoadsNear", () => {
  it("reads the real Overpass answer", async () => {
    const roads = await fetchRoadsNear(AL2.lat, AL2.lon, 1500, answer(ROADS));
    expect(roads).toHaveLength(80);
    expect(roads.find((r) => r.name === "Shenley Lane")).toMatchObject({
      name: "Shenley Lane",
      kind: "secondary",
    });
    expect(roads[0]!.line[0]).toEqual([-0.2946263, 51.7092415]);
  });

  it("asks for named roads around the point", async () => {
    let body = "";
    await fetchRoadsNear(AL2.lat, AL2.lon, 1500, (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      body = String(init?.body);
      return new Response(ROADS);
    }) as typeof fetch);
    const query = new URLSearchParams(body).get("data")!;
    expect(query).toContain("way(around:1500,51.709037,-0.316453)");
    expect(query).toContain(
      '[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential)$"][name]',
    );
  });

  it("stops when the server is busy, gives up part way, or sends something odd", async () => {
    await expect(
      fetchRoadsNear(1, 1, 1, answer(fixture("overpass-busy-502.txt"), 502)),
    ).rejects.toThrow("HTTP 502");
    await expect(
      fetchRoadsNear(1, 1, 1, answer(fixture("overpass-busy-502.txt"))),
    ).rejects.toThrow("not answer in JSON");
    // Overpass says it ran out of time in "remark" next to what it had found so far.
    const partial = ROADS.replace(
      '"elements"',
      '"remark": "runtime error: Query timed out", "elements"',
    );
    await expect(fetchRoadsNear(1, 1, 1, answer(partial))).rejects.toThrow(
      "Query timed out",
    );
    const footpath = ROADS.replace(
      '"highway": "secondary"',
      '"highway": "footway"',
    );
    await expect(fetchRoadsNear(1, 1, 1, answer(footpath))).rejects.toThrow(
      "unexpected way",
    );
  });

  it("keeps an answer for a day", async () => {
    const fetchFn = vi.fn(answer(ROADS));
    const roads = osmRoads(fetchFn as typeof fetch);
    await roads(AL2.lat, AL2.lon, 1500);
    await roads(AL2.lat, AL2.lon, 1500);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("floodRoadsMessage", () => {
  it("names the roads and says what to do", () => {
    expect(
      floodRoadsMessage(
        {
          areaId: AREA_ID,
          areaName: "Upper River Colne and Radlett Brook",
          severity: "flood_alert",
          previousSeverity: null,
          ended: false,
          eaMessage: null,
        },
        ["Radlett Road (A5183)", "St. Anne's Road"],
      ),
    ).toBe(
      [
        "🚗 <b>Roads near you that run through the Flood Alert area:</b> Radlett Road (A5183), St. Anne's Road.",
        "Low parts of them may flood or be closed, and could cut you off: check before you travel, and never drive through flood water.",
        "<i>Roads © OpenStreetMap contributors.</i>",
      ].join("\n"),
    );
  });
});

// Against the database, with the real area and roads around AL2 2DY.

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("flood_roads");
});

afterAll(async () => {
  await db?.end();
});

let chat = "";
let subId = "";
const realRoads: RoadSource = (lat, lon, metres) =>
  fetchRoadsNear(lat, lon, metres, answer(ROADS));

beforeEach(async () => {
  await db.query("TRUNCATE users, events, flood_areas CASCADE");
  await saveFloodArea(
    db,
    {
      id: AREA_ID,
      kind: "alert",
      label: "Upper River Colne and Radlett Brook",
      description: null,
      county: null,
    },
    AREA,
  );
  chat = `roads-${Math.random()}`;
  const user = await db.query<{ id: string }>(
    "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', $1) RETURNING id",
    [chat],
  );
  const sub = await db.query<{ id: string }>(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district, country, flood_status)
     VALUES ($1, 'AL2 2DY', 'Home', ST_MakePoint($2, $3)::geography, 'AL2', 'England', 'in_alert_area')
     RETURNING id`,
    [user.rows[0]!.id, AL2.lon, AL2.lat],
  );
  subId = sub.rows[0]!.id;
});

describe("roadsThroughFloodArea", () => {
  it("names the roads that cross the area, main roads first", async () => {
    expect(await roadsThroughFloodArea(db, subId, AREA_ID, realRoads)).toEqual([
      "Radlett Road (A5183)",
      "Shenley Lane (B5378)",
      "St. Anne's Road",
    ]);
  });

  it("looks around the home's spot when it is set", async () => {
    const asked: number[][] = [];
    await db.query(
      "UPDATE subscriptions SET home_location = ST_MakePoint(-0.32, 51.71)::geography WHERE id = $1",
      [subId],
    );
    await roadsThroughFloodArea(db, subId, AREA_ID, async (lat, lon, m) => {
      asked.push([lat, lon, m]);
      return [];
    });
    expect(asked).toEqual([[51.71, -0.32, 1500]]);
  });
});

describe("in flood alerts", () => {
  const NOON = new Date("2026-12-17T12:00:00Z");

  function inbox() {
    const sent: string[] = [];
    const channel: Channel = {
      name: "test",
      async send(_to, text) {
        sent.push(text);
      },
    };
    return { sent, channels: { telegram: channel } };
  }

  async function alert() {
    await syncEvents(db, "ea_flood", [
      {
        source: "ea_flood",
        sourceId: AREA_ID,
        type: "flood",
        severity: "flood_alert",
        status: "active",
        title: "Upper River Colne and Radlett Brook",
        details: "Flooding is possible.",
        validFrom: null,
        raw: {},
      },
    ]);
  }

  const noFetch = (async () => {
    throw new Error("no network in this test");
  }) as typeof fetch;

  it("follows a new alert with the roads through the area", async () => {
    await alert();
    const box = inbox();
    await notifyFloods(db, {
      channels: box.channels,
      now: NOON,
      fetchFn: noFetch,
      roads: realRoads,
    });
    expect(box.sent).toHaveLength(2);
    expect(box.sent[1]).toMatch(
      /^🚗 <b>Roads near you that run through the Flood Alert area:<\/b> Radlett Road \(A5183\), Shenley Lane \(B5378\), St\. Anne's Road\./,
    );
  });

  it("sends no roads message when no named road crosses the area", async () => {
    await alert();
    const box = inbox();
    await notifyFloods(db, {
      channels: box.channels,
      now: NOON,
      fetchFn: noFetch,
      roads: async () => [],
    });
    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]).not.toContain("Roads near you");
  });

  it("still sends the alert when the roads cannot be found", async () => {
    await alert();
    const box = inbox();
    const result = await notifyFloods(db, {
      channels: box.channels,
      now: NOON,
      fetchFn: noFetch,
      roads: async () => {
        throw new Error("Overpass busy");
      },
    });
    expect(result.sent).toBe(1);
    expect(box.sent).toHaveLength(1);
  });
});
