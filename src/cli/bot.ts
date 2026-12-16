import pg from "pg";
import { createTelegramBot, setUpProfile } from "../bot/telegram-bot.js";
import { telegramChannel } from "../channels/telegram.js";
import { migrate } from "../db/migrate.js";
import { recheckUnknownFloodStatus } from "../flood-relevance.js";
import { loadNetworkAreas } from "../network-areas.js";
import { fillMissingPlaces } from "../radio/subscription-radio.js";
import { pollAirQuality } from "../ingest/poll-defra-aq.js";
import { pollEaFloods } from "../ingest/poll-ea-flood.js";
import { pollNgedPowerCuts } from "../ingest/poll-nged.js";
import { pollNpgPowerCuts } from "../ingest/poll-npg.js";
import { pollSsenPowerCuts } from "../ingest/poll-ssen.js";
import { pollUkpnPowerCuts } from "../ingest/poll-ukpn.js";
import {
  newMetOfficePollState,
  pollMetOfficeWarnings,
} from "../ingest/poll-met-office.js";
import { SOURCE as WEATHER_SOURCE } from "../ingest/met-office-warnings.js";
import { notifyWeather } from "../notify/weather.js";
import { notifyCheckIns } from "../notify/checkin.js";
import { refreshRiverLevels } from "../river-levels.js";
import { checkFeeds, type MaintainerSend } from "../maintainer/feed-alerts.js";
import {
  monthlyEntitlementsReminder,
  monthlyFloodArchiveReminder,
  monthlyRadioCheck,
} from "../maintainer/monthly.js";
import { loadArchive } from "../history/flood-history.js";
import { checkFloodOutlines } from "../maintainer/flood-outlines.js";
import { problemReporter } from "../maintainer/problems.js";
import { monthlyLinkCheck } from "../maintainer/link-check.js";
import { WEATHER_POLL_MS } from "../status.js";
import { notifyAirQuality } from "../notify/air-quality.js";
import { notifyFloods } from "../notify/flood.js";
import { notifyPowerCuts } from "../notify/power.js";

// The test bot: answers people in Telegram, polls EA flood warnings and NGED, UKPN, SSEN and
// Northern Powergrid power cuts every 5 minutes, Met Office warnings every 2 minutes and the
// DEFRA air quality forecast every hour, and sends what is due.
// Only one copy may run per bot token (Telegram allows one receiver).
//   npm run bot

const INTERVAL_MS = 5 * 60 * 1000;
const AIR_INTERVAL_MS = 60 * 60 * 1000;
let lastAirFetch = 0;

const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
const metOfficeKey = process.env.METOFFICE_NSWWS_API_KEY?.trim();
const maintainerChat = process.env.MAINTAINER_TELEGRAM_CHAT_ID?.trim();
const weatherState = newMetOfficePollState();
/** The last Met Office poll, reported in each 5-minute round. */
let weatherReport = metOfficeKey
  ? "not polled yet"
  : "no key (METOFFICE_NSWWS_API_KEY), not polled";
if (!process.env.DATABASE_URL || !token) {
  console.error("DATABASE_URL and TELEGRAM_BOT_TOKEN must be set in .env.");
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
});
{
  const client = await pool.connect();
  await migrate(client);
  await loadNetworkAreas(client);
  client.release();
}

