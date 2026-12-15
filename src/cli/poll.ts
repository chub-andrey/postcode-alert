import pg from "pg";
import { migrate } from "../db/migrate.js";
import { pollEaFloods } from "../ingest/poll-ea-flood.js";

// Polls EA flood warnings and keeps the events table current. Sends nothing yet.
//   npm run poll            every 5 minutes until stopped (Ctrl+C)
//   npm run poll -- --once  one poll, then exit

const INTERVAL_MS = 5 * 60 * 1000;

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env first.");
  process.exit(1);
}

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await migrate(db);

async function pollOnce(): Promise<void> {
  const time = new Date().toLocaleTimeString("en-GB", {
    timeZone: "Europe/London",
  });
  const result = await pollEaFloods(db);
  if (!result.ok) {
    console.log(
      `${time}  EA floods: fetch failed, nothing changed (${result.error})`,
    );
    return;
  }
  const told = result.changes.filter((c) =>
    ["new", "level_changed", "ended"].includes(c.kind),
  );
  const textOnly = result.changes.filter((c) => c.kind === "text_only").length;
  console.log(
    `${time}  EA floods: ${result.changes.length} tracked, ${told.length} to announce, ${textOnly} text-only edits`,
  );
  for (const c of told)
    console.log(`          ${c.kind.padEnd(13)} ${c.sourceId} (v${c.version})`);
}

if (process.argv.includes("--once")) {
  await pollOnce();
  await db.end();
} else {
  await pollOnce();
  setInterval(() => {
    pollOnce().catch((err: unknown) => console.error("Poll crashed:", err));
  }, INTERVAL_MS);
}
