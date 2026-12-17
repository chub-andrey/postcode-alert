// A way to reach a person. Telegram, push and WhatsApp implement this; core never
// depends on a specific one.
export interface Channel {
  readonly name: string;
  /**
   * Sends one message, with optional buttons under it. Throws if it was not delivered, so it
   * is retried later. A channel without buttons ignores them.
   */
  send(
    channelUserId: string,
    text: string,
    buttons?: ChannelButton[][],
  ): Promise<void>;
  /** Sends a picture (PNG) with a short caption, if the channel can. Throws if not delivered. */
  sendImage?(
    channelUserId: string,
    png: Buffer,
    caption: string,
  ): Promise<void>;
}

/** A button under a message; pressing it sends `data` back to the bot. */
export interface ChannelButton {
  text: string;
  data: string;
}

/** Thrown by a channel when this person can no longer be reached (blocked us, left). */
export class RecipientGoneError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RecipientGoneError";
  }
}
