// The monthly "all quiet" check-in: no news is good news, and the bot is still working.

import { b, esc } from "./html.js";

export function checkInMessage(
  postcodes: { label: string; postcode: string }[],
): string {
  const list = postcodes
    .map((p) => `${esc(p.label)} (${esc(p.postcode)})`)
    .join(", ");
  return [
    b("✅ All quiet this month"),
    `No alerts for ${list}.`,
    "I'm still watching for floods, power cuts, severe weather and air pollution.",
    "What's happening now: /status",
  ].join("\n");
}
