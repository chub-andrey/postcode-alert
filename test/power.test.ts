import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Channel } from "../src/channels/channel.js";
import {
  normalisePowerCut,
  parseNgedCsv,
} from "../src/ingest/nged-power-cuts.js";
import { syncEvents } from "../src/ingest/sync-events.js";
import { when } from "../src/messages/power.js";
import { notifyPowerCuts } from "../src/notify/power.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;

beforeAll(async () => {
  db = await freshTestDb("power");
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await db.query("TRUNCATE users, events CASCADE");
});

const ROWS = parseNgedCsv(
  readFileSync(
    new URL(
      "./fixtures/power-cuts/nged-live-detailed-power-cuts-2026-12-16.csv",
      import.meta.url,
    ),
    "utf8",
  ),
);
const row = (id: string) => ROWS.find((r) => r.fault_id === id)!;
// Real fault: B37 7JL, reported 15 Dec 09:10, 1 home off, no ETR.
const FAULT = row("INCD-80226-p");
// Real planned work: SY8 4EJ and others, 16 Dec 09:00–?, 57 homes.
const PLANNED = row("INCD-366005-f");

const NOW = new Date("2026-12-16T14:00:00Z");
const NIGHT = new Date("2026-12-16T23:30:00Z");

async function feed(...rows: Record<string, string>[]): Promise<void> {
  await syncEvents(
    db,
    "nged",
    rows.map((r) => normalisePowerCut(r as never)),
  );
}

let nextUser = 1;

