// Every user-facing power cut text lives here, so it can be reviewed and translated in one place.
// Facts come from the network operator's feed; we add only the 105 number and the map link.

import type { PowerOperator } from "../power-operators.js";
import type { RadioTip } from "../radio/radio.js";
import {
  PLANNED_CUT_ADVICE,
  POWER_CUT_ADVICE,
  PRIORITY_SERVICES,
  powerCompensation,
} from "./advice.js";
import { b, esc, i as italic, link } from "./html.js";
import { radioLine } from "./radio.js";

export type PowerItem =
  | {
      kind: "new";
      planned: boolean;
      /** Fault reported, or planned work start. */
      since: Date | null;
      plannedEnd: Date | null;
      homesOff: number | null;
      etr: Date | null;
    }
  | {
      kind: "etr";
      etr: Date | null;
      was: Date | null;
      /** When the fault was reported, for compensation after 12 hours. */
      since?: Date | null;
    }
  | {
      kind: "restored";
      planned: boolean;
      since?: Date | null;
      /** Planned work dropped from the list before it was due to begin. */
      notStarted?: boolean;
    };

export interface PowerRecipient {
  label: string;
  postcode: string;
  radio?: RadioTip | null;
}

const HELP = `Updates: call ${b("105")} (free).`;
const TWELVE_HOURS = 12 * 3_600_000;

/** One message for one postcode, covering every power cut change in this round. */
export function powerMessage(
  to: PowerRecipient,
  items: PowerItem[],
  now: Date,
  operator: PowerOperator,
): string {
  const map = link("🗺 Live map", operator.mapUrl);
  const source = italic(`Source: ${esc(operator.name)}`);
  const parts = items.map((item) => itemText(item, to, now));
  const needsHelp = items.some((i) => i.kind !== "restored");
  // The radio tip once, with the first message about a cut, not on every update.
  const radio = items.some((i) => i.kind === "new")
    ? radioLine(to.radio ?? null)
    : null;
  const newFault = items.some((i) => i.kind === "new" && !i.planned);
  const newPlanned = items.some((i) => i.kind === "new" && i.planned);
  // A fault that has lasted 12 hours: compensation, once per message.
  const long = items.some(
    (i) =>
      (i.kind === "etr" || (i.kind === "restored" && !i.planned)) &&
      i.since &&
      now.getTime() - i.since.getTime() >= TWELVE_HOURS,
  );
  return [
    ...parts,
    ...(newFault ? [POWER_CUT_ADVICE] : []),
    ...(newPlanned ? [PRIORITY_SERVICES] : []),
    ...(long ? [powerCompensation()] : []),
    ...(needsHelp ? [newFault ? map : `${HELP} ${map}`] : []),
    ...(radio ? [radio] : []),
    source,
  ].join("\n\n");
}

function itemText(item: PowerItem, to: PowerRecipient, now: Date): string {
  const label = esc(to.label);
  const postcode = esc(to.postcode);
  switch (item.kind) {
    case "new": {
      const homes =
        item.homesOff !== null
          ? ` · ${item.homesOff} ${item.homesOff === 1 ? "home" : "homes"} off`
          : "";
      if (item.planned) {
        const window =
          item.since && item.plannedEnd
            ? ` · ${when(item.since, now)} to ${when(item.plannedEnd, now)}`
            : "";
        return [
          b(`🔧 Planned power cut: ${label}`),
          `${postcode}${window}${homes}`,
          PLANNED_CUT_ADVICE,
        ].join("\n");
      }
      const since = item.since ? ` · reported ${when(item.since, now)}` : "";
      return [
        b(`⚡ Power cut: ${label}`),
        `${postcode}${since}${homes}`,
        `Back: ${b(item.etr ? when(item.etr, now) : "not known yet")}. Report it: call ${b("105")} (free).`,
      ].join("\n");
    }
    case "etr":
      return [
        b(
          item.etr
            ? `🕒 Power back by ${when(item.etr, now)}: ${label}`
            : `🕒 Power cut update: ${label}`,
        ),
        `${postcode} · new estimate` +
          (item.was ? ` (was ${when(item.was, now)})` : ""),
        ...(item.etr ? [] : ["Expected back: not known yet."]),
      ].join("\n");
    case "restored":
      if (item.notStarted) {
        return [
          b(`🔧 Planned power cut no longer listed: ${label}`),
          postcode,
          `The planned work${item.since ? ` from ${when(item.since, now)}` : ""} no longer lists your postcode. It may have been cancelled or moved: check with your network operator.`,
        ].join("\n");
      }
      return [
        b(`✅ Power should be back: ${label}`),
        postcode,
        `${item.planned ? "The planned power cut" : "The power cut"} no longer lists your postcode. If you still have no power, call ${b("105")}.`,
      ].join("\n");
  }
}

const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" });
const longDay = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  weekday: "short",
  day: "numeric",
  month: "short",
});

/** "14:05 today", "09:10 yesterday", "08:00 tomorrow", or "08:00 Fri 18 Dec". */
export function when(time: Date, now: Date): string {
  const days = Math.round(
    (Date.parse(day.format(time)) - Date.parse(day.format(now))) / 86_400_000,
  );
  const date =
    days === 0
      ? "today"
      : days === -1
        ? "yesterday"
        : days === 1
          ? "tomorrow"
          : longDay.format(time).replace(",", "");
  return `${clock.format(time)} ${date}`;
}
