import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  BotLogic,
  type PendingHomes,
  type PendingPostcodes,
} from "../src/bot/logic.js";
import type { Channel, ChannelButton } from "../src/channels/channel.js";
import {
  floodPointMetres,
  saveFloodArea,
  shouldAskForHome,
} from "../src/flood-relevance.js";
import type { AreaGeometry } from "../src/ingest/ea-flood-areas.js";
import { syncEvents } from "../src/ingest/sync-events.js";
import { notifyFloods } from "../src/notify/flood.js";
import type { PostcodeLookup } from "../src/postcodes-io.js";
import { freshTestDb } from "./helpers/test-db.js";

// Ask for the home's exact spot only where it can change anything: postcodes on the edge of a
// flood area. The area here is a made-up rectangle, about 2.7 km wide and 4.4 km tall, so
// distances from its edges are easy to reason about (0.001° of latitude ≈ 111 m).

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("home_spot");
});

afterAll(async () => {
  await db?.end();
});

const AREA = "999FWTEDGE";
const SQUARE: AreaGeometry = {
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

/** Points by where they sit against the area (north edge at latitude 52.02). */
const DEEP_INSIDE = { lat: 52.0, lon: -1.0 }; // 2.2 km from every edge
const FAR_AWAY = { lat: 52.05, lon: -1.0 }; // 3.3 km north
const EDGE_OUTSIDE = { lat: 52.021, lon: -1.0 }; // 110 m north of the edge
const EDGE_INSIDE = { lat: 52.018, lon: -1.0 }; // 220 m inside
const NOON = new Date("2026-12-15T12:00:00Z");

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
});

let nextUser = 1;