async function subscribe(
  postcode: string,
  quiet?: [string, string],
): Promise<string> {
  const chat = `power-${nextUser++}`;
  const user = await db.query<{ id: string }>(
    `INSERT INTO users (channel, channel_user_id, quiet_hours_start, quiet_hours_end)
     VALUES ('telegram', $1, $2, $3) RETURNING id`,
    [chat, quiet?.[0] ?? null, quiet?.[1] ?? null],
  );
  await db.query(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district, country)
     VALUES ($1, $2, 'Home', ST_MakePoint(-1.7, 52.47)::geography, 'X', 'England')`,
    [user.rows[0]!.id, postcode],
  );
  return chat;
}

async function notify(now = NOW) {
  const sent: { to: string; text: string }[] = [];
  const channel: Channel = {
    name: "test",
    async send(to, text) {
      sent.push({ to, text });
    },
  };
  const result = await notifyPowerCuts(db, {
    channels: { telegram: channel },
    now,
  });
  return { ...result, sent };
}

describe("notifyPowerCuts", () => {
  it("alerts the postcodes in the cut's list, once", async () => {
    const home = await subscribe("B37 7JL");
    await subscribe("B37 7JQ"); // next door, not listed
    await feed(FAULT);

    const { sent } = await notify();

    expect(sent).toEqual([
      {
        to: home,
        text: [
          "⚡ Power cut — Home (B37 7JL)",
          "Fault reported 09:10 yesterday. Homes off: 1.",
          "Expected back: not known yet.",
          "",
          "What to do:",
          "• Check if your neighbours have power. If they do, check your fuse box or trip switch",
          "• Switch off ovens, irons, heaters and fryers in case power comes back while you're out",
          "• Keep the fridge and freezer closed",
          "Smell gas? Call 0800 111 999.",
          "",
          "Report it or get updates: call 105 (free). Don't assume they already know.",
          "🗺 Live map: https://powercuts.nationalgrid.co.uk/",
          "",
          "Source: National Grid Electricity Distribution",
        ].join("\n"),
      },
    ]);
    expect((await notify()).sent).toEqual([]);
  });

  it("says when the restoration time appears or moves by more than an hour", async () => {
    await subscribe("B37 7JL");
    await feed(FAULT);
    await notify();

    await feed({ ...FAULT, etr: "2026-12-16T16:00:00" });
    expect((await notify()).sent[0]!.text).toMatch(
      /^🕒 Power cut update — Home \(B37 7JL\)\nExpected back: 16:00 today\.\n/,
    );
    await feed({ ...FAULT, etr: "2026-12-16T16:45:00" });
    expect((await notify()).sent).toEqual([]);
    await feed({ ...FAULT, etr: "2026-12-16T18:30:00" });
    expect((await notify()).sent[0]!.text).toMatch(
      /\nExpected back: 18:30 today \(was 16:00 today\)\./,
    );
  });

  it("says power should be back, only to people who were told about the cut", async () => {
    const told = await subscribe("B37 7JL");
    await feed(FAULT);
    await notify();
    for (let i = 0; i < 3; i++) await feed(); // missing from 3 fetches in a row: ended
    await subscribe("B37 7JL");

    const { sent } = await notify();

    expect(sent).toEqual([
      {
        to: told,
        text: [
          "✅ Power should be back — Home (B37 7JL)",
          "The power cut no longer lists your postcode. If you still have no power, call 105.",
          "",
          // Reported 09:10 yesterday: over 12 hours.
          "💷 Off for 12 hours or more? Your network operator may owe you £100 (homes), plus £45 for each further 12 hours. Different amounts apply in big storms. Payment should come without a claim; if it hasn't come within a few months, contact your network operator.",
          "Details: https://www.ofgem.gov.uk/information-consumers/check-if-you-can-get-payment-power-cut",
          "",
          "Source: National Grid Electricity Distribution",
        ].join("\n"),
      },
    ]);
    expect((await notify()).sent).toEqual([]);
  });

  it("says which radio station to tune to during a cut, not once it is over", async () => {
    const home = await subscribe("B37 7JL");
    // Solihull, in the West Midlands: BBC Radio WM.
    await db.query(
      "UPDATE subscriptions SET region = 'West Midlands', admin_district = 'Solihull'",
    );
    await feed(FAULT);

    const cut = await notify();
    for (let i = 0; i < 3; i++) await feed();
    const back = await notify();

    expect(cut.sent[0]!.to).toBe(home);
    expect(cut.sent[0]!.text).toMatch(
      /\n\n📻 If the internet or power goes down: BBC Radio WM, 95\.6 FM\n\nSource: /,
    );
    expect(back.sent[0]!.text).not.toMatch(/📻/);
  });

  it("says power should be back when the operator takes a postcode off a cut that goes on", async () => {
    // As happened on 16 Dec: NGED kept INCD-80488-p open but moved it from WR6 6QZ to WR6 6QE.
    const restored = await subscribe("B37 7JL");
    const stillOff = await subscribe("B37 7JQ");
    await feed({ ...FAULT, postcode: "B37 7JL, B37 7JQ" });
    expect((await notify()).sent).toHaveLength(2);

    await feed({ ...FAULT, postcode: "B37 7JQ" });
    const { sent } = await notify();

    expect(sent).toEqual([
      {
        to: restored,
        text: expect.stringMatching(
          /^✅ Power should be back — Home \(B37 7JL\)\nThe power cut no longer lists your postcode\./,
        ),
      },
    ]);
    expect(sent.map((m) => m.to)).not.toContain(stillOff);
    expect((await notify()).sent).toEqual([]);

    // Listed again later: a new alert.
    await feed({ ...FAULT, postcode: "B37 7JL, B37 7JQ" });
    expect((await notify()).sent).toEqual([
      { to: restored, text: expect.stringMatching(/^⚡ Power cut — Home/) },
    ]);
  });

  it("names the operator and its map in messages from UK Power Networks", async () => {
    const { normaliseUkpnPowerCut, parseUkpnRecords } =
      await import("../src/ingest/ukpn-power-cuts.js");
    const records = parseUkpnRecords(
      JSON.parse(
        readFileSync(
          new URL(
            "./fixtures/power-cuts/ukpn-live-faults-2026-12-16.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    );
    await subscribe("SE20 7QS");
    await syncEvents(db, "ukpn", [
      normaliseUkpnPowerCut(
        records.find((r) => r.incidentreference === "INCD-84593-N")!,
      )!,
    ]);

    expect((await notify()).sent[0]!.text).toBe(
      [
        "⚡ Power cut — Home (SE20 7QS)",
        "Fault reported 10:04 today. Homes off: 26.",
        "Expected back: 16:30 today.",
        "",
        "What to do:",
        "• Check if your neighbours have power. If they do, check your fuse box or trip switch",
        "• Switch off ovens, irons, heaters and fryers in case power comes back while you're out",
        "• Keep the fridge and freezer closed",
        "Smell gas? Call 0800 111 999.",
        "",
        "Report it or get updates: call 105 (free). Don't assume they already know.",
        "🗺 Live map: https://www.ukpowernetworks.co.uk/power-cut",
        "",
        "Source: UK Power Networks",
      ].join("\n"),
    );
  });

  it("does not end a cut while it is still listed", async () => {
    await subscribe("B37 7JL");
    await feed(FAULT);
    await notify();
    await feed();
    await feed();
    await feed(FAULT);
    expect((await notify()).sent).toEqual([]);
  });

  it("marks planned work and gives its times", async () => {
    await subscribe("SY8 4EJ");
    await feed({ ...PLANNED, planned_outage_end_date: "2026-12-16T16:30:00" });

    expect((await notify()).sent[0]!.text).toMatch(
      /^🔧 Planned power cut — Home \(SY8 4EJ\)\nPlanned work from 09:00 today to 16:30 today\. Homes off: 57\.\n/,
    );
  });

  it("does not say power is back when planned work drops off the list before it began", async () => {
    await subscribe("SY8 4EJ");
    const early = new Date("2026-12-16T07:00:00Z"); // the work starts at 09:00
    await feed(PLANNED);
    await notify(early);
    for (let i = 0; i < 3; i++) await feed();

    const [message] = (await notify(new Date("2026-12-16T07:30:00Z"))).sent;
    expect(message!.text).toMatch(
      /^🔧 Planned power cut no longer listed — Home \(SY8 4EJ\)\nThe planned work from 09:00 today no longer lists your postcode\. It may have been cancelled or moved: check with your network operator\./,
    );
    expect(message!.text).not.toContain("Power should be back");
  });

  it("says power should be back when planned work that began is over", async () => {
    await subscribe("SY8 4EJ");
    await feed(PLANNED);
    await notify(NOW);
    for (let i = 0; i < 3; i++) await feed();

    expect((await notify(NOW)).sent[0]!.text).toMatch(
      /^✅ Power should be back — Home \(SY8 4EJ\)\nThe planned power cut no longer lists/,
    );
  });

  it("lets a fault through quiet hours but holds planned work until morning", async () => {
    const quiet: [string, string] = ["22:00", "07:00"];
    const faultChat = await subscribe("B37 7JL", quiet);
    await subscribe("SY8 4EJ", quiet);
    await feed(FAULT, PLANNED);

    const night = await notify(NIGHT);

    expect(night.sent.map((m) => m.to)).toEqual([faultChat]);
    expect(night.held).toBe(1);
    expect((await notify(new Date("2026-12-17T07:30:00Z"))).sent).toHaveLength(
      1,
    );
  });

  it("holds 'power should be back' in quiet hours", async () => {
    await subscribe("B37 7JL", ["22:00", "07:00"]);
    await feed(FAULT);
    await notify(NOW);
    for (let i = 0; i < 3; i++) await feed();

    expect(await notify(NIGHT)).toMatchObject({ sent: [], held: 1 });
  });
});

describe("when", () => {
  it("names the day relative to now, in UK time", () => {
    expect(when(new Date("2026-12-16T09:00:00Z"), NOW)).toBe("09:00 today");
    expect(when(new Date("2026-12-15T09:10:00Z"), NOW)).toBe("09:10 yesterday");
    expect(when(new Date("2026-12-17T08:00:00Z"), NOW)).toBe("08:00 tomorrow");
    expect(when(new Date("2026-12-18T08:00:00Z"), NOW)).toBe(
      "08:00 Fri 18 Dec",
    );
    // Summer time: 17:30 UTC is 18:30 in the UK.
    expect(
      when(new Date("2026-07-01T17:30:00Z"), new Date("2026-07-01T12:00:00Z")),
    ).toBe("18:30 today");
  });
});
