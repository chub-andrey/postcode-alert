// "What to do" texts shown with alerts, and "What help can I get?" texts.
// Every line comes from an official page (GOV.UK, Environment Agency, Met Office, Ofgem,
// NHS, Defra, Flood Re), shortened but not changed in meaning; the link under each text
// says whose advice it is. Reviewed and approved 16 Dec 2026. The pages and key phrases are
// checked monthly (src/maintainer/link-check.ts, ADVICE_SOURCES).
// Our block goes after the official alert text and before the Source line, as a quote:
// shown in full, never folded.

import { ENTITLEMENTS } from "../entitlements.js";
import type { WeatherLevel } from "../ingest/met-office-warnings.js";
import type { FloodSeverity } from "./flood.js";
import { b, link, quote } from "./html.js";

const money = (n: number) => `£${n.toLocaleString("en-GB")}`;

// --- Floods (Environment Agency, England) ---

export const FLOOD_ADVICE: Record<FloodSeverity, string> = {
  flood_alert: quote([
    b("What to do now"),
    "• Be ready to follow your flood plan",
    "• Have insurance documents and any medicines ready",
    "• Avoid walking, cycling or driving through flood water",
    link(
      "More on GOV.UK",
      "https://www.gov.uk/guidance/flood-alerts-and-warnings-what-they-are-and-what-to-do",
    ),
  ]),
  flood_warning: quote([
    b("What to do now"),
    "• Move your family, pets and important items upstairs or to higher ground",
    "• Turn off gas, electricity and water if it's safe. Don't touch an electrical switch if you're standing in water",
    "• Use flood protection (barriers, air brick covers) if you have it",
    "• Don't drive through flood water",
    "• Follow advice from your council and the emergency services: you may be asked to leave",
    link("More on GOV.UK", "https://www.gov.uk/help-during-flood"),
  ]),
  severe_flood_warning: quote([
    b("What to do now"),
    "• Call 999 if you or someone else is in immediate danger",
    "• Leave the area if the emergency services tell you to",
    "• Stay in a safe place and be ready to leave your home",
    "• Don't walk, cycle or drive through flood water",
    "• Don't put yourself at risk to move cars or belongings",
    `${b("Trapped by water?")} Go to the highest floor, not into the loft. Go onto the roof only if you must. Call 999.`,
    link("More on GOV.UK", "https://www.gov.uk/help-during-flood"),
  ]),
};

/** After a Flood Warning or Severe Flood Warning is removed. */
export const AFTER_FLOOD = quote([
  b("Before you go back"),
  "• Check with the emergency services that it's safe to return",
  "• Don't switch water, gas or electricity back on until they've been checked",
  "• Take photos of the damage and the water line before you clear up, and call your insurer",
  "• Throw away fridge food if the power was off over 4 hours, freezer food if over 24 hours",
  link("More and help on GOV.UK", "https://www.gov.uk/after-flood"),
]);

/** On the postcode card, for postcodes in a flood area. */
export const FLOOD_SIGN_UP = `• ${link("Sign up for free official flood warnings", "https://www.gov.uk/sign-up-for-flood-warnings")} by phone, text or email`;

/** On the postcode card, for postcodes in a flood warning area. */
export const FLOOD_RE = `🏠 ${b("Flood insurance hard to get?")} ${link("Flood Re", "https://www.floodre.co.uk/find-an-insurer/")} helps insurers offer lower-cost cover for many homes built before 2009.`;

// --- Met Office weather warnings ---

export const WEATHER_LEVEL_LINE: Record<WeatherLevel, string> = {
  yellow: "🟡 Yellow: Read the warning to check if it could affect you.",
  amber:
    "🟠 Amber: Think about changing your plans and act to protect yourself and your property.",
  red: "🔴 Red: Dangerous weather. Act now to keep yourself and others safe. Avoid travelling where possible and follow the emergency services and your council.",
};

export type WeatherAdviceType =
  "rain" | "wind" | "thunder" | "snow" | "ice" | "fog" | "heat";

/** Met Office weather type codes → advice text (thunderstorms and lightning share one). */
export const WEATHER_ADVICE_TYPE: Record<string, WeatherAdviceType> = {
  RAIN: "rain",
  WIND: "wind",
  THUNDERSTORM: "thunder",
  LIGHTNING: "thunder",
  SNOW: "snow",
  ICE: "ice",
  FOG: "fog",
  EXTREME_HEAT: "heat",
};

const SNOW_AND_ICE_URL =
  "https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/travel/travelling-in-heavy-snow-and-ice";

export const WEATHER_ADVICE: Record<
  WeatherAdviceType,
  { points: string[]; extra?: string; url: string }
