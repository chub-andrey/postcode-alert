import pg from "pg";
import { floodCheckAt } from "../flood-relevance.js";
import {
  fetchFloodWarnings,
  normaliseFloodWarning,
} from "../ingest/ea-flood.js";
import { lookupPostcode } from "../postcodes-io.js";
import { migrate } from "../db/migrate.js";

// Try the core on one real postcode, against the live postcodes.io and EA APIs:
//   npm run try -- "SW1A 1AA"
// Uses the local database only to cache flood area outlines.

async function main(input: string): Promise<void> {
  console.log(`Postcode: ${input}`);
  const found = await lookupPostcode(input);
  switch (found.status) {
    case "invalid":
      console.log("Result:   not a valid UK postcode format.");
      return;
    case "not_found":
      console.log(`Result:   ${found.postcode} does not exist.`);
      return;
    case "terminated":
      console.log(
        `Result:   ${found.postcode} is no longer in use (terminated ${found.terminatedMonth}/${found.terminatedYear}).`,
      );
      return;
    case "no_location":
      console.log(
        `Result:   ${found.postcode} exists but has no location, so it cannot be mapped.`,
      );
      return;
  }

  console.log(`Found:    ${found.postcode}, district ${found.outcode}`);
  console.log(
    `Place:    ${[found.adminDistrict, found.region, found.country].filter(Boolean).join(", ")}`,
  );
  console.log(`Location: ${found.latitude}, ${found.longitude}`);

  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await migrate(db);
    const check = await floodCheckAt(db, found);
    if (check.status === "unavailable") {
      console.log(
        "Floods:   not available here yet (flood alerts cover England only).",
      );
      return;
    }
    const nearestWarning = check.areas.find((a) => a.kind === "warning");
    if (check.status === "in_warning_area") {
      console.log(
        "Floods:   in a Flood Warning area (within 500 m): homes here can flood.",
      );
    } else if (check.status === "in_alert_area") {
      console.log(
        "Floods:   in a wide Flood Alert area only: nearby land and roads can flood.",
      );
      console.log(
        nearestWarning
          ? `          Nearest Flood Warning area (homes at risk): ${Math.round(nearestWarning.metres)} m, ${nearestWarning.label}.`
          : "          No Flood Warning area (homes at risk) within 1 km.",
      );
    } else {
      console.log(
        "Floods:   not in a flood area: no flood alerts for this postcode.",
      );
    }
    for (const area of check.areas.slice(0, 8)) {
      const where =
        area.metres === 0 ? "inside" : `${Math.round(area.metres)} m`;
      const mark = area.metres <= 500 ? "*" : " ";
      console.log(
        `          ${mark} ${area.id.padEnd(17)} ${area.kind.padEnd(7)} ${where.padStart(7)}  ${area.label}`,
      );
    }
    if (check.areas.length > 8)
      console.log(`          ... and ${check.areas.length - 8} more`);

    const distance = new Map(check.areas.map((a) => [a.id, a.metres]));
    const active = (await fetchFloodWarnings())
      .map(normaliseFloodWarning)
      .filter((e) => e.status === "active" && distance.has(e.sourceId));
    const current = active.filter((e) => distance.get(e.sourceId)! <= 500);
    const nearby = active.filter((e) => distance.get(e.sourceId)! > 500);
    if (current.length === 0) {
      console.log("Now:      no current EA flood warnings for this postcode.");
    }
    for (const w of current)
      console.log(`Now:      ${w.title} [${w.sourceId}]`);
    for (const w of nearby) {
      const metres = Math.round(distance.get(w.sourceId)!);
      console.log(
        `Nearby:   ${w.title} [${w.sourceId}], ${metres} m away: outside 500 m, not sent.`,
      );
    }
  } finally {
    await db.end();
  }
}

const input = process.argv.slice(2).join(" ").trim();
if (!input) {
  console.error('Usage: npm run try -- "SW1A 1AA"');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env first.");
  process.exit(1);
}
await main(input);
