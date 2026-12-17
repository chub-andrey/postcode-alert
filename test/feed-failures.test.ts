import { describe, expect, it } from "vitest";
import { fetchAirQualityForecast } from "../src/ingest/defra-air-quality.js";
import { fetchFloodWarnings } from "../src/ingest/ea-flood.js";
import {
  fetchFloodAreaPolygon,
  fetchFloodAreasNear,
} from "../src/ingest/ea-flood-areas.js";
import { fetchGovAlertsFeed } from "../src/ingest/gov-alerts.js";
import {
  fetchMetOfficeFeed,
  fetchMetOfficeWarnings,
} from "../src/ingest/met-office-warnings.js";
import { fetchNgedPowerCuts } from "../src/ingest/nged-power-cuts.js";
import { fetchNpgPowerCuts } from "../src/ingest/npg-power-cuts.js";
import { fetchSsenPowerCuts } from "../src/ingest/ssen-power-cuts.js";
import { fetchHealthAlerts } from "../src/ingest/ukhsa-health-alerts.js";
import { fetchUkpnPowerCuts } from "../src/ingest/ukpn-power-cuts.js";

// A feed that fails must say so. If a failure came back as an empty list, the poller would
// take it for "nothing happening" and end every live warning and power cut. So every adapter
// must throw on each way a feed can fail, never return quietly.

type Fetch = typeof fetch;

const FEEDS: [string, (f: Fetch) => Promise<unknown>][] = [
  ["EA flood warnings", (f) => fetchFloodWarnings(f)],
  ["EA flood areas near", (f) => fetchFloodAreasNear(51.5, -0.14, 1, f)],
  ["EA flood area outline", (f) => fetchFloodAreaPolygon("063WAT232N", f)],
  ["Met Office feed", (f) => fetchMetOfficeFeed("key", f)],
  [
    "Met Office warnings",
    (f) =>
      fetchMetOfficeWarnings(
        "https://data.hub.api.metoffice.gov.uk/x",
        "key",
        f,
      ),
  ],
  ["NGED power cuts", (f) => fetchNgedPowerCuts(f)],
  ["UKPN power cuts", (f) => fetchUkpnPowerCuts(f)],
  ["SSEN power cuts", (f) => fetchSsenPowerCuts(f)],
  ["Northern Powergrid power cuts", (f) => fetchNpgPowerCuts(f)],
  ["Defra air quality", (f) => fetchAirQualityForecast(f)],
  ["UKHSA cold alerts", (f) => fetchHealthAlerts("cold", f)],
  ["Emergency Alerts", (f) => fetchGovAlertsFeed(f)],
];

const answer = (body: string, status = 200, type = "application/json") =>
  (async () =>
    new Response(body, {
      status,
      headers: { "content-type": type },
    })) as Fetch;

const FAILURES: [string, Fetch][] = [
  ["a server error", answer("Service Unavailable", 503, "text/plain")],
  ["too many requests", answer("Slow down", 429, "text/plain")],
  ["not found", answer("Not Found", 404, "text/plain")],
  [
    "a timeout",
    (async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    }) as Fetch,
  ],
  [
    "no network",
    (async () => {
      throw new TypeError("fetch failed");
    }) as Fetch,
  ],
  [
    "an HTML error page with status 200",
    answer("<html><body>Maintenance</body></html>", 200, "text/html"),
  ],
  ["an empty body", answer("")],
  ["JSON of another shape", answer('{"message":"moved"}')],
  ["JSON null", answer("null")],
];

describe.each(FEEDS)("%s", (_name, call) => {
  it.each(FAILURES)("throws on %s", async (_what, fetchFn) => {
    await expect(call(fetchFn)).rejects.toThrow();
  });
});
