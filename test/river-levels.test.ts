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
import {
  findGauge,
  type Gauge,
  latestLevel,
  levelFrom,
  riverNames,
} from "../src/ingest/ea-river-levels.js";
import { syncEvents } from "../src/ingest/sync-events.js";
import { riverLevelLine } from "../src/messages/flood.js";
import { notifyFloods } from "../src/notify/flood.js";
import { refreshRiverLevels, riverLevelFor } from "../src/river-levels.js";
import { freshTestDb } from "./helpers/test-db.js";

function fixture(name: string): string {
  return readFileSync(
    new URL(`./fixtures/ea-river-levels/${name}`, import.meta.url),
    "utf8",
  );
}

const BASE = "https://environment.data.gov.uk/flood-monitoring";
/** Real responses saved on 16 Dec 2026, by request. Anything else: 404. */
const ROUTES: Record<string, string> = {
  [`${BASE}/id/floodAreas/031FWFSE450`]: "flood-area-031FWFSE450.json",
  [`${BASE}/id/floodAreas/031FWFVY60`]: "flood-area-031FWFVY60.json",
  [`${BASE}/id/floodAreas/011WAFDW`]: "flood-area-011WAFDW.json",
  [`${BASE}/id/stations?parameter=level&lat=52.18092&long=-2.22459&dist=15`]:
    "stations-near-031FWFSE450.json",
  [`${BASE}/id/stations?parameter=level&lat=52.75425&long=-2.98844&dist=15`]:
    "stations-near-031FWFVY60.json",
  [`${BASE}/id/stations?parameter=level&lat=54.55941&long=-3.1482&dist=15`]:
    "stations-near-011WAFDW.json",
  [`${BASE}/id/stations/751007`]: "station-751007.json",
  [`${BASE}/id/stations/2085`]: "station-2085.json",
  [`${BASE}/id/measures/2085-level-stage-i-15_min-mASD/readings?_sorted&_limit=12`]:
    "readings-2085.json",
};

