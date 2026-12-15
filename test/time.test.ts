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
});
