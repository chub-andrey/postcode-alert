import { readFileSync } from "node:fs";
import type pg from "pg";
import type { Channel } from "../channels/channel.js";
import {
  checkFloodRelevance,
  FLOOD_POINT,
  FLOOD_RADIUS,
} from "../flood-relevance.js";
import type { PollResult } from "../ingest/poll-ea-flood.js";
import { pollEaFloods } from "../ingest/poll-ea-flood.js";
import type { TileSource } from "../map/render.js";
import type { RoadSource } from "../ingest/osm-roads.js";
import { notifyFloods } from "../notify/flood.js";
import { lookupPostcode } from "../postcodes-io.js";
import { refreshRiverLevels } from "../river-levels.js";
import { addSubscription, findOrCreateUser } from "../subscriptions.js";
import { assertSandbox, resetSandbox } from "./db.js";
import { fakeSource } from "./fake-source.js";
import { silentChannel } from "./test-channel.js";

// Test scenarios for /test. Each one sets up a test place through the real onboarding
// (live postcodes.io and EA flood areas), then plays the source's answers step by step:
// the earlier steps silently, the last one sent to the maintainer.

type Fetch = typeof fetch;

export interface Place {
  userId: string;
  subscriptionId: string;
  postcode: string;
  latitude: number;
  longitude: number;
  /** Nearest EA flood areas of each kind, if any. */
  warningArea: { id: string; label: string } | null;
  alertArea: { id: string; label: string } | null;
}

export interface StepOptions {
  channels: Record<string, Channel>;
  tiles?: TileSource;
  roads?: RoadSource;
  now: Date;
}

/** One poll of a source with its answer replaced, then the real sending. */
export interface Step {
  answers: Record<string, string | (() => Response)>;
  run: (
    db: pg.ClientBase,
    fetchFn: Fetch,
    options: StepOptions,
  ) => Promise<{ sent: number; held: number; failed: number }>;
}

export interface Scenario {
  id: string;
  /** The postcode of the test place. */
  postcode: string;
  /** Quiet hours on for the test person, covering now. */
  quietHours?: boolean;
  steps: (place: Place, now: Date) => Step[];
}

const fixture = (path: string) =>
  readFileSync(new URL(`../../test/fixtures/${path}`, import.meta.url), "utf8");

/** EA times are UK local time with no offset. */
function eaTime(when: Date): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
    .format(when)
    .replace(" ", "T");
}

// Floods: the real EA answer of 2 Oct 2026 (one Flood Alert in Cumbria), moved to the
// test place's flood area, with only the area, level and times changed.

const TEST_MESSAGE =
  "This is a PostcodeAlert test. No flood is expected here. In a real warning, the Environment Agency's own message appears here unchanged.";

const EA_FLOODS = "https://environment.data.gov.uk/flood-monitoring/id/floods";
const EA_LEVELS = {
  severe: [1, "Severe Flood Warning"],
  warning: [2, "Flood Warning"],
  alert: [3, "Flood Alert"],
  ended: [4, "Warning no longer in force"],
} as const;
type EaLevel = keyof typeof EA_LEVELS;

function eaAnswer(
  items: { area: { id: string; label: string }; level: EaLevel }[],
  now: Date,
): string {
  const real = JSON.parse(fixture("ea-flood/floods-active.json")) as {
    items: Record<string, unknown>[];
  };
  const base = real.items[0]!;
  const time = eaTime(now);
  return JSON.stringify({
    ...real,
    items: items.map(({ area, level }) => ({
      ...base,
      "@id": `http://environment.data.gov.uk/flood-monitoring/id/floods/${area.id}`,
      description: area.label,
      floodArea: {
        ...(base.floodArea as Record<string, unknown>),
        "@id": `http://environment.data.gov.uk/flood-monitoring/id/floodAreas/${area.id}`,
        notation: area.id,
        polygon: `http://environment.data.gov.uk/flood-monitoring/id/floodAreas/${area.id}/polygon`,
      },
      floodAreaID: area.id,
      // EA's own words were about Cumbria: a plain test text instead.
      message: TEST_MESSAGE,
      severityLevel: EA_LEVELS[level][0],
      severity: EA_LEVELS[level][1],
      timeRaised: time,
      timeSeverityChanged: time,
      timeMessageChanged: time,
    })),
  });
}

function mustPoll(result: PollResult, what: string): void {
  if (!result.ok) throw new Error(`${what} poll failed: ${result.error}`);
}

/** EA says this, then the river levels and flood messages run as in a bot round. */
function floodStep(
  items: { area: { id: string; label: string }; level: EaLevel }[],
  now: Date,
): Step {
  return {
    answers: { [EA_FLOODS]: eaAnswer(items, now) },
    async run(db, fetchFn, options) {
      mustPoll(await pollEaFloods(db, fetchFn), "EA floods");
      await refreshRiverLevels(db, options.now, fetchFn);
      return notifyFloods(db, { ...options, fetchFn });
    },
  };
}

function needArea(
  area: Place["warningArea"],
  kind: string,
  postcode: string,
): { id: string; label: string } {
  if (!area)
    throw new Error(`${postcode} is not near an EA flood ${kind} area.`);
  return area;
}

const LONDON = "SW1A 1AA";

