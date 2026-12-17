// Every user-facing bot text lives here, so it can be reviewed and translated in one place.
// Telegram HTML (src/messages/html.ts): anything a person typed goes through esc().

import type { FloodStatus } from "../subscriptions.js";
import type { HomeRisk } from "../home-risk.js";
import type { RiskBand } from "../ingest/ea-home-risk.js";
import { type FloodSeverity, floodSeverityName } from "./flood.js";
import { b, esc, link } from "./html.js";

export const BOT_DESCRIPTION =
  "Emergency alerts for your UK postcodes: floods, power cuts, Met Office weather warnings and air pollution. " +
  "Add up to 5 postcodes (home, family, work). This bot sends you alerts on its own when something affects them. " +
  "Alerts can arrive a few minutes after the official sources publish them. " +
  "Test version.";

export const BOT_ABOUT =
  "Floods, power cuts, weather warnings and air pollution for your UK postcodes. Test version.";

export const BOT_COMMANDS = [
  { command: "status", description: "What's happening at your postcodes now" },
  { command: "support", description: "What help you can get" },
  { command: "list", description: "Your postcodes" },
  { command: "home", description: "Set your home's exact spot" },
  { command: "quiet", description: "Quiet hours at night" },
  { command: "remove", description: "Stop alerts for one postcode" },
  { command: "delete", description: "Delete all your data" },
  { command: "help", description: "How this bot works" },
];

/** A button naming one of the person's postcodes. */
export const postcodeButton = (label: string, postcode: string) =>
  `${label} · ${postcode}`;

/** Under flood alerts for postcodes on the edge of a flood area. */
export const HOME_BUTTON_TEXT = "Is this my house?";