async function subscribe(
  at: { lat: number; lon: number },
  floodStatus = "in_warning_area",
): Promise<{ chat: string; id: string }> {
  const chat = `home-${nextUser++}`;
  const user = await db.query<{ id: string }>(
    "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', $1) RETURNING id",
    [chat],
  );
  const sub = await db.query<{ id: string }>(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district, country, flood_status)
     VALUES ($1, 'ED1 1GE', 'Home', ST_MakePoint($2, $3)::geography, 'ED1', 'England', $4)
     RETURNING id`,
    [user.rows[0]!.id, at.lon, at.lat, floodStatus],
  );
  return { chat, id: sub.rows[0]!.id };
}

async function setHome(id: string, at: { lat: number; lon: number }) {
  await db.query(
    "UPDATE subscriptions SET home_location = ST_MakePoint($2, $3)::geography WHERE id = $1",
    [id, at.lon, at.lat],
  );
}

describe("when to ask for the home's spot", () => {
  it("never for a postcode fully inside or fully outside a flood area", async () => {
    expect(await shouldAskForHome(db, (await subscribe(DEEP_INSIDE)).id)).toBe(
      false,
    );
    expect(
      await shouldAskForHome(db, (await subscribe(FAR_AWAY, "not_in_area")).id),
    ).toBe(false);
  });

  it("for a postcode on the edge, just inside or just outside", async () => {
    expect(await shouldAskForHome(db, (await subscribe(EDGE_INSIDE)).id)).toBe(
      true,
    );
    expect(await shouldAskForHome(db, (await subscribe(EDGE_OUTSIDE)).id)).toBe(
      true,
    );
  });

  it("not once the spot is set, and not where flood alerts are not available", async () => {
    const set = await subscribe(EDGE_OUTSIDE);
    await setHome(set.id, EDGE_OUTSIDE);
    expect(await shouldAskForHome(db, set.id)).toBe(false);
    expect(
      await shouldAskForHome(
        db,
        (await subscribe(EDGE_OUTSIDE, "unavailable")).id,
      ).catch(() => "error"),
    ).toBe(false);
  });
});

/** Records each message with its buttons. */
function inbox() {
  const sent: { to: string; text: string; buttons?: ChannelButton[][] }[] = [];
  const channel: Channel = {
    name: "test",
    async send(to, text, buttons) {
      sent.push({ to, text, buttons });
    },
  };
  return { sent, channels: { telegram: channel } };
}

async function alert() {
  await syncEvents(db, "ea_flood", [
    {
      source: "ea_flood",
      sourceId: AREA,
      type: "flood",
      severity: "flood_warning",
      status: "active",
      title: "Flood warning",
      details: "River levels are rising.",
      validFrom: null,
      raw: {},
    },
  ]);
  const box = inbox();
  await notifyFloods(db, {
    channels: box.channels,
    now: NOON,
    fetchFn: (async () => {
      throw new Error("no network in tests");
    }) as typeof fetch,
  });
  return box.sent;
}

const homeButtonOf = (id: string) => [
  { text: "Is this my house?", data: `home:${id}` },
];

describe("flood alerts and the home's spot", () => {
  it("adds 'Is this my house?' only for postcodes on the edge", async () => {
    const deep = await subscribe(DEEP_INSIDE);
    const edge = await subscribe(EDGE_OUTSIDE);

    const sent = await alert();

    const byChat = new Map(sent.map((m) => [m.to, m.buttons]));
    expect(byChat.get(deep.chat)).toEqual([
      [{ text: "What help can I get?", data: "help" }],
    ]);
    expect(byChat.get(edge.chat)).toEqual([
      [{ text: "What help can I get?", data: "help" }],
      homeButtonOf(edge.id),
    ]);
  });

  it("goes by the home's spot once set: no alert for a house outside the area", async () => {
    const outside = await subscribe(EDGE_OUTSIDE);
    await setHome(outside.id, { lat: 52.0215, lon: -1.0 }); // 165 m out
    const inside = await subscribe(EDGE_OUTSIDE);
    await setHome(inside.id, { lat: 52.019, lon: -1.0 }); // 110 m in

    const sent = await alert();

    expect(sent.map((m) => m.to)).toEqual([inside.chat]);
    expect(sent[0]!.buttons).toEqual([
      [{ text: "What help can I get?", data: "help" }],
    ]);
  });
});

describe("who gets a flood alert, at the 500 m and 50 m lines", () => {
  // North edge at latitude 52.02; 0.001° of latitude is about 111 m here.
  const north = (metres: number) => ({
    lat: 52.02 + metres / 111_250,
    lon: -1.0,
  });

  it("sends to a postcode 480 m from the area, not to one 520 m away", async () => {
    const near = await subscribe(north(480));
    await subscribe(north(520));

    expect((await alert()).map((m) => m.to)).toEqual([near.chat]);
  });

  it("sends to a home 40 m from the area, not to one 60 m away, wherever the postcode is", async () => {
    const near = await subscribe(north(100));
    await setHome(near.id, north(40));
    const out = await subscribe(north(100));
    await setHome(out.id, north(60));
    // A postcode far away whose home is inside: the home decides.
    const moved = await subscribe(FAR_AWAY, "not_in_area");
    await setHome(moved.id, EDGE_INSIDE);

    expect((await alert()).map((m) => m.to).sort()).toEqual(
      [near.chat, moved.chat].sort(),
    );
  });

  it("measures how far the point is: 0 inside, metres near, none past 500 m or of the other kind", async () => {
    const at = async (
      where: { lat: number; lon: number },
      kind: "warning" | "alert" = "warning",
    ) => floodPointMetres(db, (await subscribe(where)).id, kind);
    expect(await at(DEEP_INSIDE)).toBe(0);
    expect(await at(north(1))).toBe(1); // just outside is not 0
    expect(await at(north(110))).toBeGreaterThan(100);
    expect(await at(north(110))).toBeLessThan(120);
    expect(await at(north(480))).toBeLessThan(500);
    expect(await at(north(520))).toBeNull();
    expect(await at(FAR_AWAY)).toBeNull();
    expect(await at(DEEP_INSIDE, "alert")).toBeNull();
  });

  it("checks the distances it relies on", async () => {
    const d = async (at: { lat: number; lon: number }) =>
      Number(
        (
          await db.query<{ m: number }>(
            `SELECT ST_Distance(geometry, ST_MakePoint($1, $2)::geography) AS m
             FROM flood_areas WHERE id = $3`,
            [at.lon, at.lat, AREA],
          )
        ).rows[0]!.m,
      );
    expect(Math.round(await d(north(480)))).toBeGreaterThanOrEqual(475);
    expect(await d(north(480))).toBeLessThan(500);
    expect(await d(north(520))).toBeGreaterThan(500);
    expect(await d(north(40))).toBeLessThan(50);
    expect(await d(north(60))).toBeGreaterThan(50);
  });
});

describe("setting the home's spot in the bot", () => {
  /** Fake EA: our made-up area, wherever the search is. */
  const fakeEa = (async (url: string | URL | Request) => {
    const path = new URL(url.toString()).pathname;
    if (path === "/flood-monitoring/id/floodAreas")
      return new Response(
        JSON.stringify({
          items: [{ notation: AREA, label: "Test river at Edge" }],
        }),
      );
    if (path.endsWith("/polygon"))
      return new Response(
        JSON.stringify({
          type: "FeatureCollection",
          features: [{ type: "Feature", geometry: SQUARE, properties: {} }],
        }),
      );
    throw new Error(`Unexpected request: ${path}`);
  }) as typeof fetch;

  const POINTS: Record<string, { lat: number; lon: number }> = {
    "ED1 1GE": EDGE_OUTSIDE,
    "DP1 1IN": DEEP_INSIDE,
  };
  async function lookup(input: string): Promise<PostcodeLookup> {
    const postcode = input.trim().toUpperCase();
    const at = POINTS[postcode]!;
    return {
      status: "found",
      postcode,
      outcode: postcode.split(" ")[0]!,
      latitude: at.lat,
      longitude: at.lon,
      country: "England",
      region: null,
      adminCounty: null,
      adminDistrict: null,
    };
  }

  const pending: PendingPostcodes = new Map();
  const pendingHomes: PendingHomes = new Map();
  const bot = () =>
    new BotLogic(db, {
      lookup,
      fetchFn: fakeEa,
      pending,
      pendingHomes,
      now: () => NOON,
    });

  async function add(chat: string, postcode: string) {
    await bot().text(chat, postcode);
    return (await bot().text(chat, "Home")).reply;
  }

  it("offers it once when an edge postcode is added, and Skip just says how to do it later", async () => {
    const card = await add("c1", "ED1 1GE");
    expect(card.text).toContain(
      "The edge of a flood area runs near this postcode",
    );
    const [help, offer] = card.buttons!;
    expect(help).toEqual([{ text: "What help can I get?", data: "help" }]);
    expect(offer!.map((b) => b.text)).toEqual([
      "📍 Set my home's spot",
      "Skip",
    ]);

    const skipped = await bot().callback("c1", offer![1]!.data);
    expect(skipped.edit).toBeNull();
    expect(skipped.reply?.text).toContain("/home");
  });

  it("does not offer it for a postcode deep inside a flood area", async () => {
    const card = await add("c2", "DP1 1IN");
    expect(card.text).not.toContain("on the edge");
    expect(card.buttons).toHaveLength(1);
  });

  it("takes a sent location, re-checks flood status and removes the location keyboard", async () => {
    const card = await add("c3", "ED1 1GE");
    const asked = await bot().callback("c3", card.buttons![1]![0]!.data);
    expect(asked.reply?.keyboard).toBe("location");
    expect(asked.reply?.text).toContain("move the pin onto your house");

    // Typing while we wait for a location: a reminder, not a postcode lookup.
    expect((await bot().text("c3", "12")).reply.text).toContain("/cancel");

    const saved = await bot().location("c3", 52.0215, -1.0); // 165 m outside
    expect(saved.changed).toBe(true);
    expect(saved.reply.keyboard).toBe("remove");
    expect(saved.reply.text).toContain(
      "outside the Environment Agency's flood areas",
    );
    expect(saved.reply.text).toContain("follow local advice"); // a hint, never "you're safe"
    expect((await bot().list("c3")).text).toContain("not in a flood area");
  });

  it("refuses a spot far from the postcode and keeps waiting", async () => {
    await add("c4", "ED1 1GE");
    await bot().home("c4");
    const far = await bot().location("c4", 52.1, -1.0); // 8.8 km away
    expect(far.changed).toBe(false);
    expect(far.reply.text).toMatch(/^That spot is 8\.8 km from ED1 1GE\./);

    const ok = await bot().location("c4", 52.019, -1.0);
    expect(ok.reply.text).toContain("Your home is in a flood warning area");

    // 33 m outside the edge: still alerted (50 m around a home), but not "in" it.
    await bot().home("c4");
    const near = await bot().location("c4", 52.0203, -1.0);
    expect(near.reply.text).toContain(
      "Your home is just outside a flood warning area. You'll still get its flood alerts.",
    );
    expect(near.reply.text).not.toContain("Your home is in");
  });

  it("ignores a location nobody asked for, and /cancel stops waiting", async () => {
    await add("c5", "ED1 1GE");
    expect((await bot().location("c5", 52.0, -1.0)).reply.text).toContain(
      "/home",
    );
    await bot().home("c5");
    expect(bot().cancel("c5").keyboard).toBe("remove");
    expect((await bot().location("c5", 52.0, -1.0)).changed).toBe(false);
  });

  it("keeps other people's postcodes out of reach", async () => {
    await add("c6", "ED1 1GE");
    const other = await db.query<{ id: string }>(
      "SELECT s.id FROM subscriptions s JOIN users u ON u.id = s.user_id WHERE u.channel_user_id = 'c6'",
    );
    const reply = await bot().callback("c7", `home:${other.rows[0]!.id}`);
    expect(reply.reply?.text).toBe("That postcode was already removed.");
  });
});
