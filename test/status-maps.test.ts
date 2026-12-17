import sharp from "sharp";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BotLogic } from "../src/bot/logic.js";
import { saveFloodArea } from "../src/flood-relevance.js";
import type { AreaGeometry } from "../src/ingest/ea-flood-areas.js";
import { syncEvents } from "../src/ingest/sync-events.js";
import type { TileSource } from "../src/map/render.js";
import { floodAreaCardMap, statusMaps } from "../src/map/status-maps.js";
import { boxAround, fitZoom } from "../src/map/render.js";
import { floodPointInside } from "../src/flood-relevance.js";
import { freshTestDb } from "./helpers/test-db.js";

// /status sends maps only when something is going on: the most serious flood warning or
// alert near the postcode, and the most serious Met Office warning covering it.

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("status_maps");
});

afterAll(async () => {
  await db?.end();
});

const AREA = "999FWTEDGE";
const square = (w: number, s: number, e: number, n: number) => ({
  type: "Polygon" as const,
  coordinates: [
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
  ],
});
const HOME = { lat: 52.0, lon: -1.0 };
const NOON = new Date("2026-12-15T12:00:00Z");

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
const tiles: TileSource = async () => tile;

let chat = "";
let subId = "";

beforeEach(async () => {
  await db.query("TRUNCATE users, events, flood_areas CASCADE");
  await saveFloodArea(
    db,
    {
      id: AREA,
      kind: "warning",
      label: "Test river at Edge",
      description: null,
      county: null,
    },
    square(-1.02, 51.98, -0.98, 52.02) as AreaGeometry,
  );
  chat = `maps-${Date.now()}-${Math.random()}`;
  const user = await db.query<{ id: string }>(
    "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', $1) RETURNING id",
    [chat],
  );
  const sub = await db.query<{ id: string }>(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district, country, flood_status)
     VALUES ($1, 'ED1 1GE', 'Home', ST_MakePoint($2, $3)::geography, 'ED1', 'England', 'in_warning_area')
     RETURNING id`,
    [user.rows[0]!.id, HOME.lon, HOME.lat],
  );
  subId = sub.rows[0]!.id;
});

async function flood(severity: string) {
  await syncEvents(db, "ea_flood", [
    {
      source: "ea_flood",
      sourceId: AREA,
      type: "flood",
      severity: severity === "ended" ? "no_longer_in_force" : severity,
      status: severity === "ended" ? "ended" : "active",
      title: "Flood warning",
      details: null,
      validFrom: null,
      raw: {},
    },
  ]);
}

async function weather(
  level: string,
  validTo = new Date("2026-12-16T21:00:00Z"),
) {
  await syncEvents(db, "met_office", [
    {
      source: "met_office",
      sourceId: `warn-${level}`,
      type: "weather",
      severity: level,
      status: "active",
      title: `${level[0]!.toUpperCase()}${level.slice(1)} warning of wind`,
      details: null,
      validFrom: new Date("2026-12-15T06:00:00Z"),
      validTo,
      geometry: square(-3, 51, 1, 53),
      raw: {},
    },
  ]);
}

describe("statusMaps", () => {
  it("sends no map when all is quiet", async () => {
    expect(await statusMaps(db, subId, tiles, NOON)).toEqual([]);
  });

  it("maps the flood warning in force, then the weather warning", async () => {
    await flood("flood_warning");
    await weather("yellow");
    await weather("amber");

    const maps = await statusMaps(db, subId, tiles, NOON);

    expect(maps.map((m) => m.caption)).toEqual([
      "🗺 <b>Flood Warning: Test river at Edge</b> (shaded). 📍 Home · ED1 1GE.",
      "🗺 <b>Amber warning of wind</b> (shaded). 📍 Home · ED1 1GE.",
    ]);
    expect((await sharp(maps[0]!.png).metadata()).format).toBe("png");
  });

  it("leaves out a flood warning that has ended and a weather warning that has run out", async () => {
    await flood("flood_warning");
    await flood("ended");
    await weather("amber", new Date("2026-12-15T11:00:00Z"));
    expect(await statusMaps(db, subId, tiles, NOON)).toEqual([]);
  });

  it("pins the home's spot once it is set", async () => {
    await db.query(
      "UPDATE subscriptions SET home_location = ST_MakePoint(-1.0, 52.01)::geography",
    );
    await flood("flood_alert");
    const [map] = await statusMaps(db, subId, tiles, NOON);
    expect(map!.caption).toBe(
      "🗺 <b>Flood Alert: Test river at Edge</b> (shaded). 📍 your home (Home).",
    );
  });

  it("leaves out a map it cannot draw", async () => {
    await flood("flood_warning");
    const broken: TileSource = async () => {
      throw new Error("tile server down");
    };
    expect(await statusMaps(db, subId, broken, NOON)).toEqual([]);
  });
});

describe("/status with maps", () => {
  it("adds the maps to /status and to a postcode picked from its buttons", async () => {
    await flood("severe_flood_warning");
    const bot = new BotLogic(db, { tiles, now: () => NOON });

    const status = await bot.status(chat);
    expect(status.images?.map((m) => m.caption)).toEqual([
      "🗺 <b>Severe Flood Warning: Test river at Edge</b> (shaded). 📍 Home · ED1 1GE.",
    ]);
    const picked = await bot.callback(chat, `st:${subId}`);
    expect(picked.images).toHaveLength(1);
    // Someone else's postcode: no text about it, and no map.
    expect(
      (await bot.callback("stranger", `st:${subId}`)).images,
    ).toBeUndefined();
  });

  it("sends text only without map tiles", async () => {
    await flood("flood_warning");
    const status = await new BotLogic(db, { now: () => NOON }).status(chat);
    expect(status.images).toEqual([]);
  });
});

describe("the map on the postcode card", () => {
  it("shows the nearest flood area close up, even when nothing is in force", async () => {
    const map = await floodAreaCardMap(db, subId, "warning", tiles);
    expect(map!.caption).toBe(
      "🗺 <b>Flood warning area: Test river at Edge</b> (shaded). 📍 Home · ED1 1GE.",
    );
    expect((await sharp(map!.png).metadata()).width).toBe(800);
    expect(await floodAreaCardMap(db, subId, "alert", tiles)).toBeNull();
  });

  it("zooms to the ground around the postcode, not the whole area", () => {
    // 700 m each way fits at a closer zoom than the whole 4 km test area would.
    expect(fitZoom(boxAround(HOME, 700))).toBeGreaterThan(
      fitZoom([
        { lat: 51.98, lon: -1.02 },
        { lat: 52.02, lon: -0.98 },
      ]),
    );
  });

  it("tells a point inside an area from one only near it", async () => {
    expect(await floodPointInside(db, subId, "warning")).toBe(true);
    await db.query(
      "UPDATE subscriptions SET location = ST_MakePoint(-0.9795, 52.0)::geography",
    );
    expect(await floodPointInside(db, subId, "warning")).toBe(false);
  });
});