/** Rounds and alert sends run one at a time, so the same message is never sent twice in parallel. */
let queue: Promise<void> = Promise.resolve();
function serially(task: () => Promise<void>): void {
  queue = queue
    .then(task)
    .catch((err: unknown) =>
      report("round", `⚠️ Bot round crashed: ${errorText(err)}`),
    );
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const bot = createTelegramBot({
  token,
  pool,
  // A new postcode may already be under a warning: send it now, not in 5 minutes.
  onSubscriptionsChanged: () => serially(sendDue),
  onError: (err) =>
    void report(
      "update",
      `⚠️ The bot could not answer someone: ${errorText(err)}`,
    ),
});
const channels = { telegram: telegramChannel(bot.api) };

/** Feed failures and maintenance notes go to the maintainer's own chat, or only to the log. */
const toMaintainer: MaintainerSend = async (text) => {
  console.log(`${clock()}  To maintainer: ${text.split("\n")[0]}`);
  if (maintainerChat) await channels.telegram.send(maintainerChat, text);
};
const report = problemReporter(toMaintainer);

process.on("unhandledRejection", (err) => {
  void report("unhandled", `⚠️ Unexpected error in the bot: ${errorText(err)}`);
});

async function sendDue(): Promise<void> {
  const client = await pool.connect();
  try {
    for (const [what, r] of [
      ["Flood messages", await notifyFloods(client, { channels })],
      ["Air quality messages", await notifyAirQuality(client, { channels })],
      ["Power cut messages", await notifyPowerCuts(client, { channels })],
      ["Weather messages", await notifyWeather(client, { channels })],
      ["Monthly check-ins", await notifyCheckIns(client, { channels })],
    ] as const) {
      if (r.sent + r.held + r.failed > 0) {
        console.log(
          `${clock()}  ${what}: ${r.sent} sent, ${r.held} held for quiet hours, ${r.failed} failed`,
        );
      }
      if (r.failed > 0) {
        await report(
          "sends",
          `⚠️ ${what}: ${r.failed} could not be sent; they will be retried. See the bot log.`,
        );
      }
    }
  } finally {
    client.release();
  }
}

async function round(): Promise<void> {
  const client = await pool.connect();
  try {
    const result = await pollEaFloods(client);
    // Reported every round, working or not: silence must never look like health.
    console.log(
      result.ok
        ? `${clock()}  EA floods: OK, ${result.changes.length} warnings tracked`
        : `${clock()}  EA floods: FAILED (${result.error})`,
    );
    const rivers = await refreshRiverLevels(client);
    if (rivers.areas > 0) {
      console.log(
        `${clock()}  EA river levels: ${rivers.levels} of ${rivers.areas} warning areas have a gauge reading${rivers.failed ? `, ${rivers.failed} FAILED` : ""}`,
      );
    }
    for (const [name, poll] of [
      ["NGED", pollNgedPowerCuts],
      ["UKPN", pollUkpnPowerCuts],
      ["SSEN", pollSsenPowerCuts],
      ["Northern Powergrid", pollNpgPowerCuts],
    ] as const) {
      const power = await poll(client);
      console.log(
        power.ok
          ? `${clock()}  ${name} power cuts: OK, ${power.changes.length} cuts tracked`
          : `${clock()}  ${name} power cuts: FAILED (${power.error})`,
      );
    }
    console.log(`${clock()}  Met Office warnings: ${weatherReport}`);
    await checkFeeds(client, toMaintainer);
    await checkFloodOutlines(client, report);
    await monthlyRadioCheck(client, toMaintainer);
    await monthlyEntitlementsReminder(client, toMaintainer);
    await monthlyLinkCheck(client, toMaintainer);
    await monthlyFloodArchiveReminder(
      client,
      toMaintainer,
      loadArchive().coversTo,
    );
    await recheckUnknownFloodStatus(client);
    await fillMissingPlaces(client);
    // The forecast is issued once a day: once an hour is plenty.
    if (Date.now() - lastAirFetch >= AIR_INTERVAL_MS) {
      lastAirFetch = Date.now();
      const air = await pollAirQuality(client);
      console.log(
        air.ok
          ? `${clock()}  DEFRA air quality: OK, ${air.points} forecast points`
          : `${clock()}  DEFRA air quality: FAILED (${air.error})`,
      );
    }
  } finally {
    client.release();
  }
  await sendDue();
}

/** Met Office warnings: polled more often than the rest, to send them within minutes. */
async function weatherRound(): Promise<void> {
  if (!metOfficeKey) return;
  const client = await pool.connect();
  try {
    const result = await pollMetOfficeWarnings(
      client,
      metOfficeKey,
      weatherState,
    );
    if (result.ok) {
      const active = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM events WHERE source = $1 AND status = 'active'",
        [WEATHER_SOURCE],
      );
      weatherReport = `OK, ${active.rows[0]!.n} warnings in force or coming`;
    } else {
      weatherReport = `FAILED (${result.error})`;
      console.log(`${clock()}  Met Office warnings: ${weatherReport}`);
    }
  } finally {
    client.release();
  }
  await sendDue();
}

function clock(): string {
  return new Date().toLocaleTimeString("en-GB", { timeZone: "Europe/London" });
}

const me = await bot.api.getMe();
await setUpProfile(bot);
console.log(`Bot @${me.username} is running. Press Ctrl+C to stop.`);
if (!maintainerChat) {
  console.warn(
    "MAINTAINER_TELEGRAM_CHAT_ID is not set: feed failures will only be logged.",
  );
}

serially(weatherRound);
serially(round);
const timer = setInterval(() => serially(round), INTERVAL_MS);
const weatherTimer = setInterval(() => serially(weatherRound), WEATHER_POLL_MS);

async function stop(): Promise<void> {
  clearInterval(timer);
  clearInterval(weatherTimer);
  await bot.stop();
  await queue;
  await pool.end();
}
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());

// Long polling: asks again at once when updates arrived, waits only when there were none.
await bot.start({ allowed_updates: ["message", "callback_query"] });
