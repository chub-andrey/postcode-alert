import pg from "pg";
import { migrate } from "../../src/db/migrate.js";

const SERVER_URL =
  process.env.DATABASE_URL ??
  "postgres://postcode_alert:postcode_alert@localhost:5432/postcode_alert";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Drops and recreates an empty database `postcode_alert_test_<name>` and returns its URL.
 * Each test file passes its own name, so files can run in parallel.
 * Refuses to touch anything but a local server.
 */
export async function createTestDb(name: string): Promise<string> {
  const server = new URL(SERVER_URL);
  if (!LOCAL_HOSTS.has(server.hostname)) {
    throw new Error(
      `Refusing to create test databases on ${server.hostname}; use a local server.`,
    );
  }
  // Mutation testing runs the same file in several workers at once: one database each.
  const worker = process.env.STRYKER_MUTATOR_WORKER;
  const dbName = `postcode_alert_test_${name}${worker ? `_w${worker}` : ""}`;
  if (!/^[a-z0-9_]+$/.test(dbName))
    throw new Error(`Bad test database name: ${dbName}`);

  const admin = new pg.Client({ connectionString: server.href });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${dbName}`);
  } finally {
    await admin.end();
  }

  server.pathname = `/${dbName}`;
  return server.href;
}

/** Creates a fresh test database, applies all migrations and returns a connected client. */
export async function freshTestDb(name: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: await createTestDb(name) });
  await client.connect();
  await migrate(client);
  return client;
}
