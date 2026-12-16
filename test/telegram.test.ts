import { type Api, GrammyError } from "grammy";
import { describe, expect, it } from "vitest";
import { RecipientGoneError } from "../src/channels/channel.js";
import { splitOnLines, telegramChannel } from "../src/channels/telegram.js";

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

describe("telegramChannel", () => {
  /** A fake Bot API that records messages and fails on the given calls (1-based). */
  function fakeApi(failOn: number[], error: Error) {
    const sent: { text: string; markup: unknown }[] = [];
    let calls = 0;
    const api = {
      async sendMessage(
        _chat: string,
        text: string,
        other: { reply_markup?: unknown },
      ) {
        calls++;
        if (failOn.includes(calls)) throw error;
        sent.push({ text, markup: other.reply_markup });
      },
    };
    return { sent, channel: telegramChannel(api as unknown as Api) };
  }
  const long = `${"a".repeat(4000)}\n${"b".repeat(200)}`;

  it("puts buttons under the last part only", async () => {
    const { sent, channel } = fakeApi([], new Error("unused"));
    await channel.send("1", long, [
      [{ text: "What help can I get?", data: "help" }],
    ]);
    expect(sent.map((m) => m.markup === undefined)).toEqual([true, false]);
  });

  it("counts a message as sent once its first part arrived, so it is never repeated", async () => {
    const { sent, channel } = fakeApi([2], new Error("network down"));
    await expect(channel.send("1", long)).resolves.toBeUndefined();
    expect(sent).toHaveLength(1);
  });

  it("throws when nothing arrived, so the message is retried", async () => {
    const { channel } = fakeApi([1], new Error("network down"));
    await expect(channel.send("1", long)).rejects.toThrow("network down");
  });

  it("tells a blocked chat apart from other failures", async () => {
    const blocked = new GrammyError(
      "Forbidden",
      {
        ok: false,
        error_code: 403,
        description: "Forbidden: bot was blocked by the user",
      },
      "sendMessage",
      {},
    );
    const { channel } = fakeApi([1], blocked);
    await expect(channel.send("1", "hi")).rejects.toBeInstanceOf(
      RecipientGoneError,
    );
  });
});
