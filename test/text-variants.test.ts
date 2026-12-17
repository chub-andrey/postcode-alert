import { describe, expect, it } from "vitest";
import { airCardLine } from "../src/messages/air.js";
import { homeRiskText, text } from "../src/messages/bot.js";
import { checkInMessage } from "../src/messages/checkin.js";
import { floodHistoryLine } from "../src/messages/history.js";
import { feedBackMessage, metricsMessage } from "../src/messages/maintainer.js";
import { powerMessage } from "../src/messages/power.js";
import type { Metrics } from "../src/metrics.js";

// Every sentence that states a fact about a place, checked against each kind of data it can
// meet: none, one, many; near and far; known and unknown. The usual case alone is not enough.

const NOW = new Date("2026-12-16T14:00:00Z");

describe("numbers and their words", () => {
  const week: Metrics = {
    from: "2026-12-10",
    to: "2026-12-16",
    days: 7,
    countingSince: "2026-12-01",
    users: { active: 1, joined: 1, blocked: 0 },
    activity: { people: 1, actions: [{ action: "status", count: 1 }] },
    postcodes: { total: 1, byCountry: [{ country: "England", count: 1 }] },
    sent: [{ kind: "flood", channel: "telegram", count: 1 }],
    feeds: [{ name: "EA", ok: 10, failed: 0 }],
    rounds: { made: 2016, expected: 2016 },
  };

  it("says one in the singular", () => {
    const t = metricsMessage(week);
    expect(t).toContain("📍 <b>1</b> postcode: England 1");
    expect(t).toContain("✉️ <b>1</b> message: floods 1");
    expect(t).toContain(
      "🙋 <b>1</b> person used the bot: opened /status 1 time",
    );
    expect(t).not.toMatch(/\b1<\/b> (postcodes|messages|people)/);
  });

  it("says none and many in the plural", () => {
    const none = metricsMessage({
      ...week,
      sent: [],
      postcodes: { total: 0, byCountry: [] },
    });
    expect(none).toContain("📍 <b>0</b> postcodes\n");
    expect(none).toContain("✉️ <b>0</b> messages\n");
    const many = metricsMessage({
      ...week,
      sent: [{ kind: "flood", channel: "telegram", count: 3 }],
    });
    expect(many).toContain("✉️ <b>3</b> messages: floods 3");
  });

  it("says '1 day' for a report with one counted day", () => {
    expect(
      metricsMessage({
        ...week,
        from: "2026-12-16",
        days: 1,
        countingSince: "2026-12-15",
      }),
    ).toContain("(1 day: counting started");
  });

  it("gives minutes, then hours, for how long a feed was down", () => {
    const at = (min: number) => new Date(NOW.getTime() - min * 60_000);
    expect(feedBackMessage("EA", at(0), NOW)).toContain(
      "Reported down 1 min ago.",
    );
    expect(feedBackMessage("EA", at(45), NOW)).toContain(
      "Reported down 45 min ago.",
    );
    expect(feedBackMessage("EA", at(180), NOW)).toContain(
      "Reported down 3 h ago.",
    );
  });
});

describe("past floods", () => {
  const none = { count: 0, last: null };
  it("has words for none, one and many, for warning and alert areas", () => {
    expect(floodHistoryLine(null)).toBeNull();
    expect(
      floodHistoryLine({ kind: "warning", main: none, severe: none }),
    ).toContain("no Flood Warnings for this area since 2006.");
    expect(
      floodHistoryLine({
        kind: "warning",
        main: { count: 1, last: "2024-03-02" },
        severe: none,
      }),
    ).toContain("1 Flood Warning for this area since 2006, in March 2024.");
    expect(
      floodHistoryLine({
        kind: "alert",
        main: { count: 5, last: "2025-12-01" },
        severe: none,
      }),
    ).toContain(
      "5 Flood Alerts for this wider area since 2006, the last in December 2025.",
    );
    expect(
      floodHistoryLine({
        kind: "warning",
        main: { count: 3, last: "2025-12-01" },
        severe: { count: 1, last: "2014-02-10" },
      }),
    ).toContain("Also 1 Severe Flood Warning since 2006, in February 2014.");
  });
});

