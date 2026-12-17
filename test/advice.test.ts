import { describe, expect, it } from "vitest";
import { ENTITLEMENTS } from "../src/entitlements.js";
import {
  coldWeatherPayment,
  floodHelp,
  powerCompensation,
  weatherAdvice,
} from "../src/messages/advice.js";
import { type FloodItem, floodMessage } from "../src/messages/flood.js";
import { plainText } from "../src/messages/html.js";
import { powerMessage } from "../src/messages/power.js";
import { powerOperator } from "../src/power-operators.js";

const to = { label: "Home", postcode: "SY10 8PG" };

describe("weather advice", () => {
  it("gives yellow warnings no advice block (the level line says to read the warning)", () => {
    expect(weatherAdvice("yellow", ["RAIN"])).toBe("");
  });

  it("gives one weather type every point", () => {
    const advice = weatherAdvice("red", ["EXTREME_HEAT"]);
    expect(advice).toMatch(/^<blockquote>[^]*<\/blockquote>$/);
    expect(plainText(advice).split("\n")).toEqual([
      "What to do",
      "• Stay in the shade between 11am and 3pm. Wear sunscreen, a hat and light clothes",
      "• Drink plenty. Avoid alcohol, caffeine and hot drinks",
      "• Close curtains and windows in the day, open them at night when it's cooler",
      "• Check on older people, young children and anyone at higher risk",
      "• Never leave children or animals in a parked car",
      "Call 999 for signs of heatstroke: very high temperature, hot skin that's not sweating, fast breathing, confusion, a fit, or still unwell after 30 minutes of cooling down.",
      "More on NHS (https://www.nhs.uk/live-well/seasonal-health/heatwave-how-to-cope-in-hot-weather/)",
    ]);
  });

  it("gives several types their first two points each, and every link", () => {
    expect(
      plainText(weatherAdvice("amber", ["RAIN", "WIND"])).split("\n"),
    ).toEqual([
      "What to do",
      "• Never walk, drive or swim through flood water",
      "• Charge your phone and park your car away from areas that may flood",
      "• Secure or bring in bins, garden furniture and trampolines",
      "• Stay indoors as much as you can. Don't walk or shelter close to buildings and trees",
      "More from the Met Office (https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/stay-safe-in-heavy-rain)",
      "More from the Met Office (https://weather.metoffice.gov.uk/warnings-and-advice/seasonal-advice/stay-safe-in-strong-wind)",
    ]);
  });

  it("treats thunderstorms and lightning as one, and snow and ice share a link", () => {
    const thunder = weatherAdvice("amber", ["THUNDERSTORM", "LIGHTNING"]);
    expect(thunder.match(/^• /gm)).toHaveLength(4);
    const cold = weatherAdvice("amber", ["SNOW", "ICE"]);
    expect(cold.match(/More from the Met Office/g)).toHaveLength(1);
    expect(cold.match(/^• /gm)).toHaveLength(4);
  });
});

describe("flood advice", () => {
  const item = (over: Partial<FloodItem>): FloodItem => ({
    areaId: "031FWFVY60",
    areaName: "River Vyrnwy at Melverley",
    severity: "flood_warning",
    previousSeverity: null,
    ended: false,
    eaMessage: null,
    ...over,
  });

  it("does not send After a flood when only a Flood Alert is removed", () => {
    const text = floodMessage(to, [
      item({
        severity: "flood_alert",
        previousSeverity: "flood_alert",
        ended: true,
      }),
    ]);
    expect(text).not.toContain("Before you go back");
    expect(text).not.toContain("What to do");
  });

  it("gives one block, for the most serious new item, in a message with several", () => {
    const text = floodMessage(to, [
      item({ severity: "flood_alert" }),
      item({ areaId: "031FWFVY61", severity: "flood_warning" }),
    ]);
    expect(text.match(/What to do now/g)).toHaveLength(1);
    expect(text).toContain(
      "• Move your family, pets and important items upstairs",
    );
  });

  it("repeats Severe Flood Warning advice on every message", () => {
    const text = floodMessage(to, [
      item({
        severity: "severe_flood_warning",
        previousSeverity: "severe_flood_warning",
      }),
    ]);
    expect(text).toContain("Danger to life.");
    expect(text).toContain(
      "• Call 999 if you or someone else is in immediate danger",
    );
  });
});

describe("power advice", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const nged = powerOperator("nged");

  it("tells people to get ready for a planned cut, and about the Priority Services Register", () => {
    const text = powerMessage(
      to,
      [
        {
          kind: "new",
          planned: true,
          since: new Date("2026-12-18T09:00:00Z"),
          plannedEnd: new Date("2026-12-18T15:00:00Z"),
          homesOff: null,
          etr: null,
        },
      ],
      now,
      nged,
    );
    expect(text).toContain(
      "\nCharge your phone, have torches and spare batteries, and keep the fridge and freezer closed during the cut.\n\n🤝 <b>Priority Services Register</b>: over State Pension age,",
    );
    expect(text).toContain("\n\nUpdates: call <b>105</b> (free).");
  });

  it("mentions compensation only for faults that have lasted 12 hours", () => {
    const update = (hours: number) =>
      powerMessage(
        to,
        [
          {
            kind: "etr",
            etr: null,
            was: null,
            since: new Date(now.getTime() - hours * 3_600_000),
          },
        ],
        now,
        nged,
      );
    expect(update(11)).not.toContain("💷");
    expect(update(12)).toContain(powerCompensation());
    const plannedBack = powerMessage(
      to,
      [
        {
          kind: "restored",
          planned: true,
          since: new Date(now.getTime() - 20 * 3_600_000),
        },
      ],
      now,
      nged,
    );
    expect(plannedBack).not.toContain("💷");
  });
});

describe("help texts", () => {
  it("quotes the amounts from one place", () => {
    expect(plainText(powerCompensation())).toContain(
      `£${ENTITLEMENTS.powerCut.homeAfter12h} (homes), plus £${ENTITLEMENTS.powerCut.eachFurther12h}`,
    );
    expect(floodHelp()).toContain("up to £10,000 to protect your home");
  });

  it("shows the Cold Weather Payment only in its season", () => {
    expect(coldWeatherPayment("2026-10-31")).toBeNull();
    expect(plainText(coldWeatherPayment("2026-11-01")!)).toBe(
      "❄️ On certain benefits? You may get a £25 Cold Weather Payment (https://www.gov.uk/cold-weather-payment) for each 7 days of very cold weather (1 Nov 2026 – 31 Mar 2027). It's paid automatically. Not in Scotland.",
    );
    expect(coldWeatherPayment("2027-03-31")).not.toBeNull();
    expect(coldWeatherPayment("2027-04-01")).toBeNull();
  });
});
