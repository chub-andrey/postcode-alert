// The /status summary for one postcode. All texts here, so they can be translated later.

import type { PostcodeStatus } from "../status.js";
import { floodSeverityName } from "./flood.js";
import { floodHistoryLine } from "./history.js";
import { homeRiskText } from "./bot.js";
import { when } from "./power.js";
import { radioLine } from "./radio.js";
import { WARNINGS_URL } from "./weather.js";

const BAND_NAMES = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  very_high: "Very High",
};

export function statusMessage(s: PostcodeStatus, now: Date): string {
  const f = s.freshness;
  const nged = s.power.dataAsOf
    ? ` (NGED file ${clockOnly(s.power.dataAsOf, now)})`
    : "";
  return [
    `📍 ${s.label} — ${s.postcode}, now`,
    [
      `🌊 Floods: ${floods(s.floods)}`,
      ...(s.floods.history ? [floodHistoryLine(s.floods.history)!] : []),
      ...(s.floods.home ? [homeRiskText(s.floods.home)] : []),
      updated(f.floodsCheckedAt, "", f.nextCheckAt, now),
    ],
    [
      `🌦 Weather: ${weather(s.weather, now)}`,
      `🗺 Met Office warnings map: ${WARNINGS_URL}`,
      ...healthLines(s.health, now),
      updated(f.weatherCheckedAt, "", f.nextWeatherCheckAt, now),
    ],
    !s.power.feed && s.power.cuts.length === 0
      ? [
          "⚡ Power cuts: not covered in your area yet.",
          ...operatorLine(s.power.operator),
          "Power cut? Call 105 (free).",
        ]
      : [
          `⚡ Power: ${power(s.power, now)}`,
          ...operatorLine(s.power.operator),
          updated(f.powerCheckedAt, nged, f.nextCheckAt, now),
        ],
    [
      `💨 Air pollution: ${air(s.air)}`,
      `🕒 Forecast issued ${whenOrNotYet(s.air.issuedAt, now)}` +
        (f.nextForecastAt
          ? ` · next about ${when(f.nextForecastAt, now)}`
          : ""),
    ],
    ...(s.radio ? [radioLine(s.radio)!] : []),
  ]
    .map((section) => (Array.isArray(section) ? section.join("\n") : section))
    .join("\n\n");
}

/** The network operator here and its power cut page, if we know it. */
function operatorLine(o: PostcodeStatus["power"]["operator"]): string[] {
  return o ? [`🗺 Your network operator: ${o.name}, ${o.mapUrl}`] : [];
}

/** "🕒 Updated 13:57 (NGED file 13:31) · next about 14:02" under a section. */
function updated(
  at: Date | null,
  extra: string,
  next: Date | null,
  now: Date,
): string {
  const nextText = next ? ` · next about ${clockOnly(next, now)}` : "";
  return `🕒 Updated ${clockOnly(at, now)}${extra}${nextText}`;
}

function whenOrNotYet(d: Date | null, now: Date): string {
  return d ? when(d, now) : "not yet";
}

const HEALTH_ICONS = { cold: "🥶", heat: "🥵" } as const;
const HEALTH_NAMES = {
  cold: "Cold-health alert",
  heat: "Heat-health alert",
} as const;
const LEVEL_NAMES = {
  yellow: "🟡 Yellow",
  amber: "🟠 Amber",
  red: "🔴 Red",
} as const;

/** UKHSA cold and heat alerts: in their season, or out of it when one is in force. */
function healthLines(h: PostcodeStatus["health"], now: Date): string[] {
  if (!h) return [];
  return (["cold", "heat"] as const).flatMap((kind) => {
    const alerts = h.alerts.filter((a) => a.alert === kind);
    const feed = h[kind];
    if (alerts.length === 0 && !feed.inSeason) return [];
    const head = `${HEALTH_ICONS[kind]} ${HEALTH_NAMES[kind]} (UKHSA): `;
    if (alerts.length === 0)
      return [
        head +
          (feed.feedOk ? "none." : "no data right now (UKHSA not responding)."),
      ];
    const a = alerts[0]!;
    const from =
      a.validFrom.getTime() > now.getTime()
        ? `from ${when(a.validFrom, now)} `
        : "";
    return [
      `${head}${LEVEL_NAMES[a.level]}, ${from}until ${when(a.validTo, now)}.`,
    ];
  });
}

function weather(w: PostcodeStatus["weather"], now: Date): string {
  if (w.warnings.length > 0) {
    return w.warnings
      .map((x) => {
        const from =
          x.validFrom.getTime() > now.getTime()
            ? `from ${when(x.validFrom, now)} `
            : "";
        return `${x.title}, ${from}until ${when(x.validTo, now)}.`;
      })
      .join(" ")
      .concat(w.feedOk ? "" : " Met Office not responding right now.");
  }
  if (!w.feedOk) return "no data right now (Met Office not responding).";
  return "no Met Office warnings.";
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
  if (p.cuts.length === 0) {
    return p.feed?.ok
      ? "no power cuts reported."
      : `no data right now (${p.feed?.name ?? "the network operator"} not responding).`;
  }
  return p.cuts
    .map((c) => {
      const homes = c.homesOff
        ? `, ${c.homesOff} ${c.homesOff === 1 ? "home" : "homes"} off`
        : "";
      if (c.planned) {
        const start =
          c.since && c.since.getTime() > now.getTime()
            ? ` from ${when(c.since, now)}`
            : "";
        const end = c.plannedEnd ? ` until ${when(c.plannedEnd, now)}` : "";
        return `planned power cut${start}${end}${homes}.`;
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

/** Just "15:13" for today, otherwise the full "15:13 yesterday" form. */
function clockOnly(d: Date | null, now: Date): string {
  if (!d) return "not yet";
  const full = when(d, now);
  return full.endsWith(" today") ? full.slice(0, -" today".length) : full;
}

/** The caption of a map sent with /status: what is shaded, and whose pin it is. */
export function statusMapCaption(
  what: string,
  place: { label: string; postcode: string; home: boolean },
): string {
  const pin = place.home
    ? `your home (${place.label})`
    : `${place.label} — ${place.postcode}`;
  return `🗺 ${what} (shaded). 📍 ${pin}.`;
}
