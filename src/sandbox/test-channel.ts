import type { Channel, ChannelButton } from "../channels/channel.js";

// What scenarios send through: only to the maintainer, every message marked [TEST].

export const TEST_MARK = "[TEST]";

/**
 * Buttons under a test message would act on the working database when pressed (they carry
 * sandbox ids), so only "What help can I get?", which carries none, is kept.
 */
function safeButtons(
  buttons: ChannelButton[][] | undefined,
): ChannelButton[][] | undefined {
  const kept = (buttons ?? [])
    .map((row) => row.filter((b) => b.data === "help"))
    .filter((row) => row.length > 0);
  return kept.length > 0 ? kept : undefined;
}

export function testChannel(real: Channel, maintainerChat: string): Channel {
  const only = (to: string) => {
    if (to !== maintainerChat)
      throw new Error("A test message may only go to the maintainer.");
  };
  return {
    name: real.name,
    async send(to, text, buttons) {
      only(to);
      await real.send(to, `${TEST_MARK} ${text}`, safeButtons(buttons));
    },
    ...(real.sendImage
      ? {
          async sendImage(to: string, png: Buffer, caption: string) {
            only(to);
            await real.sendImage!(to, png, `${TEST_MARK} ${caption}`);
          },
        }
      : {}),
  };
}

/** For the steps before the one being shown: the code runs, nothing is sent. */
export const silentChannel: Channel = {
  name: "silent",
  async send() {},
  async sendImage() {},
};
