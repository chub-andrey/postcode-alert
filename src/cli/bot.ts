import pg from "pg";
import {
  createTelegramBot,
  setUpProfile,
  type TelegramBotOptions,
} from "../bot/telegram-bot.js";
import { openSandbox } from "../sandbox/db.js";
import { Tester } from "../sandbox/tester.js";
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
import { notifyEmergencyAlerts } from "../notify/emergency.js";
import { notifyHealthAlerts } from "../notify/health-alerts.js";
import { pollHealthAlerts } from "../ingest/poll-ukhsa.js";
import { pollGovAlerts } from "../ingest/poll-gov-alerts.js";
import { notifyCheckIns } from "../notify/checkin.js";
import { FEEDS } from "../feeds.js";
import { weeklyMetricsReport } from "../maintainer/weekly.js";
import { metricsMessage, newUserMessage } from "../messages/maintainer.js";
import { markMaintainer } from "../activity.js";
import { weekMetrics } from "../metrics.js";
import { osmTiles } from "../map/render.js";
import { osmRoads } from "../ingest/osm-roads.js";
import { recheckHomeRisks } from "../home-risk.js";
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
let lastHealthFetch = 0;
/** UKHSA cold and heat alerts are issued once or twice a day. */
const HEALTH_INTERVAL_MS = 15 * 60 * 1000;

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
  // The round, the background jobs and bot updates each take a connection.
  max: 8,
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

/**
 * Slow jobs (river levels, monthly checks, filling in places) run beside the alert queue,
 * each on its own connection and never twice at once, so alerts never wait for them.
 */
const running = new Map<string, Promise<void>>();
function inBackground(
  name: string,
  task: (client: pg.PoolClient) => Promise<void>,
): Promise<void> {
  const current = running.get(name);
  if (current) return current;
  const job = (async () => {
    const client = await pool.connect();
    try {
      await task(client);
    } finally {
      client.release();
    }
  })()
    .catch((err: unknown) =>
      report(name, `⚠️ Background job "${name}" crashed: ${errorText(err)}`),
    )
    .finally(() => running.delete(name));
  running.set(name, job);
  return job;
}

/** How long a round waits for river levels, so a new flood alert can carry one. */
const RIVER_WAIT_MS = 20_000;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// OSM tiles for maps in alerts and /status, cached in memory for the life of the bot.
const tiles = osmTiles();

const botOptions: TelegramBotOptions = {
  token,
  pool,
  tiles,
  maintainerChat,
  onNewUser: (user) =>
    void toMaintainer(newUserMessage(user)).catch((err: unknown) =>
      console.warn("Could not tell the maintainer about a new user:", err),
    ),
  stats: async () => {
    const client = await pool.connect();
    try {
      return metricsMessage(await weekMetrics(client));
    } finally {
      client.release();
    }
  },
  // A new postcode may already be under a warning: send it now, not in 5 minutes.
  onSubscriptionsChanged: () => serially(sendDue),
  onError: (err) =>
    void report(
      "update",
      `⚠️ The bot could not answer someone: ${errorText(err)}`,
    ),
};
const bot = createTelegramBot(botOptions);
const channels = { telegram: telegramChannel(bot.api) };

// /test: the maintainer's checklist, played in a separate sandbox database.
let sandbox: pg.Pool | null = null;
if (maintainerChat) {
  try {
    sandbox = await openSandbox(process.env.DATABASE_URL);
    botOptions.tester = new Tester(sandbox, {
      chat: maintainerChat,
      channel: channels.telegram,
      tiles,
      roads: osmRoads(),
      post: (reply) =>
        channels.telegram.send(maintainerChat, reply.text, reply.buttons),
    });
  } catch (err) {
    console.warn(
      `/test is off: the sandbox database could not be set up (${errorText(err)}).`,
    );
  }
}

/** Feed failures and maintenance notes go to the maintainer's own chat, or only to the log. */
const toMaintainer: MaintainerSend = async (text) => {
  console.log(`${clock()}  To maintainer: ${text.split("\n")[0]}`);
  if (maintainerChat) await channels.telegram.send(maintainerChat, text);
};
const report = problemReporter(toMaintainer);

process.on("unhandledRejection", (err) => {
  void report("unhandled", `⚠️ Unexpected error in the bot: ${errorText(err)}`);
});