export const text = {
  welcome:
    `👋 ${b("I'll warn you about emergencies at your postcodes")}\n` +
    "Floods, severe weather, power cuts and air pollution, from official sources.\n\n" +
    `${b("Send me a postcode to start")}, e.g. SW1A 1AA.\n\n` +
    "Alerts can come at any hour. Use /quiet to keep the night quiet: urgent ones still come at once.",
  help:
    `${b("Send a postcode")} to add it (up to 5). I'll ask what to call it, e.g. Home or Mum.\n\n` +
    "/status — what's happening now\n/support — help you can get\n/list — your postcodes\n/home — your home's exact spot\n/quiet — quiet hours at night\n/remove — stop one postcode\n/delete — delete all your data\n\n" +
    "I only message you when something affects your postcodes, and once a month if all has been quiet.",
  askLabel: (postcode: string) =>
    `${b(`${esc(postcode)}: found.`)} What should I call it? Send a short name, e.g. Home, Mum or Work.`,
  cancelled: "OK, cancelled.",
  invalidPostcode:
    "That doesn't look like a UK postcode. Try again, e.g. SW1A 1AA.",
  notFound: (postcode: string) =>
    `I can't find ${esc(postcode)}. Please check it and try again.`,
  terminated: (postcode: string) =>
    `${esc(postcode)} is no longer in use. Try the current postcode for that address.`,
  noLocation: (postcode: string) =>
    `${esc(postcode)} exists but has no map location, so I can't check alerts for it.`,
  lookupFailed:
    "I couldn't check that postcode just now. Please try again in a minute.",
  badLabel: "Please send a short name, up to 30 characters, e.g. Home.",
  duplicatePostcode: (postcode: string) =>
    `You already follow ${esc(postcode)}.`,
  duplicateLabel: (label: string) =>
    `You already use the name "${esc(label)}". Send another name.`,
  limitReached:
    "You can follow up to 5 postcodes. Remove one with /remove first.",
  /** `areas`: names of the flood areas that make this postcode relevant, nearest first. */
  added: (
    label: string,
    postcode: string,
    flood: FloodStatus,
    areas: string[] = [],
    now: { severity: FloodSeverity; areaName: string }[] = [],
    metres = 0,
  ) =>
    [
      b(`✅ Added: ${esc(label)} · ${esc(postcode)}`),
      "",
      floodLine(flood, areas, metres),
      ...rightNow(flood, now),
    ].join("\n"),
  noPostcodes:
    "You don't follow any postcodes yet. Send me one, e.g. SW1A 1AA.",
  list: (
    items: {
      label: string;
      postcode: string;
      flood: FloodStatus;
      inside: boolean;
    }[],
  ) =>
    [
      b("Your postcodes"),
      ...items.map(
        (i) =>
          `• ${esc(i.label)} · ${esc(i.postcode)}: ${floodShort(i.flood, i.inside)}`,
      ),
    ].join("\n"),
  removePick: "Which postcode should I stop alerts for?",
  statusPick: "Which postcode?",
  quiet: (from: string | null, to: string | null) =>
    [
      from && to
        ? `${b(`🌙 Quiet hours: ${from}–${to}`)}\nUK time.`
        : `${b("🌙 Quiet hours: off")}\nAlerts come at any hour.`,
      "",
      "In quiet hours, alerts wait until morning. These still come at once, because they can't wait: Severe Flood Warnings, red weather warnings, Emergency Alerts and a new power cut.",
      "",
      b("Pick quiet hours:"),
    ].join("\n"),
  quietSet: (from: string, to: string) =>
    `🌙 Quiet hours set: ${from}–${to}, UK time. Change them any time with /quiet.`,
  quietOff: "🔔 Quiet hours off: alerts come at any hour.",
  quietOffButton: "Off",
  removed: (label: string, postcode: string) =>
    `Removed ${esc(label)} · ${esc(postcode)}. No more alerts for it.`,
  alreadyGone: "That postcode was already removed.",
  deleteConfirm:
    "Delete all your data? This removes all your postcodes and alert history, and I'll stop messaging you. It can't be undone.",
  deleteYes: "Yes, delete everything",
  deleteNo: "Cancel",
  deleted:
    "Done. All your data is deleted. Send /start if you want to use me again.",
  nothingToDelete:
    "There's nothing to delete: I don't hold any data about you.",

  // --- The home's exact spot (only for postcodes on the edge of a flood area) ---
  homeOffer: `📍 ${b("Want flood alerts about your house, not the whole postcode?")} The edge of a flood area runs near this postcode. Send your home's exact spot. Only that one point is kept.`,
  homeSet: "📍 Set my home's spot",
  homeSkip: "Skip",
  homeSkipped:
    "OK, I'll go by the postcode. You can set your home's spot any time with /home.",
  homePick: "Which postcode is your home's spot for?",
  homeAsk: (label: string, postcode: string) =>
    [
      b(`Send the spot of your home for ${esc(label)} · ${esc(postcode)}:`),
      '• At home now? Tap "📍 Send where I am now" below.',
      "• Not at home? Tap 📎, choose Location, move the pin onto your house and send it.",
      "",
      "Only this one point is kept, and it is deleted when you remove the postcode. /cancel to stop.",
    ].join("\n"),
  homeSendNow: "📍 Send where I am now",
  homeWaiting:
    "Send a location (📎, then Location), or /cancel to keep going by the postcode.",
  homeTooFar: (postcode: string, km: string) =>
    `That spot is ${km} km from ${esc(postcode)}. Send the spot of your home at that postcode, or /cancel.`,
  homeSaved: (
    label: string,
    postcode: string,
    flood: FloodStatus,
    risk: HomeRisk | null = null,
    inside = true,
  ) =>
    [
      b(`✅ Saved your home's spot for ${esc(label)} · ${esc(postcode)}.`),
      homeFlood(flood, inside),
      ...(risk ? ["", homeRiskText(risk)] : []),
    ].join("\n"),
  homeNotAsked: "To set your home's exact spot, send /home.",
};

const BANDS: Record<RiskBand, string> = {
  High: "High, more than 3.3% chance of flooding each year",
  Medium: "Medium, 1% to 3.3% chance each year",
  Low: "Low, 0.1% to 1% chance each year",
  "Very low": "Very low, less than 0.1% chance each year",
};

/**
 * What the official maps say about the home's spot: the long-term risk band, and how the
 * ground there compares with the nearest edge of the flood area. A guide, never a promise.
 */
export function homeRiskText(risk: HomeRisk): string {
  const lines = [
    `📊 Long-term flood risk from rivers and the sea at your home: ${BANDS[risk.band]} (Environment Agency).`,
  ];
  if (risk.homeGround !== null && risk.edge && risk.edge.ground !== null) {
    const diff = risk.homeGround - risk.edge.ground;
    const metres = Math.abs(diff).toFixed(1);
    const where = `the edge of the flood area, ${Math.round(risk.edge.metres)} m away`;
    lines.push(
      diff >= 1
        ? `⛰ The ground at your home is about ${metres} m higher than at ${where}.`
        : diff <= -1
          ? `⚠️ The ground at your home is about ${metres} m lower than at ${where}.`
          : `The ground at your home is about level with ${where}.`,
    );
  }
  lines.push(
    "<i>This comes from official maps and is a guide only: water can reach places they miss. If it is rising near you, follow the warnings.</i>",
  );
  return lines.join("\n");
}

