import pg from "pg";
import { migrate } from "../db/migrate.js";
import { loadNetworkAreas } from "../network-areas.js";

// The /test sandbox: a database of its own on the same server, with its own pool. Test
// scenarios never get a connection to the working database, and refuse to run anywhere
// whose name does not end in _sandbox.

export const SANDBOX_SUFFIX = "_sandbox";

/** The sandbox's URL: the working database's name plus _sandbox, on the same server. */
export function sandboxUrl(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  const name = decodeURIComponent(url.pathname.slice(1));
  if (!name) throw new Error("DATABASE_URL names no database.");
  if (name.endsWith(SANDBOX_SUFFIX))
    throw new Error("DATABASE_URL is a sandbox already: give the working one.");
  if (!/^[A-Za-z0-9_]+$/.test(name))
    throw new Error(`Unusual database name "${name}": no sandbox made.`);
  url.pathname = `/${name}${SANDBOX_SUFFIX}`;
  return url.href;
}

/** Throws unless this connection is to a sandbox database. Every scenario calls it first. */
export async function assertSandbox(db: pg.ClientBase): Promise<void> {
  const r = await db.query<{ name: string }>(
    "SELECT current_database() AS name",
  );
  const name = r.rows[0]?.name ?? "";
  if (!name.endsWith(SANDBOX_SUFFIX))
    throw new Error(
      `Refusing to run a test in "${name}": it is not a sandbox database.`,
    );
}

/**
 * Creates the sandbox database if it is missing, brings it up to date, and returns a pool
 * for it alone. CREATE DATABASE is the one statement sent to the server through the
 * working database's URL; it reads and writes none of that database's tables.
 */
export async function openSandbox(databaseUrl: string): Promise<pg.Pool> {
  const url = sandboxUrl(databaseUrl);
  const name = new URL(url).pathname.slice(1);
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  try {
    const exists = await admin.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [name],
    );
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const client = await pool.connect();
  try {
    await assertSandbox(client);
    await migrate(client as unknown as pg.Client);
    await loadNetworkAreas(client);
    // The /test checklist's progress lives only here.
    await client.query(
      `CREATE TABLE IF NOT EXISTS test_checks (
         item   text PRIMARY KEY,
         result text NOT NULL CHECK (result IN ('ok', 'bug')),
         note   text,
         at     timestamptz NOT NULL
       )`,
    );
  } finally {
    client.release();
  }
  return pool;
}

/** Everything a scenario leaves behind, so the next one starts clean. Checks, flood area outlines and network areas stay. */
export async function resetSandbox(db: pg.ClientBase): Promise<void> {
  await assertSandbox(db);
  await db.query(
    `TRUNCATE users, events, deliveries, feed_health, feed_poll_days, sent_messages,
       user_actions, aq_points, maintenance_runs, flood_area_gauges CASCADE`,
  );
}