export const SCENARIOS: Scenario[] = [
  {
    id: "flood_alert",
    postcode: LONDON,
    steps: (p, now) => [
      floodStep(
        [{ area: needArea(p.alertArea, "alert", p.postcode), level: "alert" }],
        now,
      ),
    ],
  },
  {
    id: "flood_warning",
    postcode: LONDON,
    steps: (p, now) => [
      floodStep(
        [
          {
            area: needArea(p.warningArea, "warning", p.postcode),
            level: "warning",
          },
        ],
        now,
      ),
    ],
  },
  {
    id: "flood_raised",
    postcode: LONDON,
    steps: (p, now) => {
      const area = needArea(p.warningArea, "warning", p.postcode);
      return [
        floodStep([{ area, level: "warning" }], now),
        floodStep([{ area, level: "severe" }], now),
      ];
    },
  },
  {
    id: "flood_severe_quiet",
    postcode: LONDON,
    quietHours: true,
    steps: (p, now) => [
      floodStep(
        [
          {
            area: needArea(p.warningArea, "warning", p.postcode),
            level: "severe",
          },
        ],
        now,
      ),
    ],
  },
  {
    id: "flood_quiet_held",
    postcode: LONDON,
    quietHours: true,
    steps: (p, now) => [
      floodStep(
        [
          {
            area: needArea(p.warningArea, "warning", p.postcode),
            level: "warning",
          },
        ],
        now,
      ),
    ],
  },
  {
    id: "flood_lowered",
    postcode: LONDON,
    steps: (p, now) => {
      const area = needArea(p.warningArea, "warning", p.postcode);
      return [
        floodStep([{ area, level: "severe" }], now),
        floodStep([{ area, level: "warning" }], now),
      ];
    },
  },
  {
    id: "flood_removed",
    postcode: LONDON,
    steps: (p, now) => {
      const area = needArea(p.warningArea, "warning", p.postcode);
      return [
        floodStep([{ area, level: "warning" }], now),
        floodStep([{ area, level: "ended" }], now),
      ];
    },
  },
];

export interface RunDeps {
  chat: string;
  channel: Channel;
  tiles?: TileSource;
  roads?: RoadSource;
  now?: Date;
  /** postcodes.io and EA flood areas; the real internet unless a test replaces it. */
  fetchFn?: Fetch;
}

/** Sets up the test place the way a person would: real lookup, real flood check. */
async function setUpPlace(
  db: pg.ClientBase,
  chat: string,
  postcode: string,
  fetchFn: Fetch,
): Promise<Place> {
  const user = await findOrCreateUser(db, "telegram", chat);
  const added = await addSubscription(
    db,
    user.id,
    postcode,
    "Test place",
    (p) => lookupPostcode(p, fetchFn),
  );
  if (added.status !== "added")
    throw new Error(
      `Could not add the test postcode ${postcode}: ${added.status}`,
    );
  const id = added.subscription.id;
  await checkFloodRelevance(db, id, fetchFn);
  const where = await db.query<{ lat: number; lon: number }>(
    "SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lon FROM subscriptions WHERE id = $1",
    [id],
  );
  const nearest = async (kind: "warning" | "alert") => {
    const r = await db.query<{ id: string; label: string }>(
      `SELECT fa.id, fa.label FROM flood_areas fa JOIN subscriptions s ON s.id = $1
       WHERE fa.kind = $2 AND ST_DWithin(fa.geometry, ${FLOOD_POINT}, ${FLOOD_RADIUS})
       ORDER BY ST_Distance(fa.geometry, ${FLOOD_POINT}), fa.id LIMIT 1`,
      [id, kind],
    );
    return r.rows[0] ?? null;
  };
  return {
    userId: user.id,
    subscriptionId: id,
    postcode: added.subscription.postcode,
    latitude: where.rows[0]!.lat,
    longitude: where.rows[0]!.lon,
    warningArea: await nearest("warning"),
    alertArea: await nearest("alert"),
  };
}

/** "HH:MM" in the UK, minutes from now. */
function ukClock(when: Date, minutes: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(when.getTime() + minutes * 60_000));
}

/** Plays one scenario in the sandbox. What the last step sent goes to the maintainer only. */
export async function runScenario(
  db: pg.ClientBase,
  scenario: Scenario,
  deps: RunDeps,
): Promise<{ sent: number; held: number; failed: number }> {
  await assertSandbox(db);
  await resetSandbox(db);
  const now = deps.now ?? new Date();
  const fetchFn = deps.fetchFn ?? fetch;
  const place = await setUpPlace(db, deps.chat, scenario.postcode, fetchFn);
  if (scenario.quietHours)
    await db.query(
      "UPDATE users SET quiet_hours_start = $2, quiet_hours_end = $3 WHERE id = $1",
      [place.userId, ukClock(now, -60), ukClock(now, 60)],
    );
  const steps = scenario.steps(place, now);
  let result = { sent: 0, held: 0, failed: 0 };
  for (const [i, step] of steps.entries()) {
    const last = i === steps.length - 1;
    const source = fakeSource(step.answers, fetchFn);
    result = await step.run(db, source.fetch, {
      channels: { telegram: last ? deps.channel : silentChannel },
      tiles: last ? deps.tiles : undefined,
      roads: last ? deps.roads : undefined,
      now,
    });
    if (source.used.size === 0)
      throw new Error(
        `Step ${i + 1} never asked for its replaced answer: the source's address may have changed.`,
      );
  }
  return result;
}
