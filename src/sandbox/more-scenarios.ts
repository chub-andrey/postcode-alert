import type pg from "pg";
import { BotLogic } from "../bot/logic.js";
import { SOURCE as FLOOD_SOURCE } from "../ingest/ea-flood.js";
import type { MetOfficeFeature } from "../ingest/met-office-warnings.js";
import { FEED_URL as MET_OFFICE_FEED } from "../ingest/met-office-warnings.js";
import { pollAirQuality } from "../ingest/poll-defra-aq.js";
import { pollEaFloods } from "../ingest/poll-ea-flood.js";
import { pollGovAlerts } from "../ingest/poll-gov-alerts.js";
import {
  newMetOfficePollState,
  pollMetOfficeWarnings,
} from "../ingest/poll-met-office.js";
import { pollHealthAlerts } from "../ingest/poll-ukhsa.js";
import { pollUkpnPowerCuts } from "../ingest/poll-ukpn.js";
import { checkFeeds } from "../maintainer/feed-alerts.js";
import { newUserMessage } from "../messages/maintainer.js";
import { notifyAirQuality } from "../notify/air-quality.js";
import { notifyCheckIns } from "../notify/checkin.js";
import { notifyEmergencyAlerts } from "../notify/emergency.js";
import { notifyHealthAlerts } from "../notify/health-alerts.js";
import { notifyPowerCuts } from "../notify/power.js";
import { notifyWeather } from "../notify/weather.js";
import { lookupPostcode } from "../postcodes-io.js";
import {
  eaTime,
  fixture,
  LONDON,
  mustPoll,
  type Scenario,
  type Step,
} from "./steps.js";

// Scenarios for every source but floods. Each answer is a real saved one with only what
// the scenario needs changed (place, level, times); where a source had nothing in force
// when saved, the change is the whole point and is said so.

const DAY = 86_400_000;
const NONE = { sent: 0, held: 0, failed: 0 };

// Met Office. No warning was in force when the fixtures were saved, so the warning is
// built from the documented fields (as in test/met-office.test.ts), around the test place.

const MET_OFFICE_ISSUED =
  "https://data.hub.api.metoffice.gov.uk/nswws/v1.1/objects/issued/ceaab482-fd2d-431c-91bb-a835044765bc/";

function weatherWarning(
  lat: number,
  lon: number,
  level: "YELLOW" | "AMBER" | "RED",
  now: Date,
  status: "ISSUED" | "CANCELLED" = "ISSUED",
  version = "1.0",
): MetOfficeFeature {
  const d = 0.15;
  return {
    type: "Feature",
    geometry: {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [lon - d, lat - d],
            [lon + d, lat - d],
            [lon + d, lat + d],
            [lon - d, lat + d],
            [lon - d, lat - d],
          ],
        ],
      ],
    } as MetOfficeFeature["geometry"],
    properties: {
      warningId: "7f9b2c1e-0000-4000-8000-00000000test",
      warningVersion: version,
      warningLevel: level,
      warningStatus: status,
      warningImpact: level === "YELLOW" ? 2 : level === "AMBER" ? 3 : 4,
      warningLikelihood: 3,
      weatherType: ["WIND"],
      validFromDate: new Date(now.getTime() + 6 * 3_600_000).toISOString(),
      validToDate: new Date(now.getTime() + 30 * 3_600_000).toISOString(),
      issuedDate: now.toISOString(),
      modifiedDate: now.toISOString(),
      warningHeadline:
        "PostcodeAlert test: strong winds may cause disruption. No such warning is in force.",
      whatToExpect: [
        "Test line: delays to travel are possible.",
        "Test line: some short power cuts may occur.",
      ],
      warningFurtherDetails: "This is a PostcodeAlert test.",
      affectedAreas: [],
    } as MetOfficeFeature["properties"],
  };
}

function weatherSteps(
  shapes: ((lat: number, lon: number, now: Date) => MetOfficeFeature[])[],
): Scenario["steps"] {
  // One poll state for the whole scenario, as in the bot; a new snapshot each step.
  return (place, now) => {
    const state = newMetOfficePollState();
    return shapes.map((shape, i): Step => {
      const issued = MET_OFFICE_ISSUED.replace("ceaab482", `0000000${i}`);
      return {
        answers: {
          [MET_OFFICE_FEED]: fixture(
            "met-office/feed-no-warnings-2026-12-16.xml",
          ).replace(MET_OFFICE_ISSUED, issued),
          [issued.replace(/\/$/, "/")]: JSON.stringify({
            type: "FeatureCollection",
            features: shape(place.latitude, place.longitude, now),
          }),
        },
        async run(db, fetchFn, options) {
          mustPoll(
            await pollMetOfficeWarnings(db, "sandbox", state, fetchFn, () =>
              now.getTime(),
            ),
            "Met Office",
          );
          return notifyWeather(db, options);
        },
      };
    });
  };
}

