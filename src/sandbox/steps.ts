import { readFileSync } from "node:fs";
import type pg from "pg";
import type { Channel } from "../channels/channel.js";
import type { PollResult } from "../ingest/poll-ea-flood.js";
import type { RoadSource } from "../ingest/osm-roads.js";
import type { TileSource } from "../map/render.js";

// What every scenario is made of: a test place, and steps that replace one source's answer.

type Fetch = typeof fetch;

export const LONDON = "SW1A 1AA";

export interface Place {
  userId: string;
  subscriptionId: string;
  postcode: string;
  latitude: number;
  longitude: number;
  /** From postcodes.io, e.g. Westminster. */
  district: string | null;
  /** Nearest EA flood areas of each kind, if any. */
  warningArea: { id: string; label: string } | null;
  alertArea: { id: string; label: string } | null;
}

export interface StepOptions {
  /** The maintainer's chat, and the test place. */
  chat: string;
  place: Place;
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

export const fixture = (path: string) =>
  readFileSync(new URL(`../../test/fixtures/${path}`, import.meta.url), "utf8");

/** EA times are UK local time with no offset. */
export function eaTime(when: Date): string {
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

export function mustPoll(result: PollResult, what: string): void {
  if (!result.ok) throw new Error(`${what} poll failed: ${result.error}`);
}
