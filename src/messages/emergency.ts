// Every user-facing Emergency Alert text lives here, so it can be translated in one place.
// The government's text is given in full, exactly as sent to phones.

import { when } from "./power.js";

export interface EmergencyItem {
  /** The alert text as sent to phones. */
  text: string;
  /** The area name that matched this person's postcode, e.g. "Cornwall". */
  place: string;
  /** Their postcodes in that area, e.g. ["Home — TR1 1AA"]. */
  postcodes: string[];
  sentAt: Date;
  url: string;
}

export function emergencyMessage(item: EmergencyItem, now: Date): string {
  return [
    `🚨 Emergency Alert for ${item.place}: ${item.postcodes.join(", ")}`,
    "",
    item.text,
    "",
    `The UK government sent this to phones in ${item.place} at ${when(item.sentAt, now)}. It applies to you even if your phone did not show it.`,
    `Official page: ${item.url}`,
  ].join("\n");
}