describe("the air quality line on the card", () => {
  const today = { date: "2026-12-16", index: 2, band: "low" } as never;
  it("does not round a nearby forecast point up to 1 km", () => {
    expect(airCardLine({ name: "WORCESTER", metres: 300, today })).toContain(
      "Forecast for Worcester, under 1 km away.",
    );
    expect(airCardLine({ name: "WORCESTER", metres: 1400, today })).toContain(
      ", 1 km away.",
    );
    expect(airCardLine({ name: "WORCESTER", metres: 12_600, today })).toContain(
      ", 13 km away.",
    );
    expect(airCardLine(null)).toContain("no forecast yet");
  });
});

describe("the ground at the home", () => {
  const risk = (home: number | null, edge: number | null) => ({
    band: "Very low" as const,
    homeGround: home,
    edge: { metres: 34, ground: edge },
  });
  it("says higher, lower or level only from both heights", () => {
    expect(homeRiskText(risk(31.9, 28.5))).toContain(
      "about 3.4 m higher than at the edge of the flood area, 34 m away.",
    );
    expect(homeRiskText(risk(27.0, 28.5))).toContain("about 1.5 m lower than");
    expect(homeRiskText(risk(28.9, 28.5))).toContain(
      "about level with the edge",
    );
    // No LIDAR at one end: no comparison at all, rather than a guess.
    for (const r of [risk(null, 28.5), risk(31.9, null)])
      expect(homeRiskText(r)).not.toMatch(/higher|lower|level/);
    expect(homeRiskText({ ...risk(30, 28), edge: null })).not.toMatch(
      /higher|lower|level/,
    );
  });
});

describe("power cuts", () => {
  const operator = {
    source: "ukpn",
    name: "UK Power Networks",
    network: "UKPN",
    mapUrl: "https://example.org/map",
  };
  const cut = (homesOff: number | null) =>
    powerMessage(
      { label: "Home", postcode: "SE20 7QS" },
      [
        {
          kind: "new",
          planned: false,
          since: new Date("2026-12-16T13:00:00Z"),
          plannedEnd: null,
          homesOff,
          etr: null,
        },
      ],
      NOW,
      operator,
    );
  it("says how many homes are off only when the operator gives a number above zero", () => {
    expect(cut(1)).toContain("· 1 home off");
    expect(cut(26)).toContain("· 26 homes off");
    expect(cut(0)).not.toContain("homes off");
    expect(cut(null)).not.toContain("off\n");
  });
});

describe("the postcode card", () => {
  it("says what is in force now: nothing, one, or several", () => {
    const card = (
      now: { severity: "flood_alert" | "flood_warning"; areaName: string }[],
    ) => text.added("Home", "WR5 3UU", "in_warning_area", ["A"], now, 0);
    expect(card([])).toContain("Nothing in force now.");
    expect(card([{ severity: "flood_warning", areaName: "A" }])).toContain(
      "<b>Right now: Flood Warning in force</b> for A.\nDetails in the next message.",
    );
    const two = card([
      { severity: "flood_warning", areaName: "A" },
      { severity: "flood_alert", areaName: "B" },
    ]);
    expect(two.match(/Right now/g)).toHaveLength(2);
    expect(two.match(/Details in the next message/g)).toHaveLength(1);
  });

  it("says nothing about floods in force where there are no flood alerts", () => {
    for (const flood of ["not_in_area", "unavailable", "unknown"] as const)
      expect(text.added("Home", "CF10 1AA", flood)).not.toContain("in force");
  });
});

describe("the monthly check-in", () => {
  it("names one postcode or several", () => {
    expect(checkInMessage([{ label: "Home", postcode: "WR5 3UU" }])).toContain(
      "No alerts for Home (WR5 3UU).",
    );
    expect(
      checkInMessage([
        { label: "Home", postcode: "WR5 3UU" },
        { label: "Mum", postcode: "B37 7JL" },
      ]),
    ).toContain("No alerts for Home (WR5 3UU), Mum (B37 7JL).");
  });
});
