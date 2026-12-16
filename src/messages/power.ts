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

const HELP = "Report or get updates: call 105 (free)";
const FAULT_HELP =
  "Report it or get updates: call 105 (free). Don't assume they already know.";
const TWELVE_HOURS = 12 * 3_600_000;

/** One message for one postcode, covering every power cut change in this round. */
export function powerMessage(
  to: PowerRecipient,
  items: PowerItem[],
  now: Date,
  operator: PowerOperator,
): string {
  const map = `🗺 Live map: ${operator.mapUrl}`;
  const source = `Source: ${operator.name}`;
  const where = `${to.label} (${to.postcode})`;
  const parts = items.map((item) => itemText(item, where, now));
  const needsHelp = items.some((i) => i.kind !== "restored");
  const radio = needsHelp ? radioLine(to.radio ?? null) : null;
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
    ...(newPlanned ? [PLANNED_CUT_ADVICE, PRIORITY_SERVICES] : []),
    ...(long ? [powerCompensation()] : []),
    ...(needsHelp ? [`${newFault ? FAULT_HELP : HELP}\n${map}`] : []),
    ...(radio ? [radio] : []),
    source,
  ].join("\n\n");
}

function itemText(item: PowerItem, where: string, now: Date): string {
  switch (item.kind) {
    case "new": {
      const homes =
        item.homesOff !== null ? ` Homes off: ${item.homesOff}.` : "";
      if (item.planned) {
        const window =
          item.since && item.plannedEnd
            ? `Planned work from ${when(item.since, now)} to ${when(item.plannedEnd, now)}.`
            : "Planned work by the network operator.";
        return [`🔧 Planned power cut — ${where}`, `${window}${homes}`].join(
          "\n",
        );
      }
      const since = item.since
        ? `Fault reported ${when(item.since, now)}.`
        : "Fault reported.";
      return [
        `⚡ Power cut — ${where}`,
        `${since}${homes}`,
        `Expected back: ${item.etr ? when(item.etr, now) : "not known yet"}.`,
      ].join("\n");
    }
    case "etr":
      return [
        `🕒 Power cut update — ${where}`,
        `Expected back: ${item.etr ? when(item.etr, now) : "not known yet"}` +
          (item.was ? ` (was ${when(item.was, now)}).` : "."),
      ].join("\n");
    case "restored":
      if (item.notStarted) {
        return [
          `🔧 Planned power cut no longer listed — ${where}`,
          `The planned work${item.since ? ` from ${when(item.since, now)}` : ""} no longer lists your postcode. It may have been cancelled or moved: check with your network operator.`,
        ].join("\n");
      }
      return [
        `✅ Power should be back — ${where}`,
        `${item.planned ? "The planned power cut" : "The power cut"} no longer lists your postcode. If you still have no power, call 105.`,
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
