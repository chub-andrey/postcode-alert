import { describe, expect, it } from "vitest";
import { splitOnLines } from "../src/channels/telegram.js";

describe("splitOnLines", () => {
  it("keeps short text whole", () => {
    expect(splitOnLines("a\nb", 10)).toEqual(["a\nb"]);
  });

  it("splits only between lines", () => {
    expect(splitOnLines("aaaa\nbbbb\ncccc", 9)).toEqual(["aaaa\nbbbb", "cccc"]);
  });

  it("cuts a single over-long line as a last resort", () => {
    expect(splitOnLines("abcdefg", 3)).toEqual(["abc", "def", "g"]);
  });
});
