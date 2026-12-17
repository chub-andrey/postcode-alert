// Every user-facing flood text lives here, so it can be reviewed and translated in one place.
// Rules (SPEC MVP item 3): facts come only from the EA message, shown in full and never
// reworded; phone numbers and links are our fixed texts; every alert credits the source.
// Our own per-level advice is planned (SPEC, out of MVP), once checked against GOV.UK.
import type { RiverLevel } from "../ingest/ea-river-levels.js";
import type { RadioTip } from "../radio/radio.js";
import { AFTER_FLOOD, FLOOD_ADVICE } from "./advice.js";
import { radioLine } from "./radio.js";

export type FloodSeverity =
  "severe_flood_warning" | "flood_warning" | "flood_alert";

const NAMES: Record<FloodSeverity, string> = {
  severe_flood_warning: "Severe Flood Warning",
  flood_warning: "Flood Warning",
  flood_alert: "Flood Alert",
};

const RANK: Record<FloodSeverity, number> = {
  flood_alert: 1,
  flood_warning: 2,
  severe_flood_warning: 3,
};

const ICONS: Record<FloodSeverity, string> = {
  severe_flood_warning: "🆘",
  flood_warning: "🚨",
  flood_alert: "⚠️",
};

const FLOODLINE = "Floodline 0345 988 1188";
const HELP_URL = "https://www.gov.uk/help-during-flood";
const AREA_URL = "https://check-for-flooding.service.gov.uk/target-area/";
const SOURCE = "Source: Environment Agency";

export function floodSeverityName(severity: FloodSeverity): string {
  return NAMES[severity];
}

export function isFloodSeverity(value: string): value is FloodSeverity {
  return value in NAMES;
}

export interface FloodItem {
  areaId: string;
  areaName: string;
  severity: FloodSeverity;
  /** The level last sent to this person for this warning, if any. */
  previousSeverity: FloodSeverity | null;
  ended: boolean;
  /** The EA message exactly as received. */
  eaMessage: string | null;
  /** The nearest EA gauge on the area's river, if there is one with a recent reading. */
  river?: RiverLevel | null;
}

const ukClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "📏 River Severn at Diglis: 3.10 m and rising, above its usual 0.55–2.80 m (reading at 22:51)." */
export function riverLevelLine(level: RiverLevel): string {
  const m = (n: number) => n.toFixed(2);
  const { gauge } = level;
  const range = `${m(gauge.typicalLow)}–${m(gauge.typicalHigh)} m`;
  const usual =
    level.metres > gauge.typicalHigh
      ? `, above its usual ${range}`
      : level.metres < gauge.typicalLow
        ? `, below its usual ${range}`
        : ` (usually ${range})`;
  const trend = level.trend === "steady" ? "steady" : `and ${level.trend}`;
  return `📏 ${gauge.river} at ${gauge.label}: ${m(level.metres)} m ${trend}${usual}, reading at ${ukClock.format(level.at)}.`;
}

export interface Recipient {
  label: string;
  postcode: string;
  radio?: RadioTip | null;
}

/** One message for one postcode, covering every flood change in this round. */
export function floodMessage(to: Recipient, items: FloodItem[]): string {
  const where = `${to.label} (${to.postcode})`;
  const parts = items.map((item) =>
    itemText(item, items.length > 1 ? null : where),
  );
  const text =
    items.length > 1
      ? [`Floods — ${where}`, ...parts].join("\n\n")
      : parts.join("\n\n");
  // A Severe Flood Warning means danger to life: power and the internet may go too.
  const severe = items.some(
    (i) => !i.ended && i.severity === "severe_flood_warning",
  );
  const radio = severe ? radioLine(to.radio ?? null) : null;
  return [text, ...advice(items), ...(radio ? [radio] : []), SOURCE].join(
    "\n\n",
  );
}

/**
 * What to do, once per message, for the most serious item that is new or raised (always for
 * a Severe Flood Warning); "After a flood" when a Flood Warning or Severe Flood Warning is
 * removed. Otherwise, while a warning is in force, the GOV.UK link alone.
 */
/** The most serious item that is new or raised (a severe warning always): it gets the advice and the map. */
export function freshestItem(items: FloodItem[]): FloodItem | undefined {
  return items
    .filter(
      (i) =>
        !i.ended &&
        (i.severity === "severe_flood_warning" ||
          !i.previousSeverity ||
          RANK[i.severity] > RANK[i.previousSeverity]),
    )
    .sort((a, b) => RANK[b.severity] - RANK[a.severity])[0];
}

/** After a new or raised flood alert: roads near the person that run through the area. */
export function floodRoadsMessage(item: FloodItem, roads: string[]): string {
  return [
    `🚗 Roads near you that run through the ${NAMES[item.severity]} area: ${roads.join(", ")}.`,
    "Low parts of them may flood or be closed, and could cut you off: check before you travel, and never drive through flood water.",
    "Roads © OpenStreetMap contributors.",
  ].join("\n");
}

/** The caption of the map sent after a new or raised flood alert. */
export function floodMapCaption(
  item: FloodItem,
  place: { label: string; postcode: string; home: boolean },
): string {
  const pin = place.home
    ? `your home (${place.label})`
    : `${place.label} — ${place.postcode}`;
  return `🗺 ${NAMES[item.severity]} area: ${item.areaName} (shaded). 📍 ${pin}.`;
}

function advice(items: FloodItem[]): string[] {
  const blocks: string[] = [];
  const fresh = freshestItem(items);
  if (fresh) blocks.push(FLOOD_ADVICE[fresh.severity]);
  else if (items.some((i) => !i.ended))
    blocks.push(`ℹ️ What to do in a flood: ${HELP_URL}`);
  const afterWarning = items.some(
    (i) =>
      i.ended &&
      [i.severity, i.previousSeverity].some(
        (s) => s === "flood_warning" || s === "severe_flood_warning",
      ),
  );
  if (afterWarning) blocks.push(AFTER_FLOOD);
  return blocks;
}

function itemText(item: FloodItem, where: string | null): string {
  const name = NAMES[item.severity];
  const suffix = where ? ` — ${where}` : "";
  const map = `🗺 Full warning and map: ${AREA_URL}${item.areaId}`;

  if (item.ended) {
    return [
      `✅ ${name} removed${suffix}`,
      `${item.areaName}: no longer in force.`,
      map,
    ].join("\n");
  }

  const previous = item.previousSeverity;
  const heading =
    previous && previous !== item.severity
      ? RANK[item.severity] > RANK[previous]
        ? `🔺 ${NAMES[previous]} raised to ${name}${suffix}`
        : `🔻 ${NAMES[previous]} lowered to ${name}${suffix}`
      : `${ICONS[item.severity]} ${name}${suffix}`;

  const eaLines = (item.eaMessage ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const lines = [heading, item.areaName, ""];
  if (eaLines.length > 0) {
    // The whole EA message, as received: the channel splits it on whole lines if needed.
    lines.push(...eaLines);
    lines.push("");
  }
  if (item.river) lines.push(riverLevelLine(item.river), "");
  lines.push(`Who to call: ${FLOODLINE}`, map);
  return lines.join("\n");
}
