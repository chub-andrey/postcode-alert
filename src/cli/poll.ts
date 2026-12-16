import pg from "pg";
import { consoleChannel } from "../channels/console.js";
import { migrate } from "../db/migrate.js";
import { pollAirQuality } from "../ingest/poll-defra-aq.js";
import { pollEaFloods } from "../ingest/poll-ea-flood.js";
import { pollNgedPowerCuts } from "../ingest/poll-nged.js";
import { pollNpgPowerCuts } from "../ingest/poll-npg.js";
import { pollSsenPowerCuts } from "../ingest/poll-ssen.js";
import { pollUkpnPowerCuts } from "../ingest/poll-ukpn.js";
import type { Change } from "../ingest/sync-events.js";
import { notifyAirQuality } from "../notify/air-quality.js";
import { notifyFloods } from "../notify/flood.js";
import { notifyPowerCuts } from "../notify/power.js";
import { notifyWeather } from "../notify/weather.js";
import {
  newMetOfficePollState,
  pollMetOfficeWarnings,
} from "../ingest/poll-met-office.js";

// Polls EA flood warnings and NGED power cuts (every 5 minutes) and the DEFRA air quality forecast (hourly)
// and sends what is due.
// No real channel yet: messages for every user are printed here instead.
//   npm run poll            every 5 minutes until stopped (Ctrl+C)
//   npm run poll -- --once  one round, then exit

const INTERVAL_MS = 5 * 60 * 1000;
const AIR_INTERVAL_MS = 60 * 60 * 1000;
let lastAirFetch = 0;

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env first.");
  process.exit(1);
}

const printer = consoleChannel();
const CHANNELS = { telegram: printer, push: printer, whatsapp: printer };

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await migrate(db);

const weatherState = newMetOfficePollState();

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
  for (const [name, poll] of [
    ["NGED", pollNgedPowerCuts],
    ["UKPN", pollUkpnPowerCuts],
    ["SSEN", pollSsenPowerCuts],
    ["Northern Powergrid", pollNpgPowerCuts],
  ] as const) {
    const power = await poll(db);
    console.log(
      power.ok
        ? `${time}  ${name} power cuts: OK, ${power.changes.length} cuts tracked`
        : `${time}  ${name} power cuts: FAILED (${power.error})`,
    );
  }
  const metOfficeKey = process.env.METOFFICE_NSWWS_API_KEY?.trim();
  if (metOfficeKey) {
    const weather = await pollMetOfficeWarnings(db, metOfficeKey, weatherState);
    console.log(
      weather.ok
        ? `${time}  Met Office warnings: OK, ${weather.changes.length} changes`
        : `${time}  Met Office warnings: FAILED (${weather.error})`,
    );
  }
  // The air quality forecast is issued once a day: once an hour is plenty.
  if (Date.now() - lastAirFetch >= AIR_INTERVAL_MS) {
    lastAirFetch = Date.now();
    const air = await pollAirQuality(db);
    console.log(
      air.ok
        ? `${time}  DEFRA air quality: OK, ${air.points} forecast points`
        : `${time}  DEFRA air quality: FAILED (${air.error})`,
    );
  }
  // Runs even after a failed fetch: held messages (quiet hours, failed sends) still go out.
  for (const [what, r] of [
    ["Flood messages", await notifyFloods(db, { channels: CHANNELS })],
    [
      "Air quality messages",
      await notifyAirQuality(db, { channels: CHANNELS }),
    ],
    ["Power cut messages", await notifyPowerCuts(db, { channels: CHANNELS })],
    ["Weather messages", await notifyWeather(db, { channels: CHANNELS })],
  ] as const) {
    console.log(
      `${time}  ${what}: ${r.sent} sent, ${r.held} held for quiet hours, ${r.failed} failed`,
    );
  }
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
