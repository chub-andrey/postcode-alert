// Every user-facing Emergency Alert text lives here, so it can be translated in one place.
// The government's text is given in full, exactly as sent to phones.

import { b, esc, i as italic, link, quote } from "./html.js";
import { when } from "./power.js";

export interface EmergencyItem {
  /** The alert text as sent to phones. */
  text: string;
  /** The area name that matched this person's postcode, e.g. "Cornwall". */
  place: string;
  /** Their postcodes in that area. */
  postcodes: { label: string; postcode: string }[];
  sentAt: Date;
  url: string;
}

export function emergencyMessage(item: EmergencyItem, now: Date): string {
  const yours = item.postcodes
    .map((p) => `${esc(p.label)} (${esc(p.postcode)})`)
    .join(", ");
  return [
    b(`🚨 EMERGENCY ALERT: ${esc(item.place)}`),
    `For ${yours} · sent ${when(item.sentAt, now)}`,
    "Follow the instructions below now.",
    "",
    // The government's words, exactly as sent to phones.
    quote(item.text.split("\n").map(esc)),
    "",
    `It applies to you even if your phone did not show it. In danger: call ${b("999")}.`,
    link("Official page on GOV.UK", item.url),
    "",
    italic("UK Government Emergency Alerts"),
  ].join("\n");
}
