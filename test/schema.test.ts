import { readdir } from "node:fs/promises";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { createTestDb, freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("schema");
});

afterAll(async () => {
  await db?.end();
});

async function createUser(channelUserId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', $1) RETURNING id",
    [channelUserId],
  );
  return result.rows[0]!.id;
}

async function addSubscription(
  userId: string,
  postcode: string,
  label: string,
): Promise<void> {
  await db.query(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district)
     VALUES ($1, $2, $3, ST_MakePoint(-0.14, 51.5)::geography, 'Test')`,
    [userId, postcode, label],
  );
}

it("deleting a user deletes all their subscriptions", async () => {
  const userId = await createUser("42");
  await addSubscription(userId, "SW1A 1AA", "Home");
  await addSubscription(userId, "M1 1AE", "Mum");

  await db.query("DELETE FROM users WHERE id = $1", [userId]);

  const left = await db.query(
    "SELECT 1 FROM subscriptions WHERE user_id = $1",
    [userId],
  );
  expect(left.rowCount).toBe(0);
});

it("rejects the same postcode twice for one user", async () => {
  const userId = await createUser("43");
  await addSubscription(userId, "SW1A 1AA", "Home");

  await expect(addSubscription(userId, "SW1A 1AA", "Work")).rejects.toThrow(
    /duplicate key/,
  );
});

it("treats labels that differ only in case as the same label", async () => {
  const userId = await createUser("44");
  await addSubscription(userId, "SW1A 1AA", "Home");

  await expect(addSubscription(userId, "M1 1AE", "home")).rejects.toThrow(
    /duplicate key/,
  );
});

// Creates a database inside the test, which is slow while other files do the same.
it("applies each migration once when two runs start together", async () => {
  const url = await createTestDb("migrate_race");
  const clients = [
    new pg.Client({ connectionString: url }),
    new pg.Client({ connectionString: url }),
  ];
  await Promise.all(clients.map((c) => c.connect()));
  try {
    const [first, second] = await Promise.all(clients.map((c) => migrate(c)));

    const all = (await readdir(new URL("../migrations/", import.meta.url)))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    expect([...first!, ...second!].sort()).toEqual(all);
  } finally {
    await Promise.all(clients.map((c) => c.end()));
  }
}, 20_000);

async function createEvent(sourceId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO events (source, source_id, type, severity, title, raw)
     VALUES ('ea_flood', $1, 'flood', 'flood_alert', 'Flood alert', '{}')
     RETURNING id`,
    [sourceId],
  );
  return result.rows[0]!.id;
}

it("allows one active event per source item, and a new one after it ends", async () => {
  const first = await createEvent("011WAFED");

  await expect(createEvent("011WAFED")).rejects.toThrow(/duplicate key/);

  await db.query(
    "UPDATE events SET status = 'ended', ended_at = now() WHERE id = $1",
    [first],
  );
  await expect(createEvent("011WAFED")).resolves.toBeDefined();
});

it("records each event version once per subscription and forgets deliveries with the user", async () => {
  const userId = await createUser("45");
  await addSubscription(userId, "SW1A 1AA", "Home");
  const sub = await db.query<{ id: string }>(
    "SELECT id FROM subscriptions WHERE user_id = $1",
    [userId],
  );
  const subscriptionId = sub.rows[0]!.id;
  const eventId = await createEvent("063FWT23WestminC");
  const deliver = (version: number) =>
    db.query(
      `INSERT INTO deliveries (event_id, subscription_id, version, channel)
       VALUES ($1, $2, $3, 'telegram')`,
      [eventId, subscriptionId, version],
    );

  await deliver(1);
  await expect(deliver(1)).rejects.toThrow(/duplicate key/);
  await deliver(2);

  await db.query("DELETE FROM users WHERE id = $1", [userId]);
  const left = await db.query(
    "SELECT 1 FROM deliveries WHERE subscription_id = $1",
    [subscriptionId],
  );
  expect(left.rowCount).toBe(0);
});
