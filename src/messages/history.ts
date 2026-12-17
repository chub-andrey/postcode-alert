import type { FloodHistory, LevelHistory } from "../history/flood-history.js";
import { i } from "./html.js";

// "Has it really flooded here?": past warnings for the postcode's flood area.

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function month(date: string): string {
  const [year, m] = date.split("-");
  return `${MONTHS[Number(m) - 1]} ${year}`;
}

/** "6 Flood Warnings for this area since 2006, the last in March 2024" */
function issued(name: string, where: string, h: LevelHistory): string {
  if (h.count === 0 || !h.last) return `no ${name}s ${where}since 2006`;
  return h.count === 1
    ? `1 ${name} ${where}since 2006, in ${month(h.last)}`
    : `${h.count} ${name}s ${where}since 2006, the last in ${month(h.last)}`;
}

/** null when the postcode is in no flood area: nothing to look back on. */
export function floodHistoryLine(history: FloodHistory | null): string | null {
  if (!history) return null;
  const main =
    history.kind === "warning"
      ? issued("Flood Warning", "for this area ", history.main)
      : issued("Flood Alert", "for this wider area ", history.main);
  const severe =
    history.severe.count > 0
      ? ` Also ${issued("Severe Flood Warning", "", history.severe)}.`
      : "";
  return `🕘 Past floods: ${main}.${severe} ${i("(Environment Agency records)")}`;
}
