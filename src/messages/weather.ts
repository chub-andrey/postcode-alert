// Every user-facing weather warning text lives here, so it can be translated in one place.
// Licence (Met Office NSWWS): name the source, show © Crown copyright and the issue time,
// link the official warnings page, and give the Met Office text in full, never reworded.

import {
  type WeatherLevel,
  weatherLevelName,
} from "../ingest/met-office-warnings.js";
import { WEATHER_LEVEL_LINE, weatherAdvice } from "./advice.js";
import { b, esc, i as italic, link, quote } from "./html.js";
import { when } from "./power.js";

export const WARNINGS_URL =
  "https://weather.metoffice.gov.uk/warnings-and-advice/uk-warnings";

const ICONS: Record<WeatherLevel, string> = {
  yellow: "🟡",
  amber: "🟠",
  red: "🔴",
};

const RANK: Record<WeatherLevel, number> = { yellow: 1, amber: 2, red: 3 };

export interface WeatherRecipient {
  label: string;
  postcode: string;
}

export type WeatherItem =
  | {
      kind: "new" | "updated";
      level: WeatherLevel;
      /** The level last sent to this person, for "raised" or "lowered". */
      previousLevel: WeatherLevel | null;
      /** e.g. "Amber warning of wind". */
      title: string;
      /** Met Office weather type codes, e.g. ["RAIN", "WIND"]. */
      types?: string[];
      validFrom: Date;
      validTo: Date;
      /** The Met Office text as received, one paragraph per line. */
      text: string;
      /** What the Met Office says changed, on updates. */
      change: string | null;
      issuedAt: Date;
    }
  | { kind: "cancelled"; title: string; issuedAt: Date | null }
  | { kind: "moved_away"; title: string; issuedAt: Date | null };

/** One message for one postcode and one warning. */
export function weatherMessage(
  to: WeatherRecipient,
  item: WeatherItem,
  now: Date,
): string {
  const label = esc(to.label);
  const latest = link("🗺 Latest warnings", WARNINGS_URL);
  if (item.kind === "cancelled") {
    return [
      b(`✅ Cancelled: ${shortTitle(item.title)}, ${label}`),
      esc(to.postcode),
      latest,
      "",
      source(item.issuedAt, now),
    ].join("\n");
  }
  if (item.kind === "moved_away") {
    return [
      b(`✅ No longer covers ${label}: ${shortTitle(item.title)}`),
      esc(to.postcode),
      latest,
      "",
      source(item.issuedAt, now),
    ].join("\n");
  }

  const previous = item.previousLevel;
  const raised = previous !== null && RANK[item.level] > RANK[previous];
  const title = shortTitle(item.title);
  const heading =
    previous && previous !== item.level
      ? `${raised ? "🔺" : "🔻"} ${raised ? "Raised" : "Lowered"} to ${item.level}: ${title.replace(/^\w+ /, "")}, ${label}`
      : item.kind === "updated"
        ? `${ICONS[item.level]} Updated: ${title}, ${label}`
        : `${ICONS[item.level]} ${title}: ${label}`;
  // What to do: on a new warning or a raised level, not on every update.
  const advise = item.kind === "new" || raised;
  const advice = advise ? weatherAdvice(item.level, item.types ?? []) : "";
  const was =
    previous && previous !== item.level
      ? `Was ${weatherLevelName(previous).toLowerCase()}. `
      : "";
  return [
    b(heading),
    `${esc(to.postcode)} · from ${when(item.validFrom, now)} to ${when(item.validTo, now)}`,
    was + WEATHER_LEVEL_LINE[item.level].replace(/^\S+ \w+: /, ""),
    ...(item.change ? ["", `${b("What changed:")} ${esc(item.change)}`] : []),
    "",
    // The Met Office text in full, in a quote: their words, not ours.
    quote([
      b("Met Office:"),
      ...item.text
        .split("\n")
        .filter((l) => l.trim())
        .map(esc),
    ]),
    ...(advice ? ["", advice] : []),
    "",
    link("🗺 Map and details", WARNINGS_URL),
    "",
    source(item.issuedAt, now),
  ].join("\n");
}

/** "Amber warning of wind" → "Amber wind warning": how people say it. */
export function shortTitle(title: string): string {
  const m = /^(\w+) warning of (.+)$/i.exec(title);
  if (!m) return esc(title);
  const types = m[2]!.split(/,? and |, /).map((t) => t.toLowerCase());
  return esc(`${m[1]} ${types.join(" and ")} warning`);
}

function source(issuedAt: Date | null, now: Date): string {
  const year = (issuedAt ?? now).getUTCFullYear();
  const issued = issuedAt ? `, issued ${when(issuedAt, now)}` : "";
  return italic(
    `Met Office Weather Warnings${issued}. © Crown copyright ${year}, Met Office`,
  );
}