/**
 * What the home's own spot means for flood alerts. A hint, never a promise of safety.
 * inside: the spot itself is in the area, not only within a few metres of it.
 */
function homeFlood(flood: FloodStatus, inside: boolean): string {
  switch (flood) {
    case "in_warning_area":
      return inside
        ? "🌊 Your home is in a flood warning area: you'll get flood alerts for it."
        : "🌊 Your home is just outside a flood warning area. You'll still get its flood alerts.";
    case "in_alert_area":
      return inside
        ? "🌊 Your home is in a wide flood alert area: you'll get flood alerts for it."
        : "🌊 Your home is just outside a flood alert area. You'll still get its flood alerts.";
    case "not_in_area":
      return "🌊 Your home's spot is outside the Environment Agency's flood areas, so flood alerts for the postcode won't come here. Water can still reach places outside them: if it is rising near you, follow local advice.";
    case "unavailable":
      return "🌊 Flood alerts are not available here yet (England only for now).";
    case "unknown":
      return "🌊 I couldn't check flood areas just now. I'll try again shortly.";
  }
}

export const PREPARE = `• ${link("Get ready for a flood", "https://www.gov.uk/prepare-for-flooding")}`;

export const LONG_TERM_RISK = `• ${link("Check the long-term flood risk", "https://www.gov.uk/check-long-term-flood-risk")} for your street`;

/** How many area names the card lists before "and N more". */
const AREAS_SHOWN = 3;

/** " for A; B; C and 6 more", nearest first. */
function areaNames(areas: string[]): string {
  if (areas.length === 0) return "";
  const shown = areas.slice(0, AREAS_SHOWN).map(esc).join("; ");
  const more = areas.length - AREAS_SHOWN;
  return ` for ${shown}${more > 0 ? ` and ${more} more ${more === 1 ? "area" : "areas"}` : ""}`;
}

/** "just outside it" or "about 390 m from it", for a point outside the area. */
function howFar(metres: number): string {
  return metres <= 100
    ? "just outside it"
    : `about ${Math.round(metres / 10) * 10} m from it`;
}

/** metres: from the postcode's own point to the nearest area of that kind; 0 inside it. */
function floodLine(
  flood: FloodStatus,
  areas: string[],
  metres: number,
): string {
  const named = areaNames(areas);
  switch (flood) {
    case "in_warning_area":
      return metres === 0
        ? `🌊 ${b("Homes here can flood.")} You'll get flood alerts${named}.`
        : `🌊 ${b("Near a flood warning area.")} Your postcode's spot is ${howFar(metres)}. You'll get flood alerts${named}.`;
    case "in_alert_area":
      return metres === 0
        ? `🌊 ${b("You're in a wide flood alert area.")} Nearby land and roads can flood. You'll get flood alerts${named}.`
        : `🌊 ${b("Near a flood alert area.")} Your postcode's spot is ${howFar(metres)}. You'll get flood alerts${named}, in case water reaches nearby land and roads.`;
    case "not_in_area":
      return "🌊 Floods: no Environment Agency flood areas within 500 m of this postcode.";
    case "unavailable":
      return "🌊 Floods: flood alerts are not available here yet (England only for now).";
    case "unknown":
      return "🌊 Floods: I couldn't check flood risk just now. I'll try again shortly.";
  }
}

function floodShort(flood: FloodStatus, inside: boolean): string {
  switch (flood) {
    case "in_warning_area":
      return inside ? "in a flood warning area" : "near a flood warning area";
    case "in_alert_area":
      return inside ? "in a flood alert area" : "near a flood alert area";
    case "not_in_area":
      return "not in a flood area";
    case "unavailable":
      return "flood alerts not available here yet";
    case "unknown":
      return "flood risk not checked yet";
  }
}

/** Says what is in force now, so a quiet card is not mistaken for a missing alert. */
function rightNow(
  flood: FloodStatus,
  now: { severity: FloodSeverity; areaName: string }[],
): string[] {
  if (flood !== "in_warning_area" && flood !== "in_alert_area") return [];
  if (now.length === 0) return ["Nothing in force now."];
  return [
    ...now.map(
      (f) =>
        `${b(`Right now: ${floodSeverityName(f.severity)} in force`)} for ${esc(f.areaName)}.`,
    ),
    "Details in the next message.",
  ];
}
