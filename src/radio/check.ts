import { OFCOM_FM_URL, parseOfcomFm, type Transmitter } from "./ofcom.js";
import { STATIONS } from "./stations.js";

// Compares the BBC FM transmitters we ship with Ofcom's current list.

type Fetch = typeof fetch;

export async function fetchOfcomFm(
  fetchFn: Fetch = fetch,
  timeoutMs = 60_000,
): Promise<Transmitter[]> {
  const response = await fetchFn(OFCOM_FM_URL, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Ofcom FM list failed with HTTP ${response.status}`);
  }
  return parseOfcomFm(await response.text());
}

/** One line per change: "+" new, "~" new frequency, "-" gone, "!" a station with none left. */
export function radioChanges(
  current: Transmitter[],
  latest: Transmitter[],
): string[] {
  const key = (t: Transmitter) => `${t.station} @ ${t.site}`;
  const before = new Map(current.map((t) => [key(t), t]));
  const after = new Map(latest.map((t) => [key(t), t]));
  const changes: string[] = [];
  for (const [k, t] of after) {
    const old = before.get(k);
    if (!old) changes.push(`+ ${k}: ${t.mhz} MHz`);
    else if (old.mhz !== t.mhz)
      changes.push(`~ ${k}: ${old.mhz} → ${t.mhz} MHz`);
  }
  for (const k of before.keys()) if (!after.has(k)) changes.push(`- ${k}`);
  // A station we name with no transmitter left would silently lose its radio tip.
  const known = new Set(latest.map((t) => t.station));
  for (const s of Object.values(STATIONS)) {
    if (!known.has(s.ofcom))
      changes.push(`! no transmitters for ${s.name} (${s.ofcom})`);
  }
  return changes;
}
