// The emergency radio tip. All texts here, so they can be translated later.

import type { RadioTip } from "../radio/radio.js";
import { b, esc } from "./html.js";

/** "📻 No internet or power: <b>BBC Radio Shropshire 96.0 FM</b>", or null. */
export function radioLine(tip: RadioTip | null): string | null {
  return tip
    ? `📻 No internet or power: ${b(`${esc(tip.station)} ${tip.mhz.toFixed(1)} FM`)}`
    : null;
}
