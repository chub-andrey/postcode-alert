// Every user-facing UKHSA Cold-Health and Heat-Health Alert text lives here, so it can be
// translated in one place. UKHSA's own text is given in full; advice is from NHS pages.

import {
  type HealthAlertKind,
  type HealthAlertLevel,
  regionPage,
} from "../ingest/ukhsa-health-alerts.js";
import { coldWeatherPayment, WEATHER_ADVICE } from "./advice.js";
import { b, esc, i as italic, link, quote } from "./html.js";
import { when } from "./power.js";

const ICONS: Record<HealthAlertLevel, string> = {
  yellow: "🟡",
  amber: "🟠",
  red: "🔴",
};
const LEVEL_NAMES: Record<HealthAlertLevel, string> = {
  yellow: "Yellow",
  amber: "Amber",
  red: "Red",
};
export const RANK: Record<HealthAlertLevel, number> = {
  yellow: 1,
  amber: 2,
  red: 3,
};
const KIND_NAMES: Record<HealthAlertKind, string> = {
  cold: "Cold-Health Alert",
  heat: "Heat-Health Alert",
};
/** In a headline: "Amber cold-health alert". */
const SHORT_NAMES: Record<HealthAlertKind, string> = {
  cold: "cold-health alert",
  heat: "heat-health alert",
};

/** What each level means, in UKHSA's words from its user guide, made short. */
const LEVEL_LINE: Record<HealthAlertLevel, string> = {
  yellow:
    "🟡 Yellow: most people are unlikely to be affected, but people who are particularly vulnerable may struggle.",
  amber:
    "🟠 Amber: health effects are likely across the whole population, not only for people at higher risk.",
  red: "🔴 Red: a significant risk to life, even for healthy people.",
};

/** "Health effects are likely across the whole population, …" */
function meaning(level: HealthAlertLevel): string {
  const words = LEVEL_LINE[level].replace(/^\S+ \w+: /, "");
  return words[0]!.toUpperCase() + words.slice(1);
}

const COLD_ADVICE = {
  points: [
    "Heat the rooms you use most, like your living room and bedroom, to at least 18°C if you can",
    "Keep your bedroom windows closed at night",
    "Check on older neighbours and relatives, and anyone living alone. Make sure they have food and medicines in",
    "If you're 65 or over or have a long-term condition and feel unwell, get advice early: call 111",
  ],
  url: "https://www.nhs.uk/live-well/seasonal-health/keep-warm-keep-well/",
};

export type HealthAlertItem =
  | {
      kind: "new" | "changed";
      alert: HealthAlertKind;
      level: HealthAlertLevel;
      /** The level last sent to this person, for "raised" or "lowered". */
      previousLevel: HealthAlertLevel | null;
      region: string;
      validFrom: Date;
      validTo: Date;
      /** UKHSA's text, one paragraph per line. */
      text: string;
    }
  | { kind: "ended"; alert: HealthAlertKind; region: string };

export interface HealthAlertRecipient {
  postcodes: { label: string; postcode: string }[];
  /** UK date, YYYY-MM-DD, for the Cold Weather Payment season. */
  today: string;
}

export function healthAlertMessage(
  item: HealthAlertItem,
  to: HealthAlertRecipient,
  now: Date,
): string {
  const name = KIND_NAMES[item.alert];
  const labels = to.postcodes.map((p) => esc(p.label)).join(", ");
  const postcodes = to.postcodes.map((p) => esc(p.postcode)).join(", ");
  const region = esc(item.region);
  const footer = [
    link(`Details on UKHSA`, regionPage(item.alert, item.region)),
    "",
    italic("UK Health Security Agency · Open Government Licence v3.0"),
  ];
  if (item.kind === "ended") {
    return [
      b(`✅ The ${name} has ended: ${labels}`),
      `${region} · ${postcodes}`,
      "",
      ...footer,
    ].join("\n");
  }

  const previous = item.previousLevel;
  const raised = previous !== null && RANK[item.level] > RANK[previous];
  const short = SHORT_NAMES[item.alert];
  const heading =
    previous && previous !== item.level
      ? `${raised ? "🔺" : "🔻"} ${raised ? "Raised" : "Lowered"} from ${LEVEL_NAMES[previous]} to ${LEVEL_NAMES[item.level]}: ${short}, ${labels}`
      : item.kind === "changed"
        ? `${ICONS[item.level]} New dates: ${LEVEL_NAMES[item.level]} ${short}, ${labels}`
        : `${ICONS[item.level]} ${LEVEL_NAMES[item.level]} ${short}: ${labels}`;
  // What to do: on a new alert or a raised level, not on every change.
  const advise = item.kind === "new" || raised;
  const advice: { points: string[]; extra?: string; url: string } =
    item.alert === "cold" ? COLD_ADVICE : WEATHER_ADVICE.heat;
  const extra = advice.extra;
  const payment =
    advise && item.alert === "cold" ? coldWeatherPayment(to.today) : null;
  return [
    b(heading),
    `${region} · ${postcodes} · from ${when(item.validFrom, now)} to ${when(item.validTo, now)}`,
    // What the level means, without the colour already in the headline.
    meaning(item.level),
    "",
    // UKHSA's text in full, in a quote: their words, not ours.
    quote(
      item.text
        .split("\n")
        .filter((l) => l.trim())
        .map(esc),
    ),
    ...(advise
      ? [
          "",
          quote([
            b("What to do"),
            ...advice.points.map((p) => `• ${p}`),
            ...(extra ? [extra] : []),
            link("More on NHS", advice.url),
          ]),
        ]
      : []),
    ...(payment ? ["", payment] : []),
    "",
    ...footer,
  ].join("\n");
}
