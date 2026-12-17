import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BotLogic, QUIET_PRESETS } from "../src/bot/logic.js";
import { BOT_COMMANDS } from "../src/messages/bot.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("quiet_hours");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query("TRUNCATE users CASCADE");
});

const logic = () => new BotLogic(db);

async function hours(chat: string) {
  const r = await db.query<{ s: string | null; e: string | null }>(
    `SELECT to_char(quiet_hours_start, 'HH24:MI') AS s, to_char(quiet_hours_end, 'HH24:MI') AS e
     FROM users WHERE channel_user_id = $1`,
    [chat],
  );
  return r.rows[0];
}

describe("/quiet", () => {
  it("is in the command menu and in /help", async () => {
    expect(BOT_COMMANDS.map((c) => c.command)).toContain("quiet");
    expect((await logic().help()).text).toContain(
      "/quiet — quiet hours at night",
    );
  });

  it("is named in the welcome", async () => {
    expect((await logic().start("1")).text).toContain("Use /quiet");
  });

  it("asks for a postcode first from someone new", async () => {
    expect((await logic().quiet("1")).text).toMatch(/postcode/i);
  });

  it("shows the hours, what still comes, and sets or clears them", async () => {
    await logic().start("1");
    const shown = await logic().quiet("1");
    expect(shown.text).toContain("<b>🌙 Quiet hours: off</b>");
    expect(shown.text).toContain(
      "Severe Flood Warnings, red weather warnings, Emergency Alerts and a new power cut",
    );
    expect(shown.buttons?.flat().map((b) => b.data)).toEqual([
      ...QUIET_PRESETS.map(([f, t]) => `qh:${f}-${t}`),
      "qh:off",
    ]);

    const set = await logic().callback("1", "qh:22:00-07:00");
    expect(set).toEqual({
      edit: "🌙 Quiet hours set: 22:00–07:00, UK time. Change them any time with /quiet.",
      subscriptionsChanged: true,
    });
    expect(await hours("1")).toEqual({ s: "22:00", e: "07:00" });
    expect((await logic().quiet("1")).text).toMatch(
      /^<b>🌙 Quiet hours: 22:00–07:00<\/b>\nUK time\./,
    );

    await logic().callback("1", "qh:off");
    expect(await hours("1")).toEqual({ s: null, e: null });
  });

  it("takes only the offered times", async () => {
    await logic().start("1");
    await logic().callback("1", "qh:03:00-04:00");
    expect(await hours("1")).toEqual({ s: null, e: null });
  });
});
