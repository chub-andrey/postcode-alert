// The Environment Agency's "Historic Flood Warnings" archive: every Flood Alert, Flood Warning
// and Severe Flood Warning issued in England since 26 January 2006, published quarterly as a
// zipped OpenDocument spreadsheet. Open Government Licence.

export const ARCHIVE_URL =
  "https://environment.data.gov.uk/api/file/download?fileDataSetId=766cb094-b392-4bd6-a02e-f60e143f3213&fileName=Historic_Flood_Warnings.zip";

export type HistoryLevel = "alert" | "warning" | "severe";

export interface ArchiveRow {
  /** Issue date, YYYY-MM-DD (UK local). */
  date: string;
  code: string;
  level: HistoryLevel;
  /** "Update ..." messages repeat a warning already in force. */
  update: boolean;
}

/** Per flood area: how many of each were issued (updates not counted), and the last date. */
export interface AreaHistory {
  alert?: [count: number, last: string];
  warning?: [count: number, last: string];
  severe?: [count: number, last: string];
}

export interface FloodArchive {
  /** Date of the newest message in the archive. */
  coversTo: string;
  areas: Record<string, AreaHistory>;
}

// "Flood Watch" was the name of a Flood Alert before 2010. Case varies in the file.
const LEVELS: Record<string, HistoryLevel> = {
  "flood watch": "alert",
  "flood alert": "alert",
  "flood warning": "warning",
  "severe flood warning": "severe",
};

/** Flood area codes appear with stray spaces and mixed case; EA's API ids are the same otherwise. */
export function areaKey(code: string): string {
  return code.replace(/\s+/g, "").toUpperCase();
}

/** Reads the rows of the spreadsheet's content.xml. Throws if the columns are not the expected ones. */
export function parseArchive(contentXml: string): ArchiveRow[] {
  const rows: ArchiveRow[] = [];
  let header = true;
  for (const row of contentXml.matchAll(
    /<table:table-row\b[^>]*>(.*?)<\/table:table-row>/gs,
  )) {
    const cells = [
      ...row[1]!.matchAll(
        /<table:table-cell\b([^>]*?)(?:\/>|>(.*?)<\/table:table-cell>)/gs,
      ),
    ].map((c) => ({ attrs: c[1]!, text: cellText(c[2] ?? "") }));
    if (cells.every((c) => c.text === "")) continue;
    if (header) {
      const names = cells
        .slice(0, 5)
        .map((c) => c.text)
        .join("|");
      if (names !== "DATE|AREA|CODE|WARNING / ALERT AREA NAME|TYPE") {
        throw new Error(`Unexpected archive columns: ${names}`);
      }
      header = false;
      continue;
    }
    const [date, , code, , type] = cells;
    const iso = /office:date-value="(\d{4}-\d{2}-\d{2})/.exec(
      date?.attrs ?? "",
    );
    const kind = (type?.text ?? "").toLowerCase();
    const update = kind.startsWith("update ");
    const level = LEVELS[update ? kind.slice(7) : kind];
    if (!iso || !code?.text || !level) {
      throw new Error(
        `Unexpected archive row: ${cells.map((c) => c.text).join(" | ")}`,
      );
    }
    rows.push({ date: iso[1]!, code: areaKey(code.text), level, update });
  }
  if (header) throw new Error("No header row in the archive");
  return rows;
}

function cellText(xml: string): string {
  return xml
    .replace(/<text:s\/>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .trim();
}

export function summariseArchive(rows: ArchiveRow[]): FloodArchive {
  const areas: Record<string, AreaHistory> = {};
  let coversTo = "";
  for (const r of rows) {
    if (r.date > coversTo) coversTo = r.date;
    const area = (areas[r.code] ??= {});
    const [count, last] = area[r.level] ?? [0, ""];
    area[r.level] = [count + (r.update ? 0 : 1), r.date > last ? r.date : last];
  }
  // Only updates seen (the warning was issued before 2006, or in another area code): it was
  // still in force here, so it counts once.
  for (const area of Object.values(areas))
    for (const level of ["alert", "warning", "severe"] as const) {
      const h = area[level];
      if (h && h[0] === 0) h[0] = 1;
    }
  return { coversTo, areas };
}