// UKHSA: the real answers of 17 Dec (all green), with London's status, score and dates
// changed.

const UKHSA = "https://ukhsa-dashboard.data.gov.uk/api/proxy/alerts/v1";

function healthStep(
  kind: "cold" | "heat",
  status: "Green" | "Yellow" | "Amber" | "Red",
  now: Date,
  endDays = 4,
): Step {
  const list = (
    JSON.parse(fixture(`ukhsa-health-alerts/${kind}-list-2026-12-17.json`)) as {
      geography_code: string;
    }[]
  ).map((r) => (r.geography_code === "E12000007" ? { ...r, status } : r));
  const detail = JSON.parse(
    fixture(`ukhsa-health-alerts/${kind}-london-2026-12-17.json`),
  ) as Record<string, unknown>;
  return {
    answers: {
      [`${UKHSA}/${kind}`]: JSON.stringify(list),
      ...(status === "Green"
        ? {}
        : {
            [`${UKHSA}/${kind}/E12000007`]: JSON.stringify({
              ...detail,
              status,
              risk_score: status === "Red" ? 16 : status === "Amber" ? 11 : 6,
              text: "<p>PostcodeAlert test: no such alert is in force.</p><ul><li>Health impacts are possible</li></ul>",
              period_start: new Date(now.getTime() + DAY).toISOString(),
              period_end: new Date(now.getTime() + endDays * DAY).toISOString(),
            }),
          }),
    },
    async run(db, fetchFn, options) {
      mustPoll(await pollHealthAlerts(db, kind, fetchFn, now), "UKHSA");
      return notifyHealthAlerts(db, options);
    },
  };
}

// UKPN: a real unplanned fault from 16 Dec, moved to the test postcode.

const UKPN_URL =
  "https://ukpowernetworks.opendatasoft.com/api/explore/v2.1/catalog/datasets/ukpn-live-faults/exports/json";

function ukpnStep(
  postcode: string,
  stage: "fault" | "etr" | "restored" | "planned",
  now: Date,
): Step {
  const real = JSON.parse(
    fixture("power-cuts/ukpn-live-faults-2026-12-16.json"),
  ) as Record<string, unknown>[];
  const fault = real.find(
    (r) => r.incidentreference === "INCD-654460-Z",
  ) as Record<string, unknown>;
  const local = eaTime; // UKPN times are UK local time, as EA's.
  const tomorrow10 = new Date(now.getTime() + DAY);
  const record = {
    ...fault,
    incidentreference: "INCD-TEST-SANDBOX",
    postcodesaffected: postcode.split(" ")[0],
    fullpostcodedata: postcode.replace(" ", ""),
    nocustomeraffected: 42,
    receiveddate: local(new Date(now.getTime() - 20 * 60_000)),
    ...(stage === "etr" || stage === "restored"
      ? {
          estimatedrestorationdate: local(
            new Date(now.getTime() + 3 * 3_600_000),
          ),
        }
      : {}),
    ...(stage === "restored"
      ? { powercuttype: "Restored", restoreddatetime: local(now), statusid: 5 }
      : {}),
    ...(stage === "planned"
      ? {
          powercuttype: "Planned",
          incidenttypename: "Planned",
          planneddate: local(tomorrow10),
          estimatedrestorationdate: local(
            new Date(tomorrow10.getTime() + 4 * 3_600_000),
          ),
        }
      : {}),
  };
  return {
    answers: { [UKPN_URL]: JSON.stringify([record]) },
    async run(db, fetchFn, options) {
      mustPoll(await pollUkpnPowerCuts(db, fetchFn), "UKPN");
      return notifyPowerCuts(db, options);
    },
  };
}

// DEFRA: the real forecast sample of 16 Dec, every point set to High (8) today and tomorrow.

const DEFRA_URL = "https://uk-air.defra.gov.uk/assets/rss/forecast.xml";

