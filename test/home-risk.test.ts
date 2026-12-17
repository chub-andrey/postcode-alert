import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BotLogic } from "../src/bot/logic.js";
import { saveFloodArea } from "../src/flood-relevance.js";
import {
  checkHomeRisk,
  homeRiskFor,
  recheckHomeRisks,
} from "../src/home-risk.js";
import type { AreaGeometry } from "../src/ingest/ea-flood-areas.js";
import {
  fetchGroundHeight,
  fetchRiskBand,
  groundHeightFrom,
} from "../src/ingest/ea-home-risk.js";
import { homeRiskText } from "../src/messages/bot.js";
import { freshTestDb } from "./helpers/test-db.js";

const fixture = (name: string) =>
  readFileSync(
    new URL(`./fixtures/ea-home-risk/${name}`, import.meta.url),
    "utf8",
  );
const answer = (body: string, status = 200) =>
  (async () => new Response(body, { status })) as typeof fetch;

describe("fetchRiskBand", () => {
  it("reads the band from the real map answers", async () => {
    expect(
      await fetchRiskBand(
        51.996,
        -2.159,
        answer(fixture("rofrs-high-tewkesbury.json")),
      ),
    ).toBe("High");
    expect(
      await fetchRiskBand(
        51.4945,
        -0.134,
        answer(fixture("rofrs-very-low-westminster.json")),
      ),
    ).toBe("Very low");
  });

  it("counts a spot outside every band as Very low, as the EA's own service does", async () => {
    expect(
      await fetchRiskBand(
        51.501,
        -0.1416,
        answer(fixture("rofrs-none-sw1a-1aa.json")),
      ),
    ).toBe("Very low");
  });

  it("asks for the point latitude first, as WMS 1.3.0 wants for EPSG:4326", async () => {
    let asked = "";
    await fetchRiskBand(51.5, -0.1, (async (url: string | URL | Request) => {
      asked = String(url);
      return new Response(fixture("rofrs-none-sw1a-1aa.json"));
    }) as typeof fetch);
    expect(new URL(asked).searchParams.get("BBOX")).toBe(
      "51.499900,-0.100100,51.500100,-0.099900",
    );
  });

  it("stops on a refusal, a page that is not JSON, or a band it does not know", async () => {
    await expect(
      fetchRiskBand(
        51.5,
        -0.1,
        answer(fixture("rofrs-rate-limited.html"), 429),
      ),
    ).rejects.toThrow("HTTP 429");
    await expect(
      fetchRiskBand(51.5, -0.1, answer(fixture("rofrs-rate-limited.html"))),
    ).rejects.toThrow("not answer in JSON");
    const odd = fixture("rofrs-high-tewkesbury.json").replace(
      '"High"',
      '"Extreme"',
    );
    await expect(fetchRiskBand(51.5, -0.1, answer(odd))).rejects.toThrow(
      "unknown band Extreme",
    );
  });
});

describe("ground height", () => {
  it("averages the real LIDAR cells around SW1A 1AA", async () => {
    expect(
      await fetchGroundHeight(
        51.501,
        -0.1416,
        answer(fixture("lidar-dtm-sw1a-1aa.txt")),
      ),
    ).toBe(6.3);
  });

  it("gives null at sea, where the service sends only 0.0", () => {
    expect(groundHeightFrom(fixture("lidar-dtm-sea.txt"))).toBeNull();
  });

  it("stops on an answer without heights", () => {
    expect(() => groundHeightFrom("<html>error</html>")).toThrow("no band");
    expect(() => groundHeightFrom("Band 0:\n1.0 x 2.0")).toThrow("not numbers");
  });
});

describe("homeRiskText", () => {
  const edge = (ground: number | null) => ({ metres: 167.4, ground });

  it("says how much higher or lower the home is than the area's edge", () => {
    expect(
      homeRiskText({ band: "Low", homeGround: 12, edge: edge(5.04) }),
    ).toBe(
      [
        "📊 Long-term flood risk from rivers and the sea at your home: Low, 0.1% to 1% chance each year (Environment Agency).",
        "⛰ The ground at your home is about 7.0 m higher than at the edge of the flood area, 167 m away.",
        "<i>This comes from official maps and is a guide only: water can reach places they miss. If it is rising near you, follow the warnings.</i>",
      ].join("\n"),
    );
    expect(
      homeRiskText({ band: "High", homeGround: 4, edge: edge(6.5) }),
    ).toContain("⚠️ The ground at your home is about 2.5 m lower than");
    expect(
      homeRiskText({ band: "Medium", homeGround: 5.2, edge: edge(5.0) }),
    ).toContain("about level with the edge of the flood area");
  });

  it("leaves out the height where a height is missing, and never says 'safe'", () => {
    const text = homeRiskText({
      band: "Very low",
      homeGround: null,
      edge: edge(5),
    });
    expect(text).not.toContain("ground at your home");
    expect(text.toLowerCase()).not.toContain("safe");
  });
});

