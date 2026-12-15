import pg from "pg";
import { migrate } from "../../src/db/migrate.js";

const ADMIN_URL =
  process.env.DATABASE_URL ??
  "postgres://postcode_alert:postcode_alert@localhost:5432/postcode_alert";
const TEST_DB = "postcode_alert_test";

/** Recreates an empty test database, applies all migrations and returns a connected client. */
export async function freshTestDb(): Promise<pg.Client> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  await admin.end();

  const url = new URL(ADMIN_URL);
  url.pathname = `/${TEST_DB}`;
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  await migrate(client);
  return client;
}
