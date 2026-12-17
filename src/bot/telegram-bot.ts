import { autoRetry } from "@grammyjs/auto-retry";
import {
  Bot,
  type Context,
  GrammyError,
  InlineKeyboard,
  InputFile,
  Keyboard,
} from "grammy";
import { plainText } from "../messages/html.js";
import type { MapImage } from "../map/status-maps.js";
import type { TileSource } from "../map/render.js";
import type pg from "pg";
import {
  BOT_ABOUT,
  BOT_COMMANDS,
  BOT_DESCRIPTION,
  text,
} from "../messages/bot.js";
import type { Tester, TesterReply } from "../sandbox/tester.js";
import {
  BotLogic,
  type NewUser,
  type PendingHomes,
  type PendingPostcodes,
  type Reply,
} from "./logic.js";

// Translates Telegram updates into BotLogic calls and replies back. No decisions here.

export interface TelegramBotOptions {
  token: string;
  pool: pg.Pool;
  /** Called after something changed that may make alerts due (a postcode was added). */
  onSubscriptionsChanged: () => void;
  /** Called when handling an update failed (the person got no reply). */
  onError?: (err: unknown) => void;
  /** Map tiles for /status maps. */
  tiles?: TileSource;
  /** The maintainer's chat: only there does the hidden /stats command answer. */
  maintainerChat?: string;
  /** The week's numbers, as text, for /stats. */
  stats?: () => Promise<string>;
  /** /test: the maintainer's checklist, played in the sandbox. */
  tester?: Tester;
  /** Someone added their first postcode (never the maintainer). */
  onNewUser?: (user: NewUser) => void;
}

export function createTelegramBot(options: TelegramBotOptions): Bot {
  const bot = new Bot(options.token);
  // Retries 429 (flood control), 5xx and dropped connections; gives up on other 4xx.
  bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 60 }));

  const pending: PendingPostcodes = new Map();
  const pendingHomes: PendingHomes = new Map();

  /** Each update gets its own database connection, so transactions never interleave. */
  async function withLogic<T>(fn: (logic: BotLogic) => Promise<T>): Promise<T> {
    const client = await options.pool.connect();
    try {
      return await fn(
        new BotLogic(client, {
          pending,
          pendingHomes,
          tiles: options.tiles,
          maintainerChat: options.maintainerChat,
        }),
      );
    } finally {
      client.release();
    }
  }

  const chatOf = (ctx: Context) => String(ctx.chat!.id);

  // Private chats only: alerts are personal.
  bot.use(async (ctx, next) => {
    if (ctx.chat && ctx.chat.type !== "private") return;
    await next();
  });

  bot.command("start", async (ctx) =>
    send(ctx, await withLogic((l) => l.start(chatOf(ctx)))),
  );
  bot.command("help", async (ctx) =>
    send(ctx, await withLogic(async (l) => l.help())),
  );
  bot.command("cancel", async (ctx) =>
    send(ctx, await withLogic(async (l) => l.cancel(chatOf(ctx)))),
  );
  bot.command("list", async (ctx) =>
    send(ctx, await withLogic((l) => l.list(chatOf(ctx)))),
  );
  bot.command("remove", async (ctx) =>
    send(ctx, await withLogic((l) => l.remove(chatOf(ctx)))),
  );
  bot.command("support", async (ctx) =>
    send(ctx, await withLogic((l) => l.support(chatOf(ctx)))),
  );
  bot.command("home", async (ctx) =>
    send(ctx, await withLogic((l) => l.home(chatOf(ctx)))),
  );
  bot.command("quiet", async (ctx) =>
    send(ctx, await withLogic((l) => l.quiet(chatOf(ctx)))),
  );
  bot.command("status", async (ctx) =>
    send(ctx, await withLogic((l) => l.status(chatOf(ctx)))),
  );
  const isMaintainer = (ctx: Context) =>
    !!options.maintainerChat && options.maintainerChat === chatOf(ctx);

  // Hidden (not in the command menu): the maintainer's test plan. Anyone else gets /help.
  bot.command("test", async (ctx) => {
    if (options.tester && isMaintainer(ctx)) {
      await sendTester(ctx, await options.tester.menu());
      return;
    }
    await send(ctx, await withLogic(async (l) => l.help()));
  });

  // Hidden (not in the command menu): the maintainer's numbers. Anyone else gets /help.
  bot.command("stats", async (ctx) => {
    if (options.stats && options.maintainerChat === chatOf(ctx)) {
      await ctx.reply(await options.stats(), { parse_mode: "HTML" });
      return;
    }
    await send(ctx, await withLogic(async (l) => l.help()));
  });
  bot.command("delete", async (ctx) =>
    send(ctx, await withLogic(async (l) => l.delete())),
  );

  bot.on("message:text", async (ctx) => {
    if (ctx.message.text.startsWith("/")) {
      await send(ctx, await withLogic(async (l) => l.help()));
      return;
    }
    // A reply to the /test bug-note prompt is a note, not a postcode.
    const prompt = ctx.message.reply_to_message?.text;
    if (options.tester && isMaintainer(ctx) && prompt) {
      const card = await options.tester.note(prompt, ctx.message.text);
      if (card) {
        await sendTester(ctx, card);
        return;
      }
    }
    await ctx.replyWithChatAction("typing");
    const { reply, added, newUser } = await withLogic((l) =>
      l.text(chatOf(ctx), ctx.message.text),
    );
    await send(ctx, reply);
    if (added) options.onSubscriptionsChanged();
    if (newUser) options.onNewUser?.(newUser);
  });

  // "Send where I am now", or a pin moved by hand (📎 → Location).
  bot.on("message:location", async (ctx) => {
    const { latitude, longitude } = ctx.message.location;
    const { reply, changed } = await withLogic((l) =>
      l.location(chatOf(ctx), latitude, longitude),
    );
    await send(ctx, reply);
    if (changed) options.onSubscriptionsChanged();
  });

  bot.on("callback_query:data", async (ctx) => {
    // Always answer, or the button keeps spinning.
    await ctx.answerCallbackQuery();
    if (!ctx.chat) return;
    const data = ctx.callbackQuery.data;
    if (data.startsWith("t:")) {
      if (!options.tester || !isMaintainer(ctx)) return;
      const result = await options.tester.callback(data);
      if (result.edit)
        await ctx
          .editMessageText(result.edit.text, {
            link_preview_options: { is_disabled: true },
            ...(result.edit.buttons
              ? { reply_markup: keyboardOf(result.edit.buttons) }
              : {}),
          })
          .catch(() => {});
      if (result.reply) await sendTester(ctx, result.reply);
      return;
    }
    const result = await withLogic((l) =>
      l.callback(chatOf(ctx), ctx.callbackQuery.data),
    );
    // Replace the message so its buttons cannot be pressed again; a stale press changes nothing.
    if (result.edit !== null)
      await ctx
        .editMessageText(result.edit, { parse_mode: "HTML" })
        .catch(() => {});
    else
      await ctx
        .editMessageReplyMarkup({ reply_markup: undefined })
        .catch(() => {});
    if (result.reply) await send(ctx, result.reply);
    await sendImages(ctx, result.images);
    if (result.subscriptionsChanged) options.onSubscriptionsChanged();
  });

  bot.catch((err) => {
    console.error("Bot update failed:", err.error);
    options.onError?.(err.error);
  });
  return bot;
}

