// Every user-facing air quality text lives here, so it can be reviewed and translated in one place.
// Facts come from the DEFRA forecast; advice is GOV.UK's, linked rather than rewritten.

import type { DaqiBand } from "../ingest/defra-air-quality.js";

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

const ADVICE_URL =
  "https://www.gov.uk/government/publications/health-effects-of-air-pollution/health-advice-for-the-daily-air-quality-index-daqi";
const WHO =
  "Matters most for people with lung or heart conditions and older people.";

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
  const where = `${to.label} (${to.postcode})`;
  const source = `Source: Defra UK-AIR forecast for ${placeName(pointName)}`;
  const dayLines = days.map(
    (d) =>
      `${dayName(d.date, today)}: ${d.index} out of 10 (${BAND_NAMES[d.band]})`,
  );

  if (change === "improving") {
    return [
      `✅ Air quality improving — ${where}`,
      `Air pollution is forecast back to ${BAND_NAMES[worst]}.`,
      ...dayLines,
      "",
      source,
    ].join("\n");
  }
  const heading =
    change === "raised"
      ? `🔺 Air pollution forecast raised to ${BAND_NAMES[worst]} — ${where}`
      : change === "lowered"
        ? `🔻 Air pollution forecast lowered to ${BAND_NAMES[worst]} — ${where}`
        : `💨 ${BAND_NAMES[worst]} air pollution forecast — ${where}`;
  return [
    heading,
    ...dayLines,
    "",
    WHO,
    `ℹ️ Health advice: ${ADVICE_URL}`,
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
  return `💨 Air pollution today: ${BAND_NAMES[point.today.band]} (${point.today.index} out of 10). Forecast for ${placeName(point.name)}, ${km} km away. I'll tell you if it's forecast to be High.`;
}

/** "SHREWSBURY (SHROPSHIRE)" → "Shrewsbury (Shropshire)". */
export function placeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/(^|[\s(\-'])\p{L}/gu, (m) => m.toUpperCase());
}

const longDate = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

function dayName(date: string, today: string): string {
  const text = longDate.format(new Date(`${date}T12:00:00Z`)).replace(",", "");
  return date === today ? `Today, ${text}` : `Tomorrow, ${text}`;
}
