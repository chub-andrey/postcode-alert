import type { NormalisedEvent } from "../events.js";

// Emergency Alerts: the UK government's alerts to phones in an area, for life-threatening
// emergencies. GOV.UK publishes current and past alerts as an Atom feed (the newest 20).
// An entry names its area in words only (nations, councils, sometimes an EA flood area), so
// alerts are matched to postcodes by those names. Current alerts have no "Stopped sending"
// line. Tests of the service are left out: they ask for no action.
// Fixtures with real responses are in test/fixtures/gov-alerts.

const FEED_URL = "https://www.gov.uk/alerts/feed.atom";
const DEFAULT_TIMEOUT_MS = 30_000;
const USER_AGENT =
  "PostcodeAlert/0.1 (+https://github.com/chub-andrey/postcode-alert)";

export const SOURCE = "gov_alerts";

type Fetch = typeof fetch;

export interface GovAlert {
  /** The alert's page, e.g. https://www.gov.uk/alerts/6-dec-2024 */
  url: string;
  /** The area as GOV.UK writes it, e.g. "Bath and North East Somerset, Bristol, City of". */
  area: string;
  /** The area split into names. */
  names: string[];
  /** The alert text, exactly as sent to phones. */
  text: string;
  sentAt: Date;
  /** Sending has stopped. */
  stopped: boolean;
  /** A test of the service, not an emergency. */
  test: boolean;
}

/** Fetches the feed. Throws on any failure or a body that is not the feed. */
export async function fetchGovAlertsFeed(
  fetchFn: Fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<string> {
  let response: Response;
  try {
    response = await fetchFn(FEED_URL, {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError")
      throw new Error(`Emergency Alerts feed timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    throw err;
  }
  if (!response.ok)
    throw new Error(
      `Emergency Alerts feed failed with HTTP ${response.status}`,
    );
  const body = await response.text();
  if (!body.includes("<feed") || !body.includes("Emergency Alerts"))
    throw new Error("Emergency Alerts feed: not the Atom feed");
  return body;
}

function decode(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function field(entry: string, tag: string): string {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(entry);
  if (!m) throw new Error(`Emergency Alerts feed: entry without <${tag}>`);
  return m[1]!;
}

/**
 * Area names from the title. GOV.UK joins names with ", ", and some names have a comma of
 * their own ("Bristol, City of", "Herefordshire, County of"): those parts are joined back.
 */
export function areaNames(area: string): string[] {
  const names: string[] = [];
  for (const part of area.split(", ").map((p) => p.trim())) {
    if (/^(City|County) of$/.test(part) && names.length > 0)
      names[names.length - 1] += `, ${part}`;
    else if (part) names.push(part);
  }
  return names;
}

/** Reads every entry. Throws if the feed's shape changed. */
export function parseGovAlerts(feed: string): GovAlert[] {
  return feed
    .split("<entry>")
    .slice(1)
    .map((entry) => {
      const link = /<link href="([^"]+)"/.exec(entry)?.[1];
      if (!link) throw new Error("Emergency Alerts feed: entry without link");
      const area = decode(field(entry, "title")).trim();
      const paragraphs = [
        ...field(entry, "content").matchAll(/<p>([\s\S]*?)<\/p>/g),
      ].map((m) => decode(m[1]!.replace(/<[^>]+>/g, "")).trim());
      const stopped = paragraphs.some((p) =>
        p.startsWith("Stopped sending at"),
      );
      const text = paragraphs
        .filter((p) => !p.startsWith("Stopped sending at"))
        .join("\n\n")
        .trim();
      const sentAt = new Date(field(entry, "published").trim());
      if (Number.isNaN(sentAt.getTime()))
        throw new Error(`Emergency Alerts feed: bad time for ${link}`);
      if (!text) throw new Error(`Emergency Alerts feed: no text for ${link}`);
      return {
        url: link,
        area,
        names: areaNames(area),
        text,
        sentAt,
        stopped,
        test: /\bthis is a test\b|\btesting Emergency Alerts\b|\bprawf o wasanaeth\b/i.test(
          text,
        ),
      };
    });
}

/** Real alerts only; a stopped one ends what we hold. */
export function normaliseGovAlerts(alerts: GovAlert[]): NormalisedEvent[] {
  return alerts
    .filter((a) => !a.test)
    .map((a) => ({
      source: SOURCE,
      sourceId: a.url,
      type: "emergency_alert",
      severity: "emergency",
      status: a.stopped ? "ended" : "active",
      title: a.area,
      details: a.text,
      validFrom: a.sentAt,
      raw: { url: a.url, area: a.area, names: a.names, text: a.text },
    }));
}
