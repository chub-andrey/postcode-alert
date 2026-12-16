import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkFloodRelevance, floodCheckAt } from "../src/flood-relevance.js";
import type { PostcodeLookup } from "../src/postcodes-io.js";
import {
  addSubscription,
  findOrCreateUser,
  listSubscriptions,
} from "../src/subscriptions.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;
let nextUser = 1;

beforeAll(async () => {
  db = await freshTestDb("flood_relevance");
});

afterAll(async () => {
  await db?.end();
});

function fixtureText(name: string): string {
  return readFileSync(
    new URL(`./fixtures/ea-flood/${name}`, import.meta.url),
    "utf8",
  );
}

const AREAS_PATH = "/flood-monitoring/id/floodAreas";

/** Fake EA: the flood area list (optionally filtered) and every saved polygon. */
function fakeEa(keepAreas?: string[]) {
  return vi.fn(async (url: string | URL | Request) => {
    const path = new URL(url.toString()).pathname;
    if (path === AREAS_PATH) {
      const list = JSON.parse(
        fixtureText("flood-areas-near-sw1a-1aa.json"),
      ) as {
        items: { notation: string }[];
      };
      if (keepAreas)
        list.items = list.items.filter((i) => keepAreas.includes(i.notation));
      return Response.json(list);
    }
    const polygon =
      /^\/flood-monitoring\/id\/floodAreas\/([^/]+)\/polygon$/.exec(path);
    if (polygon)
      return new Response(fixtureText(`flood-area-${polygon[1]}-polygon.json`));
    throw new Error(`Unexpected request: ${path}`);
  });
}

/** Adds SW1A 1AA (real coordinates) for a new user, as if it were in `country`. */
async function addSw1a(country = "England"): Promise<string> {
  const user = await findOrCreateUser(db, "telegram", `flood-${nextUser++}`);
  const lookup = async (): Promise<PostcodeLookup> => ({
    status: "found",
    postcode: "SW1A 1AA",
    outcode: "SW1A",
    latitude: 51.50101,
    longitude: -0.141563,
    country,
    region: "London",
    adminCounty: null,
    adminDistrict: "Westminster",
  });
  const result = await addSubscription(db, user.id, "SW1A 1AA", "Home", lookup);
  if (result.status !== "added")
    throw new Error(`Setup failed: ${result.status}`);
  return result.subscription.id;
}

async function savedStatus(subscriptionId: string): Promise<string> {
  const row = await db.query<{ flood_status: string }>(
    "SELECT flood_status FROM subscriptions WHERE id = $1",
    [subscriptionId],
  );
  return row.rows[0]!.flood_status;
}

describe("checkFloodRelevance", () => {
  it("marks a postcode next to a Flood Warning area as in_warning_area and caches the outlines", async () => {
    const id = await addSw1a();
    const fetchFn = fakeEa();

    expect(await checkFloodRelevance(db, id, fetchFn)).toBe("in_warning_area");
    expect(await savedStatus(id)).toBe("in_warning_area");
    const cached = await db.query(
      "SELECT 1 FROM flood_areas WHERE geometry IS NOT NULL",
    );
    expect(cached.rowCount).toBe(8);
  });

  it("does not fetch cached outlines again", async () => {
    const id = await addSw1a();
    const fetchFn = fakeEa();

    await checkFloodRelevance(db, id, fetchFn);

    // Only the area list; all 8 polygons were cached by the previous test.
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("marks a postcode within 500 m of a wide Flood Alert area only as in_alert_area", async () => {
    // Real list with the Flood Warning area at 27 m removed; the alert area 063WAT232N is 27 m away.
    const id = await addSw1a();

    const status = await checkFloodRelevance(
      db,
      id,
      fakeEa(["063WAT232N", "063FWT23WestminA"]),
    );

    expect(status).toBe("in_alert_area");
  });

  it("marks a postcode with flood areas only further than 500 m away as not_in_area", async () => {
    // Real list with only the two areas 924 m and 1365 m away kept.
    const id = await addSw1a();

    const status = await checkFloodRelevance(
      db,
      id,
      fakeEa(["063FWT23WestminB", "063FWT23BermH"]),
    );

    expect(status).toBe("not_in_area");
  });

  it("marks postcodes outside England as unavailable without asking EA", async () => {
    const id = await addSw1a("Scotland");
    const fetchFn = fakeEa();

    expect(await checkFloodRelevance(db, id, fetchFn)).toBe("unavailable");
    expect(fetchFn).not.toHaveBeenCalled();
    const [sub] = await listSubscriptions(
      db,
      (
        await db.query<{ user_id: string }>(
          "SELECT user_id FROM subscriptions WHERE id = $1",
          [id],
        )
      ).rows[0]!.user_id,
    );
    expect(sub).toMatchObject({
      country: "Scotland",
      floodStatus: "unavailable",
    });
  });

  it("leaves the status unknown when EA fails, so it can be retried", async () => {
    const id = await addSw1a();
    const fetchFn = vi.fn(
      async () => new Response("Service Unavailable", { status: 503 }),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await checkFloodRelevance(db, id, fetchFn)).toBe("unknown");
    expect(await savedStatus(id)).toBe("unknown");
  });
});

describe("floodCheckAt", () => {
  it("lists nearby flood areas nearest first, with distances from the real outlines", async () => {
    const check = await floodCheckAt(
      db,
      { country: "England", latitude: 51.50101, longitude: -0.141563 },
      fakeEa(),
    );

    expect(check.status).toBe("in_warning_area");
    expect(
      check.areas.map((a) => [a.id, a.kind, Math.round(a.metres)]),
    ).toEqual([
      ["063FWT23WestminC", "warning", 27],
      ["063WAT232N", "alert", 27],
      ["063FWT23WestminA", "warning", 569],
      ["063FWT23WestminB", "warning", 924],
      ["063WAT23Central", "alert", 1179],
      ["063FWT23BermH", "warning", 1365],
      ["063WAT232S", "alert", 1365],
      ["064FAG99SElondon", "alert", 8828],
    ]);
  });
});
