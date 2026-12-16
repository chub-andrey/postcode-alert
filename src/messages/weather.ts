// Every user-facing weather warning text lives here, so it can be translated in one place.
// Licence (Met Office NSWWS): name the source, show © Crown copyright and the issue time,
// link the official warnings page, and give the Met Office text in full, never reworded.

import {
  type WeatherLevel,
  weatherLevelName,
} from "../ingest/met-office-warnings.js";
import { weatherAdvice } from "./advice.js";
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
  const where = `${to.label} (${to.postcode})`;
  if (item.kind === "cancelled") {
    return [
      `✅ Cancelled: ${item.title} — ${where}`,
      `🗺 Latest warnings: ${WARNINGS_URL}`,
      "",
      source(item.issuedAt, now),
    ].join("\n");
  }
  if (item.kind === "moved_away") {
    return [
      `✅ The ${item.title} no longer covers ${where}.`,
      `🗺 Latest warnings: ${WARNINGS_URL}`,
      "",
      source(item.issuedAt, now),
    ].join("\n");
  }

  const previous = item.previousLevel;
  const raised = previous !== null && RANK[item.level] > RANK[previous];
  const heading =
    previous && previous !== item.level
      ? `${raised ? "🔺" : "🔻"} ${weatherLevelName(previous)} warning ${raised ? "raised" : "lowered"} to ${item.title}`
      : item.kind === "updated"
        ? `${ICONS[item.level]} Updated: ${item.title}`
        : `${ICONS[item.level]} ${item.title}`;
  return [
    `${heading} — ${where}`,
    `From ${when(item.validFrom, now)} until ${when(item.validTo, now)}`,
    ...(item.change ? ["", `What changed: ${item.change}`] : []),
    "",
    ...item.text.split("\n"),
    "",
    // What to do: on a new warning or a raised level, not on every update.
    ...(item.kind === "new" || raised
      ? [weatherAdvice(item.level, item.types ?? []), ""]
      : []),
    `🗺 Map and details: ${WARNINGS_URL}`,
    "",
    source(item.issuedAt, now),
  ].join("\n");
}

function source(issuedAt: Date | null, now: Date): string {
  const year = (issuedAt ?? now).getUTCFullYear();
  const issued = issuedAt ? `, issued ${when(issuedAt, now)}` : "";
  return `Source: Met Office Weather Warnings${issued}. © Crown copyright ${year}, Met Office`;
}
