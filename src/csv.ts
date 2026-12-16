// A small CSV reader (RFC 4180: quoted fields, "" escapes, commas and newlines in quotes).
// Enough for the power cut feeds; no dependency needed.

/** Parses CSV text into rows keyed by the header line. Throws on an unclosed quote. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows = parseRows(text.replace(/^\u{FEFF}/u, ""));
  const header = rows.shift();
  if (!header) return [];
  return rows
    .filter((r) => !(r.length === 1 && r[0] === ""))
    .map((r) => {
      if (r.length !== header.length) {
        throw new Error(
          `CSV row has ${r.length} fields, header has ${header.length}`,
        );
      }
      return Object.fromEntries(header.map((h, i) => [h, r[i]!]));
    });
}

function parseRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  if (quoted) throw new Error("CSV has an unclosed quote");
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
