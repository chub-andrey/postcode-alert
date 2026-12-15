import pg from "pg";
import { consoleChannel } from "../channels/console.js";
import { migrate } from "../db/migrate.js";
import { pollEaFloods } from "../ingest/poll-ea-flood.js";
import type { Change } from "../ingest/sync-events.js";
import { notifyFloods } from "../notify/flood.js";

// Polls EA flood warnings, keeps the events table current and sends what is due.
// No real channel yet: messages for every user are printed here instead.
//   npm run poll            every 5 minutes until stopped (Ctrl+C)
//   npm run poll -- --once  one round, then exit

const INTERVAL_MS = 5 * 60 * 1000;

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env first.");
  process.exit(1);
}

const printer = consoleChannel();
const CHANNELS = { telegram: printer, push: printer, whatsapp: printer };

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await migrate(db);

async function round(): Promise<void> {
  const time = new Date().toLocaleTimeString("en-GB", {
    timeZone: "Europe/London",
  });
  const result = await pollEaFloods(db);
  if (result.ok) {
    report(time, result.changes);
  } else {
    console.log(
      `${time}  EA floods: fetch failed, nothing changed (${result.error})`,
    );
  }
  // Runs even after a failed fetch: held messages (quiet hours, failed sends) still go out.
  const sent = await notifyFloods(db, { channels: CHANNELS });
  console.log(
    `${time}  Messages: ${sent.sent} sent, ${sent.held} held for quiet hours, ${sent.failed} failed`,
  );
}

function report(time: string, changes: Change[]): void {
  const told = changes.filter((c) =>
    ["new", "level_changed", "ended"].includes(c.kind),
  );
  const textOnly = changes.filter((c) => c.kind === "text_only").length;
  console.log(
    `${time}  EA floods: ${changes.length} tracked, ${told.length} changes to announce, ${textOnly} text-only edits`,
  );
  for (const c of told)
    console.log(`          ${c.kind.padEnd(13)} ${c.sourceId} (v${c.version})`);
}

if (process.argv.includes("--once")) {
  await round();
  await db.end();
} else {
  await round();
  setInterval(() => {
    round().catch((err: unknown) => console.error("Round crashed:", err));
  }, INTERVAL_MS);
}
