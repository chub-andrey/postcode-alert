// Every user-facing flood text lives here, so it can be reviewed and translated in one place.
// Rules (SPEC MVP item 3): facts come only from the EA message; advice and phone numbers are
// our fixed texts per level; the EA text is never reworded; every alert credits the source.
// The advice below is a draft to be checked against GOV.UK guidance before launch.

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

const ADVICE: Record<FloodSeverity, string[]> = {
  flood_alert: [
    "Avoid walking, cycling or driving through flood water",
    "Be ready to act if this becomes a Flood Warning",
  ],
  flood_warning: [
    "Act now: move people, pets and valuables upstairs",
    "Turn off gas, water and electricity if it is safe to",
    "Never walk, cycle or drive through flood water",
  ],
  severe_flood_warning: [
    "Danger to life: follow advice from the emergency services",
    "Be ready to leave your home; call 999 if you are in danger",
    "Never walk, cycle or drive through flood water",
  ],
};

const FLOODLINE = "Floodline 0345 988 1188";
const HELP_URL = "https://www.gov.uk/help-during-flood";
const AREA_URL = "https://check-for-flooding.service.gov.uk/target-area/";
const SOURCE = "Source: Environment Agency";
/** EA messages can be long; show the opening lines, the rest is on the official page. */
const EA_LINES = 2;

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
    lines.push(...eaLines.slice(0, EA_LINES));
    if (eaLines.length > EA_LINES)
      lines.push("… full message at the link below.");
    lines.push("");
  }
  lines.push("What to do:", ...ADVICE[item.severity].map((a) => `• ${a}`), "");
  lines.push(
    `Who to call: ${FLOODLINE}`,
    map,
    `ℹ️ What to do in a flood: ${HELP_URL}`,
  );
  return lines.join("\n");
}
