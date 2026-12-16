// The emergency radio tip. All texts here, so they can be translated later.

import type { RadioTip } from "../radio/radio.js";

/** "📻 If the internet or power goes down: BBC Radio Shropshire, 96.0 FM", or null. */
export function radioLine(tip: RadioTip | null): string | null {
  return tip
    ? `📻 If the internet or power goes down: ${tip.station}, ${tip.mhz.toFixed(1)} FM`
    : null;
}