function fakeEa(overrides: Record<string, string | number> = {}) {
  return vi.fn(async (url: string | URL | Request) => {
    const key = String(url);
    const route = overrides[key] ?? ROUTES[key];
    if (typeof route === "number") return new Response("", { status: route });
    if (route === undefined) return new Response("", { status: 404 });
    return new Response(route.endsWith(".json") ? fixture(route) : route);
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

// Just after the last saved reading (22:51:42Z).
const NOW = new Date("2026-12-16T23:00:00Z");

const DIGLIS: Gauge = {
  stationId: "2085",
  label: "Diglis",
  river: "River Severn",
  measureId: "2085-level-stage-i-15_min-mASD",
  typicalLow: 0.548,
  typicalHigh: 2.8,
};

describe("findGauge (real responses)", () => {
  it("finds the nearest gauge on the flood area's own river, with its usual range", async () => {
    expect(await findGauge("031FWFSE450", fakeEa())).toEqual(DIGLIS);
  });

  it("matches any river an area names", async () => {
    // riverOrSea "Derwent, Stonethwaite Beck"; the gauges say "River Derwent".
    expect(await findGauge("011WAFDW", fakeEa())).toEqual({
      stationId: "751007",
      label: "Portinscale",
      river: "River Derwent",
      measureId: expect.stringMatching(/^751007-level-stage-/) as string,
      typicalLow: 0.307,
      typicalHigh: 1.327,
    });
    expect(riverNames("Derwent, Stonethwaite Beck")).toEqual([
      "derwent",
      "stonethwaite beck",
    ]);
    expect(riverNames("River Severn and River Teme")).toEqual([
      "severn",
      "teme",
    ]);
    expect(riverNames("")).toEqual([]);
  });

  it("finds none where EA has no gauge on that river (River Vyrnwy at Melverley)", async () => {
    // Severn gauges are 2 km away, but on another river: not shown.
    expect(await findGauge("031FWFVY60", fakeEa())).toBeNull();
  });

  it("skips a gauge without a usual range", async () => {
    const station = JSON.parse(fixture("station-2085.json")) as {
      items: { stageScale: Record<string, unknown> };
    };
    delete station.items.stageScale.typicalRangeHigh;
    expect(
      await findGauge(
        "031FWFSE450",
        fakeEa({ [`${BASE}/id/stations/2085`]: JSON.stringify(station) }),
      ),
    ).toBeNull(); // the other Severn gauges' pages are not saved: 404, skipped too
  });

  it("throws when EA fails, so the lookup is retried", async () => {
    await expect(
      findGauge(
        "031FWFSE450",
        fakeEa({ [`${BASE}/id/floodAreas/031FWFSE450`]: 503 }),
      ),
    ).rejects.toThrow(/HTTP 503/);
  });
});

describe("latestLevel", () => {
  it("reads the latest level and its trend over the last hour", async () => {
    expect(await latestLevel(DIGLIS, NOW, fakeEa())).toEqual({
      gauge: DIGLIS,
      metres: 0.801,
      at: new Date("2026-12-16T22:51:42Z"),
      trend: "rising", // 0.785 at 22:06
    });
  });

  it("sees falling and steady levels, and ignores readings over 2 hours old", () => {
    const items = (
      JSON.parse(fixture("readings-2085.json")) as {
        items: { dateTime: string; value: number }[];
      }
    ).items;
    const falling = items.map((r, i) => ({ ...r, value: 1 + i * 0.005 }));
    expect(levelFrom(DIGLIS, falling, NOW)?.trend).toBe("falling");
    const steady = items.map((r) => ({ ...r, value: 0.8 }));
    expect(levelFrom(DIGLIS, steady, NOW)?.trend).toBe("steady");
    expect(
      levelFrom(DIGLIS, items, new Date("2026-12-17T01:00:00Z")),
    ).toBeNull();
    expect(levelFrom(DIGLIS, [], NOW)).toBeNull();
  });
});

describe("riverLevelLine", () => {
  const at = new Date("2026-12-16T22:51:42Z");

  it("says where the level is against its usual range", () => {
    expect(
      riverLevelLine({ gauge: DIGLIS, metres: 0.801, at, trend: "rising" }),
    ).toBe(
      "📏 River Severn at Diglis: 0.80 m and rising (usually 0.55–2.80 m), reading at 22:51.",
    );
    expect(
      riverLevelLine({ gauge: DIGLIS, metres: 3.1, at, trend: "falling" }),
    ).toBe(
      "📏 River Severn at Diglis: 3.10 m and falling, above its usual 0.55–2.80 m, reading at 22:51.",
    );
    expect(
      riverLevelLine({ gauge: DIGLIS, metres: 0.5, at, trend: "steady" }),
    ).toBe(
      "📏 River Severn at Diglis: 0.50 m steady, below its usual 0.55–2.80 m, reading at 22:51.",
    );
  });

  it("uses UK time in summer", () => {
    expect(
      riverLevelLine({
        gauge: DIGLIS,
        metres: 1,
        at: new Date("2026-07-01T09:15:00Z"),
        trend: "steady",
      }),
    ).toMatch(/reading at 10:15\.$/);
  });
});

describe("with the database", () => {
  let db: pg.Client;

  beforeAll(async () => {
    db = await freshTestDb("river_levels");
  });

  afterAll(async () => {
    await db?.end();
  });

  beforeEach(async () => {
    await db.query(
      "TRUNCATE users, events, flood_areas, flood_area_gauges CASCADE",
    );
  });

  async function active(areaId: string) {
    await syncEvents(db, "ea_flood", [
      {
        source: "ea_flood",
        sourceId: areaId,
        type: "flood",
        severity: "flood_warning",
        status: "active",
        title: "Flood warning",
        details: "River levels are rising.",
        validFrom: null,
        raw: {},
      },
    ]);
  }

  it("refreshes readings for areas with a warning in force, looking gauges up once a month", async () => {
    await active("031FWFSE450");
    const fetchFn = fakeEa();

    expect(await refreshRiverLevels(db, NOW, fetchFn)).toEqual({
      areas: 1,
      levels: 1,
      failed: 0,
    });
    expect(fetchFn).toHaveBeenCalledTimes(4); // area, station list, station, readings
    await refreshRiverLevels(db, NOW, fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(5); // readings only

    expect(await riverLevelFor(db, "031FWFSE450", NOW)).toEqual({
      gauge: DIGLIS,
      metres: 0.801,
      at: new Date("2026-12-16T22:51:42Z"),
      trend: "rising",
    });
    // Two hours later with no new reading: not shown.
    expect(
      await riverLevelFor(db, "031FWFSE450", new Date("2026-12-17T01:00:00Z")),
    ).toBeNull();
  });

  it("remembers areas with no gauge, and carries on after a failure", async () => {
    await active("031FWFVY60");
    await active("031FWFSE450");
    const fetchFn = fakeEa({
      [`${BASE}/id/measures/2085-level-stage-i-15_min-mASD/readings?_sorted&_limit=12`]: 503,
    });

    expect(await refreshRiverLevels(db, NOW, fetchFn)).toEqual({
      areas: 2,
      levels: 0,
      failed: 1,
    });
    const calls = fetchFn.mock.calls.length;
    await refreshRiverLevels(db, NOW, fetchFn);
    expect(fetchFn.mock.calls.length - calls).toBe(1); // only the failed reading again
    expect(await riverLevelFor(db, "031FWFVY60", NOW)).toBeNull();
  });

  it("adds the river level to a flood alert", async () => {
    // A square around the centre of the South Worcester area, and a postcode inside it.
    await saveFloodArea(
      db,
      {
        id: "031FWFSE450",
        kind: "warning",
        label: "River Severn in South Worcester",
        description: null,
        county: null,
      },
      {
        type: "Polygon",
        coordinates: [
          [
            [-2.23, 52.175],
            [-2.22, 52.175],
            [-2.22, 52.185],
            [-2.23, 52.185],
            [-2.23, 52.175],
          ],
        ],
      },
    );
    const user = await db.query<{ id: string }>(
      "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', 'w') RETURNING id",
    );
    await db.query(
      `INSERT INTO subscriptions (user_id, postcode, label, location, district, country, flood_status)
       VALUES ($1, 'WR1 2NF', 'Home', ST_MakePoint(-2.2245, 52.18)::geography, 'WR1', 'England', 'in_warning_area')`,
      [user.rows[0]!.id],
    );
    await active("031FWFSE450");
    await refreshRiverLevels(db, NOW, fakeEa());
    const sent: string[] = [];
    const channel: Channel = {
      name: "test",
      async send(_to, text) {
        sent.push(text);
      },
    };

    await notifyFloods(db, {
      channels: { telegram: channel },
      now: NOW,
      fetchFn: fakeEa(),
    });

    expect(sent[0]).toContain(
      [
        "<blockquote>River levels are rising.</blockquote>",
        "",
        "📏 River Severn at Diglis: 0.80 m and rising (usually 0.55–2.80 m), reading at 22:51.",
        "",
        "📞 Floodline <b>0345 988 1188</b>",
      ].join("\n"),
    );
  });
});
