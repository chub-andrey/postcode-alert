// Every user-facing air quality text lives here, so it can be reviewed and translated in one place.
// Facts come from the DEFRA forecast; advice is GOV.UK's, linked rather than rewritten.

import type { DaqiBand } from "../ingest/defra-air-quality.js";
import { AIR_ADVICE } from "./advice.js";
import { b, esc, i as italic } from "./html.js";

export interface AirDay {
  date: string;
  index: number;
  band: DaqiBand;
}

export interface AirRecipient {
  label: string;
  postcode: string;
}

const BAND_NAMES: Record<DaqiBand, string> = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  very_high: "Very High",
};

export type AirChange = "new" | "raised" | "lowered" | "improving";

/** An alert about the days ahead (today and tomorrow) at the postcode's forecast point. */
export function airMessage(
  to: AirRecipient,
  change: AirChange,
  worst: DaqiBand,
  days: AirDay[],
  pointName: string,
  today: string,
): string {
  const label = esc(to.label);
  const source = italic(
    `Defra UK-AIR forecast for ${esc(placeName(pointName))}`,
  );
  const dayText = days
    .map(
      (d) => `${dayName(d.date, today)} ${d.index}/10 (${BAND_NAMES[d.band]})`,
    )
    .join(", ");
  const second = `${esc(to.postcode)} · ${dayText}`;

  if (change === "improving") {
    return [
      b(`✅ Air quality improving: ${label}`),
      second,
      `Air pollution is forecast back to ${BAND_NAMES[worst]}.`,
      "",
      source,
    ].join("\n");
  }
  const heading =
    change === "raised"
      ? `🔺 Air pollution raised to ${BAND_NAMES[worst]}: ${label}`
      : change === "lowered"
        ? `🔻 Air pollution lowered to ${BAND_NAMES[worst]}: ${label}`
        : `💨 ${BAND_NAMES[worst]} air pollution: ${label}`;
  return [
    b(heading),
    second,
    "Try to cut your exposure, especially if you have symptoms.",
    "",
    AIR_ADVICE,
    "",
    source,
  ].join("\n");
}

/** The postcode card's air quality line. */
export function airCardLine(
  point: { name: string; metres: number; today: AirDay | null } | null,
): string {
  if (!point || !point.today) {
    return "💨 Air pollution: no forecast yet. I'll tell you if it's forecast to be High.";
  }
  const km = Math.max(1, Math.round(point.metres / 1000));
  return `💨 Air pollution today: ${BAND_NAMES[point.today.band]} (${point.today.index} out of 10). Forecast for ${esc(placeName(point.name))}, ${km} km away. I'll tell you if it's forecast to be High.`;
}

/** "SHREWSBURY (SHROPSHIRE)" → "Shrewsbury (Shropshire)". */
export function placeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/(^|[\s(\-'])\p{L}/gu, (m) => m.toUpperCase());
}

function dayName(date: string, today: string): string {
  return date === today ? "today" : "tomorrow";
}
