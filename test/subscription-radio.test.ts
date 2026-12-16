import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PostcodeLookup } from "../src/postcodes-io.js";
import {
  fillMissingPlaces,
  radioForSubscription,
} from "../src/radio/subscription-radio.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("subscription_radio");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query("TRUNCATE users CASCADE");
});

/** A postcode followed before we stored the place, as after migration 012. */
async function oldSubscription(postcode: string): Promise<string> {
  const user = await db.query<{ id: string }>(
    "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', $1) RETURNING id",
    [postcode],
  );
  const sub = await db.query<{ id: string }>(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district, country)
     VALUES ($1, $2, 'Home', ST_MakePoint(-3.05, 52.86)::geography, 'SY10', 'England')
     RETURNING id`,
    [user.rows[0]!.id, postcode],
  );
  return sub.rows[0]!.id;
}

// SY10 8PG as postcodes.io gives it.
const found: PostcodeLookup = {
  status: "found",
  postcode: "SY10 8PG",
  outcode: "SY10",
  latitude: 52.86,
  longitude: -3.05,
  country: "England",
  region: "West Midlands",
  adminCounty: null,
  adminDistrict: "Shropshire",
};

describe("fillMissingPlaces", () => {
  it("looks up postcodes added before we stored the place, once", async () => {
    const id = await oldSubscription("SY10 8PG");
    expect(await radioForSubscription(db, id)).toBeNull();
    let calls = 0;
    const lookup = async () => {
      calls++;
      return found;
    };

    expect(await fillMissingPlaces(db, lookup)).toBe(1);
    expect(await fillMissingPlaces(db, lookup)).toBe(0);

    expect(calls).toBe(1);
    expect(await radioForSubscription(db, id)).toEqual({
      station: "BBC Radio Shropshire",
      mhz: 96,
      site: "The Wrekin",
    });
  });

  it("tries again later when the lookup fails", async () => {
    await oldSubscription("SY10 8PG");
    const down = async (): Promise<PostcodeLookup> => {
      throw new Error("postcodes.io timed out");
    };

    expect(await fillMissingPlaces(db, down)).toBe(0);
    expect(await fillMissingPlaces(db, async () => found)).toBe(1);
  });

  it("stops asking about a postcode postcodes.io no longer knows", async () => {
    const id = await oldSubscription("SY10 8PG");
    let calls = 0;
    const gone = async (): Promise<PostcodeLookup> => {
      calls++;
      return { status: "not_found", postcode: "SY10 8PG" };
    };

    await fillMissingPlaces(db, gone);
    await fillMissingPlaces(db, gone);

    expect(calls).toBe(1);
    expect(await radioForSubscription(db, id)).toBeNull();
  });
});
