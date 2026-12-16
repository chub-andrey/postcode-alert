import type pg from "pg";
import { type Channel, RecipientGoneError } from "../channels/channel.js";

// Sends one message to one person. Never throws: one failure must not stop a round.

export type SendOutcome = "sent" | "failed";

export async function sendTo(
  db: pg.ClientBase,
  channels: Record<string, Channel>,
  to: { channel: string; channel_user_id: string },
  text: string,
): Promise<SendOutcome> {
  const channel = channels[to.channel];
  if (!channel) {
    console.warn(`No channel adapter for ${to.channel}; message held`);
    return "failed";
  }
  try {
    await channel.send(to.channel_user_id, text);
    await db.query(
      "UPDATE users SET last_pushed_at = now() WHERE channel = $1 AND channel_user_id = $2",
      [to.channel, to.channel_user_id],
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