> = {
  rain: {
    points: [
      "Never walk, drive or swim through flood water",
      "Charge your phone and park your car away from areas that may flood",
      "It's safer not to drive. If you must: slow down, use main roads and keep a bigger gap",
      "Check on older or vulnerable neighbours",
    ],
    url: "https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/stay-safe-in-heavy-rain",
  },
  wind: {
    points: [
      "Secure or bring in bins, garden furniture and trampolines",
      "Stay indoors as much as you can. Don't walk or shelter close to buildings and trees",
      "If you must drive, slow down and give cyclists, motorbikes, lorries and buses more room",
      "At the coast, keep back from large waves. Emergency: 999, ask for the Coastguard",
    ],
    url: "https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/stay-safe-in-strong-wind",
  },
  thunder: {
    points: [
      "Unplug appliances you don't need: lightning can cause power surges",
      "Keep away from car parks, basements and underpasses that can flood fast",
      "Outside, keep away from water, trees, poles and metal. In a car with a metal roof, stay inside with the windows up",
      "After the storm, keep away from fallen power lines",
    ],
    url: "https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/health-wellbeing/stay-safe-in-thunder-and-lightning",
  },
  snow: {
    points: [
      "Avoid travel if you can",
      "If you must go: take warm clothes, food, water, boots, a torch and a spade, and tell someone your route",
      "If you get stuck, stay with your car",
      "Check on older or vulnerable neighbours",
    ],
    url: SNOW_AND_ICE_URL,
  },
  ice: {
    points: [
      "Watch out for black ice: it's hard to see",
      "Avoid travel if you can. Stopping can take 10 times longer on ice",
      "Put grit or cat litter on paths and driveways",
      "Check on older or vulnerable neighbours",
    ],
    url: SNOW_AND_ICE_URL,
  },
  fog: {
    points: [
      "Avoid travel if you can",
      "If you must drive: very slowly, with dipped headlights. Use fog lights and switch them off when it clears",
      "Freezing fog can quickly leave a layer of ice",
    ],
    url: "https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/travel/advice-for-travelling-in-fog",
  },
  heat: {
    points: [
      "Stay in the shade between 11am and 3pm. Wear sunscreen, a hat and light clothes",
      "Drink plenty. Avoid alcohol, caffeine and hot drinks",
      "Close curtains and windows in the day, open them at night when it's cooler",
      "Check on older people, young children and anyone at higher risk",
      "Never leave children or animals in a parked car",
    ],
    extra:
      "Call 999 for signs of heatstroke: very high temperature, hot skin that's not sweating, fast breathing, confusion, a fit, or still unwell after 30 minutes of cooling down.",
    url: "https://www.nhs.uk/live-well/seasonal-health/heatwave-how-to-cope-in-hot-weather/",
  },
};

/**
 * The level line, then for amber and red the advice for each weather type (one type: all
 * points; several: the first two of each, and every link). Yellow gets the level line only.
 */
export function weatherAdvice(level: WeatherLevel, types: string[]): string {
  const lines = [b("What to do")];
  if (level === "yellow") return "";
  const kinds = [
    ...new Set(
      types
        .map((t) => WEATHER_ADVICE_TYPE[t])
        .filter((k): k is WeatherAdviceType => k !== undefined),
    ),
  ];
  const several = kinds.length > 1;
  for (const kind of kinds) {
    const advice = WEATHER_ADVICE[kind];
    const points = several ? advice.points.slice(0, 2) : advice.points;
    lines.push(...points.map((p) => `• ${p}`));
    if (advice.extra) lines.push(advice.extra);
  }
  const urls = [...new Set(kinds.map((k) => WEATHER_ADVICE[k].url))];
  lines.push(
    ...urls.map((u) =>
      link(
        u.includes("nhs.uk") ? "More on NHS" : "More from the Met Office",
        u,
      ),
    ),
  );
  return lines.length > 1 ? quote(lines) : "";
}

// --- Power cuts ---

export const POWER_CUT_ADVICE = quote([
  b("What to do"),
  "• Check if your neighbours have power. If they do, check your fuse box or trip switch",
  "• Switch off ovens, irons, heaters and fryers in case power comes back while you're out",
  "• Keep the fridge and freezer closed",
  "Smell gas? Call 0800 111 999.",
]);

export const PLANNED_CUT_ADVICE =
  "Charge your phone, have torches and spare batteries, and keep the fridge and freezer closed during the cut.";

export const POWER_COMPENSATION_URL =
  "https://www.ofgem.gov.uk/information-consumers/check-if-you-can-get-payment-power-cut";

