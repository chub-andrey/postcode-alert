import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ARCHIVE_URL,
  parseArchive,
  summariseArchive,
} from "../history/flood-archive.js";

// Rebuilds data/flood-history.json from the Environment Agency's Historic Flood Warnings
// archive (updated quarterly: January, April, July, October).
//   npm run flood-history

const dir = mkdtempSync(join(tmpdir(), "flood-history-"));
try {
  const response = await fetch(ARCHIVE_URL, {
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok)
    throw new Error(`Archive download failed: HTTP ${response.status}`);
  const zip = join(dir, "archive.zip");
  writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
  // The zip holds the documentation and one .ods spreadsheet; the rows are in its content.xml.
  const ods = join(dir, "archive.ods");
  writeFileSync(
    ods,
    execFileSync("unzip", ["-p", zip, "*.ods"], { maxBuffer: 1 << 30 }),
  );
  const xml = execFileSync("unzip", ["-p", ods, "content.xml"], {
    maxBuffer: 1 << 30,
  }).toString("utf8");

  const rows = parseArchive(xml);
  const summary = summariseArchive(rows);
  writeFileSync(
    new URL("../../data/flood-history.json", import.meta.url),
    JSON.stringify(summary) + "\n",
  );
  console.log(
    `${rows.length} messages, ${Object.keys(summary.areas).length} areas, up to ${summary.coversTo}.`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
