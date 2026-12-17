// The /status summary for one postcode. All texts here, so they can be translated later.

import type { PostcodeStatus } from "../status.js";
import { floodSeverityName } from "./flood.js";
import { floodHistoryLine } from "./history.js";
import { homeRiskText } from "./bot.js";
import { when } from "./power.js";
import { b, esc, i as italic, link, quote } from "./html.js";
import { radioLine } from "./radio.js";
import { shortTitle, WARNINGS_URL } from "./weather.js";

const BAND_NAMES = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  very_high: "Very High",
};

export function statusMessage(s: PostcodeStatus, now: Date): string {
  const f = s.freshness;
  const checked = f.floodsCheckedAt ?? f.powerCheckedAt ?? f.weatherCheckedAt;
  const nged = s.power.dataAsOf
    ? ` (NGED file ${clockOnly(s.power.dataAsOf, now)})`
    : "";
  const links = [
    ...(s.floods.history ? [floodHistoryLine(s.floods.history)!] : []),
    link("🗺 Met Office warnings map", WARNINGS_URL),
    ...operatorLine(s.power.operator),
    ...(s.radio ? [radioLine(s.radio)!] : []),
  ];
  return [
    `${b(`📍 ${esc(s.label)} · ${esc(s.postcode)}`)}\n${italic(`Checked ${clockOnly(checked, now)}`)}`,
    [
      floods(s.floods),
      ...(s.floods.home ? [homeRiskText(s.floods.home)] : []),
      weather(s.weather, now),
      ...healthLines(s.health, now),
      !s.power.feed && s.power.cuts.length === 0
        ? `⚪ Power cuts: not covered in your area yet. Power cut? Call ${b("105")} (free).`
        : power(s.power, now) + nged,
      air(s.air),
    ].join("\n"),
    quote(links),
  ].join("\n\n");
}

/** The network operator here and its power cut page, if we know it. */
function operatorLine(o: PostcodeStatus["power"]["operator"]): string[] {
  return o ? [`⚡ Network operator: ${link(esc(o.name), o.mapUrl)}`] : [];
}

const HEALTH_NAMES = {
  cold: "Cold-health alert",
  heat: "Heat-health alert",
} as const;
const LEVEL_NAMES = { yellow: "Yellow", amber: "Amber", red: "Red" } as const;
const LEVEL_ICONS = { yellow: "🟡", amber: "🟠", red: "🔴" } as const;

/** UKHSA cold and heat alerts: in their season, or out of it when one is in force. */
function healthLines(h: PostcodeStatus["health"], now: Date): string[] {
  if (!h) return [];
  return (["cold", "heat"] as const).flatMap((kind) => {
    const alerts = h.alerts.filter((a) => a.alert === kind);
    const feed = h[kind];
    if (alerts.length === 0 && !feed.inSeason) return [];
    if (alerts.length === 0)
      return [
        feed.feedOk
          ? `🟢 ${HEALTH_NAMES[kind]}: none`
          : `⚪ ${HEALTH_NAMES[kind]}: no data right now (UKHSA not responding)`,
      ];
    const a = alerts[0]!;
    const from =
      a.validFrom.getTime() > now.getTime()
        ? `from ${when(a.validFrom, now)} `
        : "";
    return [
      `${LEVEL_ICONS[a.level]} ${b(`${HEALTH_NAMES[kind]}: ${LEVEL_NAMES[a.level]}`)}, ${from}until ${when(a.validTo, now)}`,
    ];
  });
}

const WEATHER_ICONS: Record<string, string> = {
  yellow: "🟡",
  amber: "🟠",
  red: "🔴",
};

function weather(w: PostcodeStatus["weather"], now: Date): string {
  if (w.warnings.length > 0) {
    return w.warnings
      .map((x) => {
        const from =
          x.validFrom.getTime() > now.getTime()
            ? `from ${when(x.validFrom, now)} `
            : "";
        const level = x.title.split(" ")[0]!.toLowerCase();
        return `${WEATHER_ICONS[level] ?? "🟡"} ${b(`Weather: ${shortTitle(x.title)}`)}, ${from}until ${when(x.validTo, now)}`;
      })
      .join("\n")
      .concat(w.feedOk ? "" : " (Met Office not responding right now)");
  }
  if (!w.feedOk)
    return "⚪ Weather: no data right now (Met Office not responding)";
  return "🟢 Weather: no Met Office warnings";
}

const FLOOD_ICONS = {
  flood_alert: "⚠️",
  flood_warning: "🚨",
  severe_flood_warning: "🆘",
} as const;

function floods(f: PostcodeStatus["floods"]): string {
  if (f.status === "unavailable")
    return "⚪ Floods: not available here yet (England only for now)";
  if (!f.feedOk)
    return "⚪ Floods: no data right now (Environment Agency not responding)";
  if (f.active.length > 0) {
    return f.active
      .map(
        (a) =>
          `${FLOOD_ICONS[a.severity]} ${b(`Floods: ${floodSeverityName(a.severity)} in force`)}\n${esc(a.areaName)}`,
      )
      .join("\n");
  }
  if (f.status === "unknown")
    return "🟢 Floods: no warnings in force; flood risk here not checked yet";
  return "🟢 Floods: no warnings in force";
}

function power(p: PostcodeStatus["power"], now: Date): string {
  if (p.cuts.length === 0) {
    return p.feed?.ok
      ? "🟢 Power: no cuts reported"
      : `⚪ Power: no data right now (${esc(p.feed?.name ?? "the network operator")} not responding)`;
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
        return `🔧 ${b("Power: planned cut")}${start}${end}${homes}`;
      }
      const since = c.since ? ` since ${when(c.since, now)}` : "";
      const back = c.etr
        ? `${when(c.etr, now)}${c.etr.getTime() < now.getTime() ? " (overdue)" : ""}`
        : "not known yet";
      return `⚡ ${b("Power: power cut")}${since}${homes}. Expected back: ${back}`;
    })
    .join("\n");
}

function air(a: PostcodeStatus["air"]): string {
  if (!a.feedOk) return "⚪ Air: no forecast right now (Defra not responding)";
  if (a.days.length === 0) return "⚪ Air: no forecast yet";
  const high = a.days.some((d) => d.band === "high" || d.band === "very_high");
  const days = a.days
    .map(
      (d, i) =>
        `${BAND_NAMES[d.band]} ${i === 0 ? "today" : "tomorrow"} (${d.index}/10)`,
    )
    .join(", ");
  return high ? `🟠 ${b(`Air: ${days}`)}` : `🟢 Air: ${days}`;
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
    ? `your home (${esc(place.label)})`
    : `${esc(place.label)} · ${esc(place.postcode)}`;
  return `🗺 ${b(esc(what))} (shaded). 📍 ${pin}.`;
}
