import { HELP_BUTTON_TEXT } from "../messages/advice.js";
import { HOME_BUTTON_TEXT } from "../messages/bot.js";
import type pg from "pg";
import {
  type Channel,
  type ChannelButton,
  RecipientGoneError,
} from "../channels/channel.js";

/** Under alerts: opens "What help can I get?" (handled in src/bot/logic.ts). */
export const HELP_BUTTON: ChannelButton[][] = [
  [{ text: HELP_BUTTON_TEXT, data: "help" }],
];

/** Under flood alerts for a postcode on the edge of a flood area: set the home's own spot. */
export function homeButton(subscriptionId: string): ChannelButton[][] {
  return [[{ text: HOME_BUTTON_TEXT, data: `home:${subscriptionId}` }]];
}

// Sends one message to one person. Never throws: one failure must not stop a round.

export type SendOutcome = "sent" | "failed";

/** What a message was about, for the weekly numbers (sent_messages). */
export type MessageKind =
  | "flood"
  | "weather"
  | "power_cut"
  | "air_quality"
  | "emergency_alert"
  | "cold_health"
  | "heat_health"
  | "check_in";

export async function sendTo(
  db: pg.ClientBase,
  channels: Record<string, Channel>,
  to: { channel: string; channel_user_id: string },
  kind: MessageKind,
  text: string,
  buttons?: ChannelButton[][],
): Promise<SendOutcome> {
  const channel = channels[to.channel];
  if (!channel) {
    console.warn(`No channel adapter for ${to.channel}; message held`);
    return "failed";
  }
  try {
    await channel.send(to.channel_user_id, text, buttons);
    const user = await db.query<{ is_maintainer: boolean }>(
      `UPDATE users SET last_pushed_at = now() WHERE channel = $1 AND channel_user_id = $2
       RETURNING is_maintainer`,
      [to.channel, to.channel_user_id],
    );
    // The maintainer's own alerts are tests, not use: left out of the numbers.
    if (!user.rows[0]?.is_maintainer)
      await db.query(
        "INSERT INTO sent_messages (kind, channel) VALUES ($1, $2)",
        [kind, to.channel],
      );
    return "sent";
  } catch (err) {
    if (err instanceof RecipientGoneError) {
      // They blocked us or left: stop sending to them until they come back.
      await db.query(
        "UPDATE users SET blocked_at = now() WHERE channel = $1 AND channel_user_id = $2",
        [to.channel, to.channel_user_id],
      );
    } else {
      console.warn(
        `Sending to ${to.channel} ${to.channel_user_id} failed; will retry`,
        err,
      );
    }
    return "failed";
  }
}
