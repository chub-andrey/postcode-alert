import { parseCsv } from "../csv.js";

// Ofcom's FM transmitter list ("Technical parameters for broadcast radio transmitters",
// Open Government Licence, "Contains Ofcom data © Ofcom"). We keep only the BBC stations
// people can turn to in an emergency: BBC Local Radio and Radio Scotland, Wales and Ulster.

export const OFCOM_FM_URL =
  "https://www.ofcom.org.uk/siteassets/resources/documents/spectrum/tv-transmitter-guidance/tech-parameters/txparamsvhf.csv";

export interface Transmitter {
  /** Ofcom's station name, e.g. "BBC Radio Shropshire". */
  station: string;
  site: string;
  mhz: number;
  latitude: number;
  longitude: number;
  /** Effective radiated power in kW, the larger of horizontal and vertical. */
  erpKw: number;
}

/** BBC services that are national networks, not a local or nation station. */
const NETWORKS = new Set([
  "BBC Radio 1",
  "BBC Radio 2",
  "BBC Radio 3",
  "BBC Radio 4 (FM)",
  "BBC Radio Cymru",
  "BBC Radio nan Gaidheal (FM)",
]);

/** Parses Ofcom's FM CSV into BBC local and nation transmitters. Throws on a changed format. */
export function parseOfcomFm(text: string): Transmitter[] {
  const rows = parseCsv(text) as Record<string, string>[];
  const first = rows[0];
  for (const column of [
    "Station",
    "Site",
    "Frequency",
    "Lat",
    "Long",
    "In-UseERP/HP",
    "In-Use ERP/VP",
  ]) {
    if (!first || !(column in first)) {
      throw new Error(`Ofcom FM file is missing the "${column}" column`);
    }
  }
  const transmitters: Transmitter[] = [];
  for (const row of rows) {
    const station = row.Station!.trim();
    if (!station.startsWith("BBC") || NETWORKS.has(station)) continue;
    const latitude = Number(row.Lat);
    const longitude = Number(row.Long);
    const mhz = Number(row.Frequency);
    if (
      !row.Lat ||
      !row.Long ||
      ![latitude, longitude, mhz].every(Number.isFinite)
    ) {
      throw new Error(
        `Ofcom FM row for ${station} at ${row.Site} has no location or frequency`,
      );
    }
    transmitters.push({
      station,
      site: row.Site!.trim(),
      mhz,
      latitude,
      longitude,
      erpKw: Math.max(kw(row["In-UseERP/HP"]), kw(row["In-Use ERP/VP"])),
    });
  }
  return transmitters.sort(
    (a, b) =>
      a.station.localeCompare(b.station) || a.site.localeCompare(b.site),
  );
}

/** Ofcom writes powers like "2.399,999" (kW, comma as thousandths separator). */
function kw(text: string | undefined): number {
  const n = Number((text ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}