/** Feeds this bot polls: without a key, Met Office warnings are not, and nothing waits on them. */
const notifyOptions = {
  channels,
  tiles,
  roads: osmRoads(),
  feeds: FEEDS.map((f) => f.source).filter(
    (source) => metOfficeKey || source !== "met_office",
  ),
};

async function sendDue(): Promise<void> {
  const client = await pool.connect();
  try {
    for (const [what, notify] of [
      ["Emergency Alerts", notifyEmergencyAlerts],
      ["Flood messages", notifyFloods],
      ["Air quality messages", notifyAirQuality],
      ["Power cut messages", notifyPowerCuts],
      ["Weather messages", notifyWeather],
      ["Cold and heat alerts", notifyHealthAlerts],
      ["Monthly check-ins", notifyCheckIns],
    ] as const) {
      // One kind of alert failing must not stop the others.
      let r: { sent: number; held: number; failed: number };
      try {
        r = await notify(client, notifyOptions);
      } catch (err) {
        await report(
          `notify ${what}`,
          `⚠️ ${what}: sending crashed (${errorText(err)}). Other alerts went on.`,
        );
        continue;
      }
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
    const alerts = await pollGovAlerts(client);
    console.log(
      alerts.ok
        ? `${clock()}  Emergency Alerts: OK, ${alerts.changes.filter((c) => c.kind !== "ended").length} in force`
        : `${clock()}  Emergency Alerts: FAILED (${alerts.error})`,
    );
    await Promise.race([
      inBackground("river levels", async (c) => {
        const rivers = await refreshRiverLevels(c);
        if (rivers.areas > 0) {
          console.log(
            `${clock()}  EA river levels: ${rivers.levels} of ${rivers.areas} warning areas have a gauge reading${rivers.failed ? `, ${rivers.failed} FAILED` : ""}`,
          );
        }
      }),
      new Promise((resolve) => setTimeout(resolve, RIVER_WAIT_MS)),
    ]);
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
    await markMaintainer(client, "telegram", maintainerChat);
    await checkFeeds(client, toMaintainer, new Date(), awakeSince);
    await checkFloodOutlines(client, report);
    void inBackground("maintenance", async (c) => {
      await monthlyRadioCheck(c, toMaintainer);
      await monthlyEntitlementsReminder(c, toMaintainer);
      await monthlyLinkCheck(c, toMaintainer);
      await monthlyFloodArchiveReminder(
        c,
        toMaintainer,
        loadArchive().coversTo,
      );
      await recheckUnknownFloodStatus(c);
      await fillMissingPlaces(c);
      await recheckHomeRisks(c);
      await weeklyMetricsReport(c, toMaintainer);
    });
    if (Date.now() - lastHealthFetch >= HEALTH_INTERVAL_MS) {
      lastHealthFetch = Date.now();
      for (const kind of ["cold", "heat"] as const) {
        const health = await pollHealthAlerts(client, kind);
        console.log(
          health.ok
            ? `${clock()}  UKHSA ${kind} alerts: OK, ${health.changes.filter((c) => c.kind !== "ended").length} in force`
            : `${clock()}  UKHSA ${kind} alerts: FAILED (${health.error})`,
        );
      }
    }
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

/**
 * When the bot started or last woke: a Mac that sleeps stops every timer, and on waking
 * the feeds need a round or two to poll before their silence means anything.
 */
let awakeSince = new Date();
let lastBeat = Date.now();
const heartbeat = setInterval(() => {
  const now = Date.now();
  if (now - lastBeat > 60_000) {
    awakeSince = new Date(now);
    console.log(
      `${clock()}  Woke after ${Math.round((now - lastBeat) / 60_000)} min asleep`,
    );
  }
  lastBeat = now;
}, 15_000);

serially(weatherRound);
serially(round);
const timer = setInterval(() => serially(round), INTERVAL_MS);
const weatherTimer = setInterval(() => serially(weatherRound), WEATHER_POLL_MS);

async function stop(): Promise<void> {
  clearInterval(timer);
  clearInterval(weatherTimer);
  clearInterval(heartbeat);
  await bot.stop();
  await queue;
  await pool.end();
  await sandbox?.end();
}
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());

// Long polling: asks again at once when updates arrived, waits only when there were none.
await bot.start({ allowed_updates: ["message", "callback_query"] });