function airStep(now: Date): Step {
  const ukDay = (t: Date) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      weekday: "short",
    }).format(t);
  const days = [0, 1, 2, 3, 4].map((n) =>
    ukDay(new Date(now.getTime() + n * DAY)),
  );
  const issued = new Date(now.getTime() - 60_000)
    .toUTCString()
    .replace("GMT", "+0000");
  const xml = fixture("defra-air-quality/forecast-2026-12-16-sample.xml")
    .replace(
      /Wed: \d+ Thu: \d+ Fri: \d+ Sat: \d+ Sun: \d+/g,
      `${days[0]}: 8 ${days[1]}: 8 ${days[2]}: 3 ${days[3]}: 2 ${days[4]}: 2`,
    )
    .replace(/<pubDate>[^<]+<\/pubDate>/g, `<pubDate>${issued}</pubDate>`);
  return {
    answers: { [DEFRA_URL]: xml },
    async run(db, fetchFn, options) {
      const r = await pollAirQuality(db, fetchFn, 1);
      if (!r.ok) throw new Error(`DEFRA poll failed: ${r.error}`);
      return notifyAirQuality(db, options);
    },
  };
}

// GOV.UK Emergency Alerts: a real past entry (Plymouth, 23 Feb 2024), moved to the test
// place's district, sent now and not stopped, with a test text.

const GOV_ALERTS_URL = "https://www.gov.uk/alerts/feed.atom";

