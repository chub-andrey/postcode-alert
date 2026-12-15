// Every user-facing flood text lives here, so it can be reviewed and translated in one place.
// Rules (SPEC MVP item 3): facts come only from the EA message, shown in full and never
// reworded; phone numbers and links are our fixed texts; every alert credits the source.
// Our own per-level advice is planned (SPEC, out of MVP), once checked against GOV.UK.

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
}

export interface Recipient {
  label: string;
  postcode: string;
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
  return `${text}\n\n${SOURCE}`;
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
  lines.push(
    `Who to call: ${FLOODLINE}`,
    map,
    `ℹ️ What to do in a flood: ${HELP_URL}`,
  );
  return lines.join("\n");
}
