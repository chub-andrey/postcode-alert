import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PostcodeLookup } from "../src/postcodes-io.js";
import {
  addSubscription,
  deleteUser,
  findOrCreateUser,
  listSubscriptions,
  MAX_SUBSCRIPTIONS,
  removeSubscription,
} from "../src/subscriptions.js";
import { migrate } from "../src/db/migrate.js";
import { createTestDb } from "./helpers/test-db.js";

let db: pg.Client;
let dbUrl: string;
let nextUser = 1;

beforeAll(async () => {
  dbUrl = await createTestDb("subscriptions");
  db = new pg.Client({ connectionString: dbUrl });
  await db.connect();
  await migrate(db);
});

afterAll(async () => {
  await db?.end();
});

// Offline stand-in for postcodes.io: "XX1 1XX"-style inputs map to a found postcode.
async function fakeLookup(input: string): Promise<PostcodeLookup> {
  const postcode = input.trim().toUpperCase();
  if (postcode === "NOT A POSTCODE") return { status: "invalid", input };
  if (postcode === "ZZ99 1ZZ") return { status: "not_found", postcode };
  if (postcode === "AB1 0AA") {
    return {
      status: "terminated",
      postcode,
      terminatedYear: 1996,
      terminatedMonth: 6,
    };
  }
  return {
    status: "found",
    postcode,
    outcode: postcode.split(" ")[0]!,
    latitude: 51.501,
    longitude: -0.1416,
    country: "England",
    region: "London",
    adminCounty: null,
    adminDistrict: null,
  };
}

async function newUserId(): Promise<string> {
  const user = await findOrCreateUser(db, "telegram", String(nextUser++));
  return user.id;
}

const add = (userId: string, postcode: string, label: string) =>
  addSubscription(db, userId, postcode, label, fakeLookup);

describe("findOrCreateUser", () => {
  it("returns the same user for the same channel account", async () => {
    const first = await findOrCreateUser(db, "telegram", "777");
    const again = await findOrCreateUser(db, "telegram", "777");

    expect(again).toEqual(first);
    expect(first).toMatchObject({
      channel: "telegram",
      channelUserId: "777",
      language: "en",
    });
  });
});

describe("addSubscription", () => {
  it("saves a postcode with its label, location and district", async () => {
    const userId = await newUserId();

    const result = await add(userId, "sw1a 1aa", " Home ");

    expect(result).toMatchObject({
      status: "added",
      subscription: { postcode: "SW1A 1AA", label: "Home", district: "SW1A" },
    });
    const [saved] = await listSubscriptions(db, userId);
    expect(saved).toMatchObject({
      postcode: "SW1A 1AA",
      latitude: 51.501,
      longitude: -0.1416,
    });
  });

  it("passes on lookup problems as statuses", async () => {
    const userId = await newUserId();

    expect(await add(userId, "not a postcode", "Home")).toEqual({
      status: "invalid_postcode",
    });
    expect(await add(userId, "ZZ99 1ZZ", "Home")).toEqual({
      status: "not_found",
    });
    expect(await add(userId, "AB1 0AA", "Home")).toEqual({
      status: "terminated",
    });
    expect(await listSubscriptions(db, userId)).toEqual([]);
  });

  it("rejects an empty or overlong label without looking up the postcode", async () => {
    const userId = await newUserId();

    expect(await add(userId, "SW1A 1AA", "   ")).toEqual({
      status: "bad_label",
    });
    expect(await add(userId, "SW1A 1AA", "x".repeat(31))).toEqual({
      status: "bad_label",
    });
  });

  it("reports a duplicate postcode or label", async () => {
    const userId = await newUserId();
    await add(userId, "SW1A 1AA", "Home");

    expect(await add(userId, "SW1A 1AA", "Work")).toEqual({
      status: "duplicate_postcode",
    });
    expect(await add(userId, "M1 1AE", "HOME")).toEqual({
      status: "duplicate_label",
    });
  });

  it(`stops at ${MAX_SUBSCRIPTIONS} postcodes, even when adds run in parallel`, async () => {
    const userId = await newUserId();
    const results = await Promise.all(
      Array.from({ length: MAX_SUBSCRIPTIONS + 2 }, (_, i) =>
        // Separate connections so the adds really race.
        freshClientAdd(userId, `E${i + 1} 1AA`, `Place ${i + 1}`),
      ),
    );

    expect(results.filter((r) => r.status === "added")).toHaveLength(
      MAX_SUBSCRIPTIONS,
    );
    expect(results.filter((r) => r.status === "limit_reached")).toHaveLength(2);
  });
});

describe("removeSubscription and deleteUser", () => {
  it("removes one postcode by label, ignoring case", async () => {
    const userId = await newUserId();
    await add(userId, "SW1A 1AA", "Home");
    await add(userId, "M1 1AE", "Mum");

    expect(await removeSubscription(db, userId, "home")).toBe(true);
    expect(await removeSubscription(db, userId, "home")).toBe(false);
    expect((await listSubscriptions(db, userId)).map((s) => s.label)).toEqual([
      "Mum",
    ]);
  });

  it("ignores spaces around the name, and never touches another person's postcode", async () => {
    const me = await newUserId();
    const other = await newUserId();
    await add(me, "SW1A 1AA", "Home");
    await add(other, "M1 1AE", "Home");

    expect(await removeSubscription(db, me, "  Home ")).toBe(true);
    expect(await removeSubscription(db, me, "Home")).toBe(false);
    expect((await listSubscriptions(db, other)).map((s) => s.postcode)).toEqual(
      ["M1 1AE"],
    );
    expect(await deleteUser(db, me)).toBe(true);
    expect(await listSubscriptions(db, other)).toHaveLength(1);
  });

  it("deletes the user together with all their postcodes", async () => {
    const userId = await newUserId();
    await add(userId, "SW1A 1AA", "Home");

    expect(await deleteUser(db, userId)).toBe(true);
    expect(await listSubscriptions(db, userId)).toEqual([]);
    expect(await deleteUser(db, userId)).toBe(false);
  });
});

// Adds on its own connection, so parallel calls really race in the database.
async function freshClientAdd(userId: string, postcode: string, label: string) {
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    return await addSubscription(client, userId, postcode, label, fakeLookup);
  } finally {
    await client.end();
  }
}
