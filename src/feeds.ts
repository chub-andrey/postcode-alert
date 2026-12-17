import { SOURCE as AQ_SOURCE } from "./ingest/defra-air-quality.js";
import { SOURCE as FLOOD_SOURCE } from "./ingest/ea-flood.js";
import { SOURCE as GOV_ALERTS_SOURCE } from "./ingest/gov-alerts.js";
import { SOURCES as UKHSA_SOURCES } from "./ingest/ukhsa-health-alerts.js";
import { SOURCE as WEATHER_SOURCE } from "./ingest/met-office-warnings.js";
import { POWER_OPERATORS } from "./power-operators.js";
import { SOURCE as POSTCODES_SOURCE } from "./postcodes-io.js";

// Every data source the bot polls, with how long it may go without a successful fetch
// before it counts as down (a few missed polls, so one blip is not an outage).

export interface Feed {
  source: string;
  name: string;
  staleMs: number;
}

export const FEEDS: Feed[] = [
  {
    source: FLOOD_SOURCE,
    name: "Environment Agency flood warnings",
    staleMs: 20 * 60_000,
  },
  {
    source: GOV_ALERTS_SOURCE,
    name: "GOV.UK Emergency Alerts",
    staleMs: 20 * 60_000,
  },
  {
    source: UKHSA_SOURCES.cold,
    name: "UKHSA Cold-Health Alerts",
    staleMs: 60 * 60_000,
  },
  {
    source: UKHSA_SOURCES.heat,
    name: "UKHSA Heat-Health Alerts",
    staleMs: 60 * 60_000,
  },
  ...POWER_OPERATORS.map((o) => ({
    source: o.source,
    name: `${o.name} power cuts`,
    staleMs: 20 * 60_000,
  })),
  {
    source: WEATHER_SOURCE,
    name: "Met Office weather warnings",
    staleMs: 10 * 60_000,
  },
  {
    source: AQ_SOURCE,
    name: "DEFRA air quality forecast",
    staleMs: 3 * 3_600_000,
  },
  // Called only when someone adds a postcode: down after failures, never stale.
  { source: POSTCODES_SOURCE, name: "postcodes.io lookups", staleMs: Infinity },
];

export function staleMs(source: string): number {
  const feed = FEEDS.find((f) => f.source === source);
  if (!feed) throw new Error(`Unknown feed ${source}`);
  return feed.staleMs;
}
