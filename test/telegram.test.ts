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

  it("closes a quote cut in two and opens it again, so each part is whole HTML", () => {
    const parts = splitOnLines(
      "<b>Title</b>\n<blockquote>line one\nline two\nline three\nline four</blockquote>\nend",
      60,
    );
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.split("<blockquote>").length).toBe(
        p.split("</blockquote>").length,
      );
      expect(p.length).toBeLessThanOrEqual(60);
    }
    expect(parts.join("\n").replace(/<\/?blockquote>/g, "")).toBe(
      "<b>Title</b>\nline one\nline two\nline three\nline four\nend",
    );
  });
});

describe("telegramChannel", () => {
  /** A fake Bot API that records messages and fails on the given calls (1-based). */
  function fakeApi(failOn: number[], error: Error) {
    const sent: { text: string; markup: unknown; mode?: string }[] = [];
    let calls = 0;
    const api = {
      async sendMessage(
        _chat: string,
        text: string,
        other: { reply_markup?: unknown; parse_mode?: string },
      ) {
        calls++;
        if (failOn.includes(calls)) throw error;
        sent.push({ text, markup: other.reply_markup, mode: other.parse_mode });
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

  it("sends HTML, and plain text if Telegram rejects the formatting", async () => {
    const ok = fakeApi([], new Error("unused"));
    await ok.channel.send("1", "<b>Flood Warning</b> &amp; more");
    expect(ok.sent).toEqual([
      {
        text: "<b>Flood Warning</b> &amp; more",
        markup: undefined,
        mode: "HTML",
      },
    ]);

    const bad = new GrammyError(
      "Bad Request",
      {
        ok: false,
        error_code: 400,
        description: "Bad Request: can't parse entities: unexpected end tag",
      },
      "sendMessage",
      {},
    );
    const { sent, channel } = fakeApi([1], bad);
    await channel.send(
      "1",
      '<b>Flood</b> &lt;3 <a href="https://x.uk/a?b=1&amp;c=2">map</a>',
    );
    expect(sent).toEqual([
      {
        text: "Flood <3 map (https://x.uk/a?b=1&c=2)",
        markup: undefined,
        mode: undefined,
      },
    ]);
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
