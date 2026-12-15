import { readFileSync } from "node:fs";
import type pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { EaFloodItem } from "../src/ingest/ea-flood.js";
import { pollEaFloods } from "../src/ingest/poll-ea-flood.js";
import { MISSED_FETCHES_TO_END } from "../src/ingest/sync-events.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("poll_ea_flood");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query("TRUNCATE events, feed_health CASCADE");
});

// Real items from EA on 2026-12-15: a Flood Alert (031WAF114) and a "no longer in force" (054WATBT1).
const saved = (
  JSON.parse(
    readFileSync(
      new URL("./fixtures/ea-flood/floods-2026-12-15.json", import.meta.url),
      "utf8",
    ),
  ) as { items: EaFloodItem[] }
).items;
const alert = saved[0]!;
const noLonger = saved[1]!;

/** A fake EA answering with these items (variants of the real ones). */
function ea(...items: EaFloodItem[]) {
  return vi.fn(async () => Response.json({ items }));
}

const down = vi.fn(async () => new Response("Bad Gateway", { status: 502 }));

async function poll(fetchFn: typeof fetch) {
  const result = await pollEaFloods(db, fetchFn);
  if (!result.ok) throw new Error(`Poll failed: ${result.error}`);
  return result.changes.map((c) => [c.sourceId, c.kind, c.version]);
}

async function eventRows() {
  const rows = await db.query<{
    source_id: string;
    status: string;
    severity: string;
    version: number;
  }>("SELECT source_id, status, severity, version FROM events ORDER BY id");
  return rows.rows.map((r) => [r.source_id, r.status, r.severity, r.version]);
}

describe("pollEaFloods", () => {
  it("stores a new warning and ignores an ended one it never saw", async () => {
    expect(await poll(ea(alert, noLonger))).toEqual([["031WAF114", "new", 1]]);
    expect(await eventRows()).toEqual([
      ["031WAF114", "active", "flood_alert", 1],
    ]);
  });

  it("does not announce the same warning again", async () => {
    await poll(ea(alert));

    expect(await poll(ea(alert))).toEqual([["031WAF114", "unchanged", 1]]);
  });

  it("stores a text-only edit without a new version", async () => {
    await poll(ea(alert));
    const edited = {
      ...alert,
      message: "River levels are now expected to peak on Thursday.",
    };

    expect(await poll(ea(edited))).toEqual([["031WAF114", "text_only", 1]]);
    const row = await db.query<{ details: string }>(
      "SELECT details FROM events",
    );
    expect(row.rows[0]!.details).toBe(
      "River levels are now expected to peak on Thursday.",
    );
  });

  it("announces a level change up and down with a new version each time", async () => {
    await poll(ea(alert));

    expect(await poll(ea({ ...alert, severityLevel: 2 }))).toEqual([
      ["031WAF114", "level_changed", 2],
    ]);
    expect(await poll(ea(alert))).toEqual([["031WAF114", "level_changed", 3]]);
  });

  it("ends a warning when EA says it is no longer in force", async () => {
    await poll(ea(alert));
    const lifted = {
      ...alert,
      severityLevel: 4,
      severity: "Warning no longer in force",
    };

    expect(await poll(ea(lifted))).toEqual([["031WAF114", "ended", 2]]);
    expect(await eventRows()).toEqual([
      ["031WAF114", "ended", "flood_alert", 2],
    ]);
    // EA keeps listing it for a while: nothing more to announce.
    expect(await poll(ea(lifted))).toEqual([]);
  });

  it(`ends a missing warning only after ${MISSED_FETCHES_TO_END} successful fetches without it`, async () => {
    await poll(ea(alert));

    for (let i = 1; i < MISSED_FETCHES_TO_END; i++) {
      expect(await poll(ea())).toEqual([["031WAF114", "unchanged", 1]]);
    }
    expect(await poll(ea())).toEqual([["031WAF114", "ended", 2]]);
  });

  it("resets the missing count when the warning comes back", async () => {
    await poll(ea(alert));
    await poll(ea());
    await poll(ea(alert));

    for (let i = 1; i < MISSED_FETCHES_TO_END; i++) await poll(ea());
    expect(await eventRows()).toEqual([
      ["031WAF114", "active", "flood_alert", 1],
    ]);
  });

  it("treats a warning raised again after it ended as a new event", async () => {
    await poll(ea(alert));
    await poll(ea({ ...alert, severityLevel: 4 }));

    expect(await poll(ea(alert))).toEqual([["031WAF114", "new", 1]]);
    expect((await eventRows()).map((r) => r[1])).toEqual(["ended", "active"]);
  });

  it("changes nothing when EA is down, however long, and records the failure", async () => {
    await poll(ea(alert));

    for (let i = 0; i < MISSED_FETCHES_TO_END + 2; i++) {
      expect(await pollEaFloods(db, down)).toEqual({
        ok: false,
        error: "EA floods failed with HTTP 502",
      });
    }

    expect(await eventRows()).toEqual([
      ["031WAF114", "active", "flood_alert", 1],
    ]);
    const health = await db.query(
      "SELECT consecutive_failures, last_error FROM feed_health",
    );
    expect(health.rows[0]).toEqual({
      consecutive_failures: MISSED_FETCHES_TO_END + 2,
      last_error: "EA floods failed with HTTP 502",
    });
  });

  it("treats an unknown severity as a failed fetch, not a partial update", async () => {
    await poll(ea(alert));

    const result = await pollEaFloods(db, ea({ ...alert, severityLevel: 9 }));

    expect(result.ok).toBe(false);
    expect(await eventRows()).toEqual([
      ["031WAF114", "active", "flood_alert", 1],
    ]);
  });

  it("records a successful fetch and clears the failure count", async () => {
    await pollEaFloods(db, down);
    await poll(ea());

    const health = await db.query<{
      consecutive_failures: number;
      ok: boolean;
    }>(
      "SELECT consecutive_failures, last_success_at IS NOT NULL AS ok FROM feed_health",
    );
    expect(health.rows[0]).toEqual({ consecutive_failures: 0, ok: true });
  });
});
