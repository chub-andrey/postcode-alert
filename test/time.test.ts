import { describe, expect, it } from "vitest";
import { parseUkLocalTime } from "../src/time.js";

describe("parseUkLocalTime", () => {
  it("reads winter times as GMT", () => {
    expect(parseUkLocalTime("2026-12-15T16:06:22").toISOString()).toBe(
      "2026-12-15T16:06:22.000Z",
    );
  });

  it("reads summer times as BST, one hour ahead of UTC", () => {
    expect(parseUkLocalTime("2026-10-02T15:52:32").toISOString()).toBe(
      "2026-10-02T14:52:32.000Z",
    );
  });

  it("rejects text with an offset or in another format", () => {
    expect(() => parseUkLocalTime("2026-10-02T15:52:32Z")).toThrow();
    expect(() => parseUkLocalTime("02/10/2026 15:52")).toThrow();
  });

  it.each([
    ["2026-10-02T15:52", "2026-10-02T14:52:00.000Z"], // no seconds
    ["2026-10-02T15:52:32.5", "2026-10-02T14:52:32.500Z"], // fractions
    ["2026-12-31T23:59:59", "2026-12-31T23:59:59.000Z"], // new year's eve
    ["2026-06-30T23:30:00", "2026-06-30T22:30:00.000Z"], // the UTC day before
    // Clocks go forward at 01:00 GMT on 28 March 2027.
    ["2027-03-28T00:59:00", "2027-03-28T00:59:00.000Z"],
    ["2027-03-28T02:00:00", "2027-03-28T01:00:00.000Z"],
    // Clocks go back at 02:00 BST on 25 October 2026; 01:00–01:59 happens twice.
    ["2026-10-25T00:30:00", "2026-10-24T23:30:00.000Z"],
    ["2026-10-25T01:30:00", "2026-10-25T01:30:00.000Z"], // read as the second, GMT
    ["2026-10-25T02:00:00", "2026-10-25T02:00:00.000Z"],
  ])("reads %s as %s", (local, utc) => {
    expect(parseUkLocalTime(local).toISOString()).toBe(utc);
  });

  it.each([
    "2026-10-02T15:52:32+01:00",
    " 2026-10-02T15:52:32",
    "2026-10-02",
    "",
    "2026-13-02T15:52:32",
  ])("rejects %j", (text) => {
    expect(() => parseUkLocalTime(text)).toThrow();
  });
});
