import {
  ENGLISH_AREAS,
  ENGLISH_DISTRICTS,
  NATIONS,
  STATIONS,
  type StationId,
} from "./stations.js";
import { TRANSMITTERS } from "./transmitters.js";
import type { Transmitter } from "./ofcom.js";

// The BBC station to tune to at a postcode when the internet or power is down, and the
// FM frequency of its transmitter likely to be heard best there.

export interface Place {
  country: string | null;
  region: string | null;
  adminCounty: string | null;
  adminDistrict: string | null;
  latitude: number;
  longitude: number;
}

export interface RadioTip {
  station: string;
  mhz: number;
  site: string;
}

/** The stations that serve this place, or null if we do not know (e.g. Channel Islands). */
export function stationsFor(place: Place): StationId[] | null {
  const nation = place.country ? NATIONS[place.country] : undefined;
  if (nation) return [nation];
  if (place.country !== "England") return null;
  if (place.region === "London") return ["london"];
  return (
    (place.adminDistrict && ENGLISH_DISTRICTS[place.adminDistrict]) ||
    // Two-tier areas have a county; unitary and metropolitan areas only a district.
    (place.adminCounty && ENGLISH_AREAS[place.adminCounty]) ||
    (place.adminDistrict && ENGLISH_AREAS[place.adminDistrict]) ||
    null
  );
}

export function radioFor(
  place: Place,
  transmitters: Transmitter[] = TRANSMITTERS,
): RadioTip | null {
  const ids = stationsFor(place);
  if (!ids) return null;
  let best: { id: StationId; tx: Transmitter; score: number } | null = null;
  for (const id of ids) {
    for (const tx of transmitters) {
      if (tx.station !== STATIONS[id].ofcom) continue;
      const score = signal(tx, place);
      if (!best || score > best.score) best = { id, tx, score };
    }
  }
  return best
    ? { station: STATIONS[best.id].name, mhz: best.tx.mhz, site: best.tx.site }
    : null;
}

/** A rough guide to signal strength: power over distance squared. */
function signal(tx: Transmitter, place: Place): number {
  const km = Math.max(distanceKm(tx, place), 1);
  return tx.erpKw / (km * km);
}

function distanceKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
