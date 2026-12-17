import type pg from "pg";
import { linkCheckMessage } from "../messages/maintainer.js";
import type { MaintainerSend } from "./feed-alerts.js";

// Official pages change without notice. Once a month, every page our "what to do" and help
// texts link to (src/messages/advice.ts) is fetched, and the key phrases our texts rest on
// are looked for. Anything missing is reported to the maintainer, so the texts are checked
// again before they drift from the official advice.

export interface AdviceSource {
  url: string;
  /** Short phrases from the page, as it read on 16 Dec 2026 (case and spacing ignored). */
  phrases: string[];
}

export const ADVICE_SOURCES: AdviceSource[] = [
  {
    url: "https://www.gov.uk/guidance/flood-alerts-and-warnings-what-they-are-and-what-to-do",
    phrases: [
      "flood plan",
      "insurance documents",
      "cycling or driving through any flood water",
    ],
  },
  {
    url: "https://www.gov.uk/help-during-flood",
    phrases: [
      "higher ground",
      "gas, electricity and water",
      "flood protection",
      "999",
      "emergency accommodation",
    ],
  },
  {
    url: "https://www.gov.uk/after-flood",
    phrases: ["insurer", "landlord", "council"],
  },
  {
    url: "https://www.gov.uk/sign-up-for-flood-warnings",
    phrases: ["phone", "text", "email", "free"],
  },
  {
    url: "https://www.gov.uk/check-long-term-flood-risk",
    phrases: ["long term flood risk", "rivers and sea"],
  },
  {
    url: "https://www.floodre.co.uk/find-an-insurer/",
    phrases: ["insurer", "Flood Re"],
  },
  {
    url: "https://weather.metoffice.gov.uk/warnings-and-advice/uk-warnings",
    phrases: ["warnings"],
  },
  {
    url: "https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/stay-safe-in-heavy-rain",
    phrases: ["flood water", "charge", "vulnerable"],
  },
  {
    url: "https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/stay-safe-in-strong-wind",
    phrases: ["trampolines", "garden furniture", "coastguard"],
  },
  {
    url: "https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/health-wellbeing/stay-safe-in-thunder-and-lightning",
    phrases: ["unplug", "power surges", "power lines"],
  },
  {
    url: "https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/travel/travelling-in-heavy-snow-and-ice",
    phrases: ["black ice", "spade", "10 times"],
  },
  {
    url: "https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/travel/advice-for-travelling-in-fog",
    phrases: ["dipped headlights", "fog lights", "freezing fog"],
  },
  {
    url: "https://www.nhs.uk/live-well/seasonal-health/heatwave-how-to-cope-in-hot-weather/",
    phrases: ["11am and 3pm", "sunscreen", "alcohol"],
  },
  {
    // Cold-Health Alert advice (src/messages/health-alerts.ts).
    url: "https://www.nhs.uk/live-well/seasonal-health/keep-warm-keep-well/",
    phrases: [
      "at least 18°C",
      "bedroom windows closed at night",
      "vulnerable neighbours",
    ],
  },
  {
    url: "https://www.ofgem.gov.uk/information-consumers/check-if-you-can-get-payment-power-cut",
    phrases: ["12 hours", "£100", "network operator"],
  },
  {
    url: "https://www.ofgem.gov.uk/your-energy-supply/how-manage-your-energy-supply/join-your-suppliers-priority-services-register",
    phrases: [
      "Priority Services Register",
      "State Pension age",
      "medical equipment",
    ],
  },
  {
    url: "https://www.gov.uk/government/publications/health-effects-of-air-pollution/health-advice-for-the-daily-air-quality-index-daqi",
    phrases: ["asthma action plan", "physically demanding", "doctor or nurse"],
  },
  {
    url: "https://www.nienetworks.co.uk/power-cuts/help",
    phrases: ["03457 643 643"],
  },
  {
    url: "https://www.gov.uk/cold-weather-payment",
    phrases: ["£25", "7 consecutive days", "paid automatically"],
  },
];

const TIMEOUT_MS = 30_000;

type Fetch = typeof fetch;

/** Page text for matching: tags and escapes removed, one space, lower case, plain quotes. */
export function pageText(html: string): string {
  return html
    .replace(/\\u003c/gi, "<")
    .replace(/\\u003e/gi, ">")
    .replace(/\\u0026/gi, "&")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&pound;|&#163;/g, "£")
    .replace(/&#39;|&#x27;|&rsquo;|[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** One line per problem: an unreachable page, or a phrase no longer on it. */
export async function checkAdviceSources(
  fetchFn: Fetch = fetch,
  sources: AdviceSource[] = ADVICE_SOURCES,
): Promise<string[]> {
  const problems: string[] = [];
  for (const { url, phrases } of sources) {
    let body: string;
    try {
      const response = await fetchFn(url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "user-agent": "PostcodeAlert link check" },
      });
      if (!response.ok) {
        problems.push(`HTTP ${response.status}: ${url}`);
        continue;
      }
      body = pageText(await response.text());
    } catch (err) {
      problems.push(
        `Unreachable (${err instanceof Error ? err.message : String(err)}): ${url}`,
      );
      continue;
    }
    const missing = phrases.filter(
      (p) => !body.includes(p.replace(/\s+/g, " ").toLowerCase()),
    );
    if (missing.length > 0) {
      problems.push(
        `Missing ${missing.map((m) => `"${m}"`).join(", ")}: ${url}`,
      );
    }
  }
  return problems;
}

const MONTH_MS = 30 * 86_400_000;

/** Runs the check once a month and always reports the result, so silence never means "fine". */
export async function monthlyLinkCheck(
  db: pg.ClientBase,
  send: MaintainerSend,
  now: Date = new Date(),
  fetchFn: Fetch = fetch,
): Promise<"ran" | "not_due"> {
  const last = await db.query<{ last_run_at: Date }>(
    "SELECT last_run_at FROM maintenance_runs WHERE name = 'link_check'",
  );
  const lastRun = last.rows[0]?.last_run_at;
  if (lastRun && now.getTime() - lastRun.getTime() < MONTH_MS) return "not_due";
  const problems = await checkAdviceSources(fetchFn);
  let runAt = now;
  try {
    await send(linkCheckMessage(ADVICE_SOURCES.length, problems));
  } catch (err) {
    // Not again every round: as if it ran a month ago less a day, so it comes round tomorrow.
    console.warn("Could not message the maintainer:", err);
    runAt = new Date(now.getTime() - MONTH_MS + 86_400_000);
  }
  await db.query(
    `INSERT INTO maintenance_runs (name, last_run_at) VALUES ('link_check', $1)
     ON CONFLICT (name) DO UPDATE SET last_run_at = $1`,
    [runAt],
  );
  return runAt === now ? "ran" : "not_due";
}
