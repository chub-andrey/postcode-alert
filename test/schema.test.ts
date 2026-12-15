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

it("applies each migration once when two runs start together", async () => {
  const url = await createTestDb("migrate_race");
  const clients = [
    new pg.Client({ connectionString: url }),
    new pg.Client({ connectionString: url }),
  ];
  await Promise.all(clients.map((c) => c.connect()));
  try {
    const [first, second] = await Promise.all(clients.map((c) => migrate(c)));

    expect([...first!, ...second!].sort()).toEqual([
      "001_users_and_subscriptions.sql",
      "002_case_insensitive_labels.sql",
    ]);
  } finally {
    await Promise.all(clients.map((c) => c.end()));
  }
});