function emergencyStep(district: string, now: Date): Step {
  const feed = fixture("gov-alerts/feed-2026-12-17.atom");
  const head = feed.slice(0, feed.indexOf("<entry>"));
  const plymouth = feed
    .split("<entry>")
    .slice(1)
    .find((e) => e.includes("<title>Plymouth</title>"));
  if (!plymouth) throw new Error("The saved feed has no Plymouth alert.");
  const entry = plymouth
    .replace(/<title>Plymouth<\/title>/, `<title>${district}</title>`)
    .replace(
      /<content type="xhtml">[\s\S]*<\/content>/,
      `<content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><div><p>PostcodeAlert test: this is not a real Emergency Alert. A real one would tell you what to do here.</p></div></div></content>`,
    )
    .replace(
      /https:\/\/www\.gov\.uk\/alerts\/[^"<]+/g,
      "https://www.gov.uk/alerts/postcodealert-sandbox",
    )
    .replace(
      /<published>[^<]+<\/published>/,
      `<published>${now.toISOString()}</published>`,
    );
  return {
    answers: { [GOV_ALERTS_URL]: `${head}<entry>${entry}</feed>` },
    async run(db, fetchFn, options) {
      mustPoll(await pollGovAlerts(db, fetchFn), "Emergency Alerts");
      return notifyEmergencyAlerts(db, options);
    },
  };
}

// EA floods, empty or down: for the check-in and the feed alerts.

const EA_FLOODS = "https://environment.data.gov.uk/flood-monitoring/id/floods";
const eaEmpty = () =>
  JSON.stringify({
    ...(JSON.parse(fixture("ea-flood/floods-active.json")) as object),
    items: [],
  });

export const MORE_SCENARIOS: Scenario[] = [
  // Weather
  ...(["YELLOW", "AMBER", "RED"] as const).map((level): Scenario => ({
    id: `weather_${level.toLowerCase()}`,
    postcode: LONDON,
    steps: weatherSteps([
      (lat, lon, now) => [weatherWarning(lat, lon, level, now)],
    ]),
  })),
  {
    id: "weather_raised",
    postcode: LONDON,
    steps: weatherSteps([
      (lat, lon, now) => [weatherWarning(lat, lon, "YELLOW", now)],
      (lat, lon, now) => [
        weatherWarning(lat, lon, "AMBER", now, "ISSUED", "2.0"),
      ],
    ]),
  },
  {
    id: "weather_cancelled",
    postcode: LONDON,
    steps: weatherSteps([
      (lat, lon, now) => [weatherWarning(lat, lon, "AMBER", now)],
      (lat, lon, now) => [
        weatherWarning(lat, lon, "AMBER", now, "CANCELLED", "2.0"),
      ],
    ]),
  },
  // Cold and heat
  {
    id: "cold_amber",
    postcode: LONDON,
    steps: (_p, now) => [healthStep("cold", "Amber", now)],
  },
  {
    id: "cold_raised",
    postcode: LONDON,
    steps: (_p, now) => [
      healthStep("cold", "Amber", now),
      healthStep("cold", "Red", now),
    ],
  },
  {
    id: "cold_new_dates",
    postcode: LONDON,
    steps: (_p, now) => [
      healthStep("cold", "Amber", now, 4),
      healthStep("cold", "Amber", now, 6),
    ],
  },
  {
    id: "cold_ended",
    postcode: LONDON,
    steps: (_p, now) => [
      healthStep("cold", "Amber", now),
      healthStep("cold", "Green", now),
    ],
  },
  {
    id: "cold_yellow",
    postcode: LONDON,
    steps: (_p, now) => [healthStep("cold", "Yellow", now)],
  },
  {
    id: "heat_amber",
    postcode: LONDON,
    steps: (_p, now) => [healthStep("heat", "Amber", now)],
  },
  // Power
  {
    id: "power_cut",
    postcode: LONDON,
    steps: (p, now) => [ukpnStep(p.postcode, "fault", now)],
  },
  {
    id: "power_etr",
    postcode: LONDON,
    steps: (p, now) => [
      ukpnStep(p.postcode, "fault", now),
      ukpnStep(p.postcode, "etr", now),
    ],
  },
  {
    id: "power_restored",
    postcode: LONDON,
    steps: (p, now) => [
      ukpnStep(p.postcode, "etr", now),
      ukpnStep(p.postcode, "restored", now),
    ],
  },
  {
    id: "power_planned",
    postcode: LONDON,
    steps: (p, now) => [ukpnStep(p.postcode, "planned", now)],
  },
  // Air
  {
    id: "air_high",
    postcode: LONDON,
    steps: (_p, now) => [airStep(now)],
  },
  // Emergency Alerts
  {
    id: "emergency",
    postcode: LONDON,
    steps: (p, now) => {
      if (!p.district)
        throw new Error("The test place has no district from postcodes.io.");
      return [emergencyStep(p.district, now)];
    },
  },
  // For you
  {
    id: "checkin",
    postcode: LONDON,
    steps: (p, now) => [
      {
        answers: { [EA_FLOODS]: eaEmpty() },
        async run(db, fetchFn, options) {
          // A person with us for 40 days who has heard nothing: due a check-in.
          await db.query(
            "UPDATE users SET created_at = $2, last_pushed_at = NULL WHERE id = $1",
            [p.userId, new Date(now.getTime() - 40 * DAY)],
          );
          mustPoll(await pollEaFloods(db, fetchFn), "EA floods");
          return notifyCheckIns(db, { ...options, feeds: [FLOOD_SOURCE] });
        },
      },
    ],
  },
  {
    id: "feed_down",
    postcode: LONDON,
    steps: () => [
      ...[1, 2, 3].map((): Step => ({
        answers: {
          [EA_FLOODS]: () =>
            new Response("Service Unavailable", { status: 503 }),
        },
        async run(db, fetchFn, options) {
          await pollEaFloods(db, fetchFn);
          return feedAlerts(db, options);
        },
      })),
    ],
  },
  {
    id: "feed_back",
    postcode: LONDON,
    steps: () => [
      ...[1, 2, 3].map((): Step => ({
        answers: {
          [EA_FLOODS]: () =>
            new Response("Service Unavailable", { status: 503 }),
        },
        async run(db, fetchFn, options) {
          await pollEaFloods(db, fetchFn);
          return feedAlerts(db, options);
        },
      })),
      {
        answers: { [EA_FLOODS]: eaEmpty() },
        async run(db, fetchFn, options) {
          mustPoll(await pollEaFloods(db, fetchFn), "EA floods");
          return feedAlerts(db, options);
        },
      },
    ],
  },
  {
    id: "new_user",
    postcode: LONDON,
    steps: () => [
      {
        answers: {},
        async run(db, fetchFn, options) {
          // A person's second postcode would not count: start from someone with none.
          await db.query("DELETE FROM subscriptions WHERE user_id = $1", [
            options.place.userId,
          ]);
          const logic = new BotLogic(db, {
            lookup: (p) => lookupPostcode(p, fetchFn),
            fetchFn,
          });
          await logic.text(options.chat, options.place.postcode);
          const added = await logic.text(options.chat, "Home");
          if (!added.newUser)
            throw new Error(
              "Adding the first postcode did not count as a new user.",
            );
          await options.channels.telegram!.send(
            options.chat,
            newUserMessage(added.newUser),
          );
          return { ...NONE, sent: 1 };
        },
      },
    ],
  },
];

/** The maintainer's feed alerts, sent through the test channel. */
async function feedAlerts(
  db: pg.ClientBase,
  options: Parameters<Step["run"]>[2],
) {
  const r = await checkFeeds(
    db,
    (text) => options.channels.telegram!.send(options.chat, text),
    options.now,
  );
  return { ...NONE, sent: r.down.length + r.recovered.length };
}