export function powerCompensation(): string {
  const p = ENTITLEMENTS.powerCut;
  return [
    `💷 ${b("Off for 12 hours or more?")} Your network operator may owe you ${b(money(p.homeAfter12h))} (homes), plus ${money(p.eachFurther12h)} for each further 12 hours. Different amounts apply in big storms. Payment should come without a claim; if it hasn't come within a few months, contact your network operator. ${link("Details", POWER_COMPENSATION_URL)}`,
  ].join("\n");
}

export const PRIORITY_SERVICES = `🤝 ${b("Priority Services Register")}: over State Pension age, pregnant, have young children, disabled, or rely on medical equipment that needs power? Join it for free with your network operator and your energy supplier. You get priority help in an emergency and, where possible, notice of planned power cuts. ${link("How to join", "https://www.ofgem.gov.uk/your-energy-supply/how-manage-your-energy-supply/join-your-suppliers-priority-services-register")}`;

// --- Air pollution (High and Very High) ---

export const AIR_ADVICE_URL =
  "https://www.gov.uk/government/publications/health-effects-of-air-pollution/health-advice-for-the-daily-air-quality-index-daqi";

export const AIR_ADVICE = quote([
  b("What to do"),
  "• Try to cut your exposure to air pollution, especially if you have symptoms",
  "• Lung or heart condition, or older? Adapt physically demanding activities outdoors and follow your plan, e.g. an asthma action plan",
  "• New or worse symptoms, or not better after a week? Speak to your doctor or nurse",
  link("Defra advice", AIR_ADVICE_URL),
]);

// --- What help can I get? ---

export function floodHelp(): string {
  return quote([
    b("Help after a flood"),
    "• Home too damaged to live in? Your local council can help with emergency accommodation",
    "• Your council may offer financial support after a flood: ask them",
    "• Renting? Your landlord is responsible for repairs",
    `• Call your insurer to start a claim. Ask if they're part of Build Back Better: up to ${money(ENTITLEMENTS.buildBackBetter)} to protect your home from future floods as part of the repairs`,
    "• Advice 24/7: Floodline 0345 988 1188",
    link("More on GOV.UK", "https://www.gov.uk/after-flood"),
  ]);
}

const seasonDay = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** Only during the season (UK date), and not for Scotland, which has its own scheme. */
export function coldWeatherPayment(today: string): string | null {
  const c = ENTITLEMENTS.coldWeatherPayment;
  if (today < c.seasonFrom || today > c.seasonTo) return null;
  const from = seasonDay.format(new Date(`${c.seasonFrom}T12:00:00Z`));
  const to = seasonDay.format(new Date(`${c.seasonTo}T12:00:00Z`));
  return `❄️ ${b("On certain benefits?")} You may get a ${b(money(c.amount))} ${link("Cold Weather Payment", "https://www.gov.uk/cold-weather-payment")} for each 7 days of very cold weather (${from} – ${to}). It's paid automatically. Not in Scotland.`;
}

export interface HelpFor {
  /** Any postcode in England (flood help, GOV.UK pages, are for England). */
  england: boolean;
  /** Any postcode in a flood warning area. */
  floodWarningArea: boolean;
  /** Any postcode outside Scotland (Cold Weather Payment). */
  outsideScotland: boolean;
  /** Any postcode in Great Britain: Ofgem rules and GOV.UK benefits do not cover Northern Ireland. */
  greatBritain: boolean;
  /** Any postcode in Northern Ireland. */
  northernIreland: boolean;
  /** Today, UK date (YYYY-MM-DD). */
  today: string;
}

/** "What help can I get?": what may be owed or offered, by the person's postcodes. */
/** Northern Ireland has its own network operator and rules: point there rather than guess. */
export const NI_POWER_HELP = `In Northern Ireland, NIE Networks looks after power cuts, help for vulnerable customers and payments for long cuts. Call 03457 643 643. ${link("More from NIE Networks", "https://www.nienetworks.co.uk/power-cuts/help")}`;

/** The button under alerts that opens helpMessage. */
export const HELP_BUTTON_TEXT = "What help can I get?";

export function helpMessage(f: HelpFor): string {
  return [
    b(`🤝 ${HELP_BUTTON_TEXT}`),
    b("⚡ Power cuts"),
    ...(f.greatBritain ? [powerCompensation(), PRIORITY_SERVICES] : []),
    ...(f.northernIreland ? [NI_POWER_HELP] : []),
    ...(f.england ? [`${b("🌊 Floods")}\n${floodHelp()}`] : []),
    ...(f.floodWarningArea ? [FLOOD_RE] : []),
    ...(f.greatBritain && f.outsideScotland
      ? [coldWeatherPayment(f.today)]
      : []),
  ]
    .filter((p): p is string => p !== null)
    .join("\n\n");
}
