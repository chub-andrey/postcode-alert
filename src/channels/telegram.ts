import { type Api, GrammyError, InlineKeyboard, InputFile } from "grammy";
import { plainText } from "../messages/html.js";
import { type Channel, RecipientGoneError } from "./channel.js";

/** Telegram's limit for one message. Our texts are far shorter; this guards against surprises. */
export const MAX_MESSAGE_LENGTH = 4096;

/**
 * Sends Telegram HTML (src/messages/html.ts). Should Telegram ever reject the formatting, the
 * same message goes again as plain text, so a tag can never cost an alert. Connection drops,
 * 429 and 5xx are retried by the auto-retry plugin installed on the bot's Api.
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
          const extra = {
            link_preview_options: { is_disabled: true },
            ...(keyboard ? { reply_markup: keyboard } : {}),
          };
          await api
            .sendMessage(chatId, part, { ...extra, parse_mode: "HTML" })
            .catch((err: unknown) => {
              if (!isBadFormatting(err)) throw err;
              console.error(
                `Telegram rejected the formatting; sent as plain text`,
                err,
              );
              return api.sendMessage(chatId, plainText(part), extra);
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
        // A caption too long for Telegram goes as plain text, cut on a character.
        await api.sendPhoto(
          chatId,
          new InputFile(png, "map.png"),
          caption.length <= 1024
            ? { caption, parse_mode: "HTML" }
            : { caption: plainText(caption).slice(0, 1024) },
        );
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

/** 400 "can't parse entities": a tag Telegram does not accept. */
function isBadFormatting(err: unknown): boolean {
  return (
    err instanceof GrammyError &&
    err.error_code === 400 &&
    /can't parse entities/i.test(err.description)
  );
}

/** 403: blocked or deactivated. 400 "chat not found": never pressed Start (or chat deleted). */
function isGone(err: unknown): boolean {
  if (!(err instanceof GrammyError)) return false;
  return (
    err.error_code === 403 ||
    (err.error_code === 400 && /chat not found/i.test(err.description))
  );
}

/**
 * Splits on whole lines so nothing is cut mid-word; a single over-long line is cut as a last
 * resort. A quote cut in two is closed at the end of one part and opened again in the next,
 * so each part is whole HTML. Our other tags never span lines.
 */
export function splitOnLines(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const OPEN = "<blockquote>";
  const CLOSE = "</blockquote>";
  const room = text.includes(OPEN) ? OPEN.length + CLOSE.length : 0;
  return splitPlain(text, max - room).map((part, i, all) => {
    const before = all.slice(0, i).join("\n");
    const open = before.split(OPEN).length - 1 > before.split(CLOSE).length - 1;
    const withOpen = open ? OPEN + part : part;
    const closes =
      withOpen.split(OPEN).length - 1 > withOpen.split(CLOSE).length - 1;
    return closes ? withOpen + CLOSE : withOpen;
  });
}

function splitPlain(text: string, max: number): string[] {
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