function keyboardOf(buttons: { text: string; data: string }[][]) {
  return InlineKeyboard.from(
    buttons.map((row) => row.map((b) => InlineKeyboard.text(b.text, b.data))),
  );
}

async function sendTester(ctx: Context, reply: TesterReply): Promise<void> {
  await ctx.reply(reply.text, {
    link_preview_options: { is_disabled: true },
    ...(reply.buttons
      ? { reply_markup: keyboardOf(reply.buttons) }
      : reply.forceReply
        ? { reply_markup: { force_reply: true as const } }
        : {}),
  });
}

async function send(ctx: Context, reply: Reply): Promise<void> {
  const keyboard = reply.buttons
    ? InlineKeyboard.from(
        reply.buttons.map((row) =>
          row.map((b) => InlineKeyboard.text(b.text, b.data)),
        ),
      )
    : reply.keyboard === "location"
      ? new Keyboard().requestLocation(text.homeSendNow).resized().oneTime()
      : reply.keyboard === "remove"
        ? { remove_keyboard: true as const }
        : undefined;
  const extra = {
    link_preview_options: { is_disabled: true },
    ...(keyboard ? { reply_markup: keyboard } : {}),
  };
  // Formatting Telegram would not accept must never cost the reply: send it plain then.
  await ctx
    .reply(reply.text, { ...extra, parse_mode: "HTML" })
    .catch((err: unknown) => {
      if (!(
        err instanceof GrammyError &&
        /can't parse entities/i.test(err.description)
      ))
        throw err;
      console.error("Reply formatting rejected; sent as plain text", err);
      return ctx.reply(plainText(reply.text), extra);
    });
  await sendImages(ctx, reply.images);
}

/** Pictures after the text. Extra: one that fails is logged, never an error for the person. */
async function sendImages(
  ctx: Context,
  images: MapImage[] = [],
): Promise<void> {
  for (const image of images) {
    await ctx
      .replyWithPhoto(
        new InputFile(image.png, "map.png"),
        image.caption.length <= 1024
          ? { caption: image.caption, parse_mode: "HTML" }
          : { caption: plainText(image.caption).slice(0, 1024) },
      )
      .catch((err: unknown) => console.warn("Map not sent:", err));
  }
}

/** Name, about, description and command menu. Safe to repeat on every start. */
export async function setUpProfile(bot: Bot): Promise<void> {
  await bot.api.setMyDescription(BOT_DESCRIPTION);
  await bot.api.setMyShortDescription(BOT_ABOUT);
  await bot.api.setMyCommands(BOT_COMMANDS);
}
