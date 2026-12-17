import { plainText } from "../messages/html.js";
import type { Channel } from "./channel.js";

/** Prints messages instead of sending them: for trying the core before a real channel exists. */
export function consoleChannel(
  print: (line: string) => void = console.log,
): Channel {
  return {
    name: "console",
    async send(channelUserId, text) {
      print(`── to ${channelUserId} ──\n${plainText(text)}\n`);
    },
  };
}