// Saving and showing the hint, against a made-up flood area (north edge at latitude 52.02).

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("home_risk");
});

afterAll(async () => {
  await db?.end();
});

const AREA = "999FWTEDGE";
const SQUARE = {
  type: "Polygon",
  coordinates: [
    [
      [-1.02, 51.98],
      [-0.98, 51.98],
      [-0.98, 52.02],
      [-1.02, 52.02],
      [-1.02, 51.98],
    ],
  ],
} as AreaGeometry;
const HOME = { lat: 52.0215, lon: -1.0 }; // about 167 m north of the area
const NOON = new Date("2026-12-15T12:00:00Z");

/** Fake EA: the made-up area, a High band, and ground 12 m at the home and 5 m elsewhere. */
function fakeEa(options: { riskDown?: boolean } = {}) {
  return (async (url: string | URL | Request) => {
    const u = new URL(String(url));
    if (u.pathname === "/flood-monitoring/id/floodAreas")
      return new Response(
        JSON.stringify({
          items: [{ notation: AREA, label: "Test river at Edge" }],
        }),
      );
    if (u.pathname.endsWith("/polygon"))
      return new Response(
        JSON.stringify({
          type: "FeatureCollection",
          features: [{ type: "Feature", geometry: SQUARE, properties: {} }],
        }),
      );
    if (u.pathname.endsWith("/wms"))
      return options.riskDown
        ? new Response(fixture("rofrs-rate-limited.html"), { status: 429 })
        : new Response(fixture("rofrs-high-tewkesbury.json"));
    if (u.pathname.endsWith("/wcs")) {
      const lat = /Lat\(([-\d.]+),/.exec(decodeURIComponent(u.search))![1]!;
      const ground = Math.abs(Number(lat) - HOME.lat) < 0.0001 ? "12.0" : "5.0";
      return new Response(
        `Contents:\nBand 0:\n${ground} ${ground}\n${ground} ${ground}\n`,
      );
    }
    throw new Error(`Unexpected request: ${u.pathname}`);
  }) as typeof fetch;
}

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
    SQUARE,
  );
  chat = `risk-${Math.random()}`;
  const user = await db.query<{ id: string }>(
    "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', $1) RETURNING id",
    [chat],
  );
  const sub = await db.query<{ id: string }>(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district, country, flood_status)
     VALUES ($1, 'ED1 1GE', 'Home', ST_MakePoint(-1.0, 52.021)::geography, 'ED1', 'England', 'in_warning_area')
     RETURNING id`,
    [user.rows[0]!.id],
  );
  subId = sub.rows[0]!.id;
});

async function setHome() {
  await db.query(
    "UPDATE subscriptions SET home_location = ST_MakePoint($2, $3)::geography WHERE id = $1",
    [subId, HOME.lon, HOME.lat],
  );
}

describe("checkHomeRisk", () => {
  it("saves the band and the heights at the home and at the nearest edge", async () => {
    await setHome();
    const risk = await checkHomeRisk(db, subId, fakeEa(), NOON);
    expect(risk).toMatchObject({
      band: "High",
      homeGround: 12,
      edge: { ground: 5 },
    });
    expect(risk!.edge!.metres).toBeGreaterThan(160);
    expect(risk!.edge!.metres).toBeLessThan(175);
    expect(await homeRiskFor(db, subId)).toEqual(risk);
  });

  it("saves nothing when a map is down, and the background job tries again", async () => {
    await setHome();
    expect(
      await checkHomeRisk(db, subId, fakeEa({ riskDown: true })),
    ).toBeNull();
    expect(await homeRiskFor(db, subId)).toBeNull();

    await recheckHomeRisks(db, fakeEa());
    expect((await homeRiskFor(db, subId))?.band).toBe("High");
  });

  it("forgets the hint when the home's spot moves", async () => {
    await setHome();
    await checkHomeRisk(db, subId, fakeEa(), NOON);
    await db.query(
      "UPDATE subscriptions SET home_location = ST_MakePoint(-1.0, 52.03)::geography WHERE id = $1",
      [subId],
    );
    expect(await homeRiskFor(db, subId)).toBeNull();
  });

  it("does nothing without a home spot", async () => {
    expect(await checkHomeRisk(db, subId, fakeEa())).toBeNull();
  });
});

describe("in the bot", () => {
  it("adds the hint when the home's spot is saved, and to /status", async () => {
    const bot = new BotLogic(db, { fetchFn: fakeEa(), now: () => NOON });
    await bot.home(chat);
    const saved = await bot.location(chat, HOME.lat, HOME.lon);
    expect(saved.reply.text).toContain(
      "📊 Long-term flood risk from rivers and the sea at your home: High",
    );
    expect(saved.reply.text).toMatch(
      /⛰ The ground at your home is about 7\.0 m higher than at the edge of the flood area, 1\d\d m away\./,
    );

    const status = await bot.status(chat);
    expect(status.text).toContain(
      "⛰ The ground at your home is about 7.0 m higher",
    );
  });
});
