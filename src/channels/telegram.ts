import { type Api, GrammyError, InlineKeyboard, InputFile } from "grammy";
import { type Channel, RecipientGoneError } from "./channel.js";

/** Telegram's limit for one message. Our texts are far shorter; this guards against surprises. */
export const MAX_MESSAGE_LENGTH = 4096;

/**
 * Sends plain text (no parse mode, so no tag can break). Connection drops, 429 and 5xx are
 * retried by the auto-retry plugin installed on the bot's Api.
 */
export function telegramChannel(api: Api): Channel {
  return {
    name: "telegram",
    async send(chatId, text, buttons) {
      const parts = splitOnLines(text, MAX_MESSAGE_LENGTH);
      for (const [i, part] of parts.entries()) {
        // Buttons go under the last part, where the message ends.
        const keyboard =
          buttons && i === parts.length - 1
            ? InlineKeyboard.from(
                buttons.map((row) =>
                  row.map((b) => InlineKeyboard.text(b.text, b.data)),
                ),
              )
            : undefined;
        try {
          await api.sendMessage(chatId, part, {
            link_preview_options: { is_disabled: true },
            ...(keyboard ? { reply_markup: keyboard } : {}),
          });
        } catch (err) {
          // Part of the message already arrived: sending it all again next round would
          // repeat that part, so the message counts as sent and the rest is only logged.
          if (i > 0) {
            console.error(
              `Telegram chat ${chatId}: part ${i + 1} of ${parts.length} not sent`,
              err,
            );
            return;
          }
          if (isGone(err))
            throw new RecipientGoneError(`Telegram chat ${chatId} is gone`, {
              cause: err,
            });
          throw err;
        }
      }
    },
    async sendImage(chatId, png, caption) {
      // A Buffer, not a stream: safe to send again if the upload is retried.
      try {
        await api.sendPhoto(chatId, new InputFile(png, "map.png"), {
          caption: caption.slice(0, 1024),
        });
      } catch (err) {
        if (isGone(err))
          throw new RecipientGoneError(`Telegram chat ${chatId} is gone`, {
            cause: err,
          });
        throw err;
      }
    },
  };
}

/** 403: blocked or deactivated. 400 "chat not found": never pressed Start (or chat deleted). */
function isGone(err: unknown): boolean {
  if (!(err instanceof GrammyError)) return false;
  return (
    err.error_code === 403 ||
    (err.error_code === 400 && /chat not found/i.test(err.description))
  );
}

/** Splits on whole lines so nothing is cut mid-word; a single over-long line is cut as a last resort. */
export function splitOnLines(text: string, max: number): string[] {
  const parts: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    const pieces =
      line.length > max
        ? line.match(new RegExp(`[^]{1,${max}}`, "g"))!
        : [line];
    for (const piece of pieces) {
      const next = current === "" ? piece : `${current}\n${piece}`;
      if (next.length > max) {
        parts.push(current);
        current = piece;
      } else {
        current = next;
      }
    }
  }
  if (current !== "") parts.push(current);
  return parts;
}
