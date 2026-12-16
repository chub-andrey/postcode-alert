// The /status summary for one postcode. All texts here, so they can be translated later.

import type { PostcodeStatus } from "../status.js";
import { floodSeverityName } from "./flood.js";
import { when } from "./power.js";

const BAND_NAMES = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  very_high: "Very High",
};

export function statusMessage(s: PostcodeStatus, now: Date): string {
  return [
    `📍 ${s.label} — ${s.postcode}, now`,
    `🌊 Floods: ${floods(s.floods)}`,
    `⚡ Power: ${power(s.power, now)}`,
    `💨 Air pollution: ${air(s.air)}`,
    "",
    ...freshness(s, now),
  ].join("\n");
}

function floods(f: PostcodeStatus["floods"]): string {
  if (f.status === "unavailable")
    return "not available here yet (England only for now).";
  if (!f.feedOk)
    return "no data right now (Environment Agency not responding).";
  if (f.active.length > 0) {
    return f.active
      .map((a) => `${floodSeverityName(a.severity)} in force — ${a.areaName}.`)
      .join(" ");
  }
  if (f.status === "unknown")
    return "no warnings in force; flood risk here not checked yet.";
  return "no warnings in force.";
}

function power(p: PostcodeStatus["power"], now: Date): string {
  return powerText(p, now);
}

function powerText(p: PostcodeStatus["power"], now: Date): string {
  if (!p.feedOk)
    return "no data right now (National Grid Electricity Distribution not responding).";
  if (p.cuts.length === 0) {
    return "no power cuts reported. (Covers National Grid areas: Midlands, South West, South Wales.)";
  }
  return p.cuts
    .map((c) => {
      const homes = c.homesOff
        ? `, ${c.homesOff} ${c.homesOff === 1 ? "home" : "homes"} off`
        : "";
      if (c.planned) {
        const end = c.plannedEnd ? ` until ${when(c.plannedEnd, now)}` : "";
        return `planned power cut${end}${homes}.`;
      }
      const since = c.since ? ` since ${when(c.since, now)}` : "";
      const back = c.etr
        ? `${when(c.etr, now)}${c.etr.getTime() < now.getTime() ? " (overdue)" : ""}`
        : "not known yet";
      return `power cut${since}${homes}. Expected back: ${back}.`;
    })
    .join(" ");
}

function air(a: PostcodeStatus["air"]): string {
  if (!a.feedOk) return "no forecast right now (Defra not responding).";
  return a.days
    .map(
      (d, i) =>
        `${BAND_NAMES[d.band]} ${i === 0 ? "today" : "tomorrow"} (${d.index} out of 10)`,
    )
    .join(", ")
    .concat(".");
}

/** When each source was last updated and when it should be next, so people can judge it. */
function freshness(s: PostcodeStatus, now: Date): string[] {
  const t = (d: Date | null) => (d ? when(d, now) : "not yet");
  const nged = s.power.dataAsOf
    ? ` (NGED file ${clockOnly(s.power.dataAsOf, now)})`
    : "";
  const updated = [
    `floods ${clockOnly(s.freshness.floodsCheckedAt, now)}`,
    `power ${clockOnly(s.freshness.powerCheckedAt, now)}${nged}`,
    `air pollution forecast ${t(s.air.issuedAt)}`,
  ];
  const next = [
    s.freshness.nextCheckAt
      ? `floods and power about ${clockOnly(s.freshness.nextCheckAt, now)}`
      : null,
    s.freshness.nextForecastAt
      ? `air pollution forecast about ${t(s.freshness.nextForecastAt)}`
      : null,
  ].filter((x): x is string => x !== null);
  return [
    `🕒 Updated: ${updated.join(", ")}.`,
    ...(next.length > 0 ? [`Next update: ${next.join(", ")}.`] : []),
  ];
}

/** Just "15:13" for today, otherwise the full "15:13 yesterday" form. */
function clockOnly(d: Date | null, now: Date): string {
  if (!d) return "not yet";
  const full = when(d, now);
  return full.endsWith(" today") ? full.slice(0, -" today".length) : full;
}
