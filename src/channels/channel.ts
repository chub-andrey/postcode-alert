// A way to reach a person. Telegram, push and WhatsApp implement this; core never
// depends on a specific one.
export interface Channel {
  readonly name: string;
  /** Sends one message. Throws if it was not delivered, so it is retried later. */
  send(channelUserId: string, text: string): Promise<void>;
}
