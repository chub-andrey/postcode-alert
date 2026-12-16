import type pg from "pg";
import { checkFloodRelevance, floodAreaNamesNear } from "../flood-relevance.js";
import { text } from "../messages/bot.js";
import { airCardLine } from "../messages/air.js";
import { radioLine } from "../messages/radio.js";
import { FLOOD_RE, FLOOD_SIGN_UP, helpMessage } from "../messages/advice.js";
import { HELP_BUTTON } from "../notify/send.js";
import { floodHistoryLine } from "../messages/history.js";
import { floodHistoryFor } from "../history/flood-history.js";
import { statusMessage } from "../messages/status.js";
import { radioForSubscription } from "../radio/subscription-radio.js";
import { postcodeStatus } from "../status.js";
import { airQualityFor } from "../notify/air-quality.js";
import { activeFloodsFor } from "../notify/flood.js";
import { lookupPostcode, type PostcodeLookup } from "../postcodes-io.js";
import {
  addSubscription,
  deleteUser,
  findOrCreateUser,
  listSubscriptions,
} from "../subscriptions.js";
import { recordFailure, recordSuccess } from "../ingest/feed-health.js";
import { SOURCE as POSTCODES_SOURCE } from "../postcodes-io.js";

// The bot's conversation, independent of Telegram: takes what the person did, returns what
// to say. The Telegram layer (telegram-bot.ts) only translates updates and replies.

export interface Button {
  text: string;
  data: string;
}

export interface Reply {
  text: string;
  buttons?: Button[][];
}

export interface CallbackResult {
  /** Replaces the message that had the buttons; null leaves it as it is. */
  edit: string | null;
  /** A new message to send after handling the press. */
  reply?: Reply;
  /** Something changed that may make messages due (e.g. a new postcode). */
  subscriptionsChanged: boolean;
}

type Fetch = typeof fetch;

const ukDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" });

/** Chats that sent a postcode and now owe us a name for it. Outlives one update. */
export type PendingPostcodes = Map<
  string,
  Extract<PostcodeLookup, { status: "found" }>
>;

interface Deps {
  /** The current time; tests pin it. */
  now?: () => Date;
  /** Shared across updates; each update gets a new BotLogic. */
  pending?: PendingPostcodes;
  lookup?: (input: string) => Promise<PostcodeLookup>;
  fetchFn?: Fetch;
}

const CHANNEL = "telegram";

export class BotLogic {
  /** In memory: fine for a test bot (a restart forgets a half-added postcode). */
  private readonly pending: PendingPostcodes;
  private readonly lookup: (input: string) => Promise<PostcodeLookup>;
  private readonly fetchFn: Fetch;
  private readonly now: () => Date;

  constructor(
    private readonly db: pg.ClientBase,
    deps: Deps = {},
  ) {
    this.pending = deps.pending ?? new Map();
    this.now = deps.now ?? (() => new Date());
    this.lookup = deps.lookup ?? ((input) => lookupPostcode(input));
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  async start(chatId: string): Promise<Reply> {
    await findOrCreateUser(this.db, CHANNEL, chatId);
    this.pending.delete(chatId);
    return { text: text.welcome };
  }

  help(): Reply {
    return { text: text.help };
  }

  /** "What help can I get?", for this person's postcodes (all of it if they have none). */
  async support(chatId: string): Promise<Reply> {
    const subs = await this.subscriptionsOf(chatId);
    const any = subs.length === 0;
    return {
      text: helpMessage({
        england: any || subs.some((s) => s.country === "England"),
        floodWarningArea: subs.some((s) => s.floodStatus === "in_warning_area"),
        // Cold Weather Payment: England and Wales (Northern Ireland is left out by greatBritain).
        outsideScotland:
          any ||
          subs.some((s) => s.country === "England" || s.country === "Wales"),
        greatBritain: any || subs.some((s) => s.country !== "Northern Ireland"),
        northernIreland: subs.some((s) => s.country === "Northern Ireland"),
        today: ukDay.format(this.now()),
      }),
    };
  }

  cancel(chatId: string): Reply {
    this.pending.delete(chatId);
    return { text: text.cancelled };
  }

  /** Any plain text: a label if we asked for one, otherwise a postcode. */
  async text(
    chatId: string,
    message: string,
  ): Promise<{ reply: Reply; added: boolean }> {
    const found = this.pending.get(chatId);
    if (found) return this.label(chatId, found, message);

    let result: PostcodeLookup;
    try {
      result = await this.lookup(message);
    } catch (err) {
      await recordFailure(this.db, POSTCODES_SOURCE, err);
      return { reply: { text: text.lookupFailed }, added: false };
    }
    // "invalid" is decided before any request: it says nothing about postcodes.io.
    if (result.status !== "invalid")
      await recordSuccess(this.db, POSTCODES_SOURCE);
    switch (result.status) {
      case "invalid":
        return { reply: { text: text.invalidPostcode }, added: false };
      case "not_found":
        return {
          reply: { text: text.notFound(result.postcode) },
          added: false,
        };
      case "terminated":
        return {
          reply: { text: text.terminated(result.postcode) },
          added: false,
        };
      case "no_location":
        return {
          reply: { text: text.noLocation(result.postcode) },
          added: false,
        };
      case "found":
        this.pending.set(chatId, result);
        return {
          reply: { text: text.askLabel(result.postcode) },
          added: false,
        };
    }
  }

  private async label(
    chatId: string,
    found: Extract<PostcodeLookup, { status: "found" }>,
    label: string,
  ): Promise<{ reply: Reply; added: boolean }> {
    const user = await findOrCreateUser(this.db, CHANNEL, chatId);
    // The postcode was looked up already; reuse that answer.
    const result = await addSubscription(
      this.db,
      user.id,
      found.postcode,
      label,
      async () => found,
    );
    switch (result.status) {
      case "bad_label":
        return { reply: { text: text.badLabel }, added: false };
      case "duplicate_label":
        return {
          reply: { text: text.duplicateLabel(label.trim()) },
          added: false,
        };
      case "duplicate_postcode":
        this.pending.delete(chatId);
        return {
          reply: { text: text.duplicatePostcode(found.postcode) },
          added: false,
        };
      case "limit_reached":
        this.pending.delete(chatId);
        return { reply: { text: text.limitReached }, added: false };
      case "added": {
        this.pending.delete(chatId);
        const flood = await checkFloodRelevance(
          this.db,
          result.subscription.id,
          this.fetchFn,
        );
        const areas =
          flood === "in_warning_area" || flood === "in_alert_area"
            ? await floodAreaNamesNear(
                this.db,
                result.subscription.id,
                flood === "in_warning_area" ? "warning" : "alert",
              )
            : [];
        const { label: saved, postcode } = result.subscription;
        return {
          reply: {
            text: [
              text.added(
                saved,
                postcode,
                flood,
                areas,
                await activeFloodsFor(this.db, result.subscription.id),
              ),
              floodHistoryLine(
                await floodHistoryFor(this.db, result.subscription.id, flood),
              ),
              // Official flood warnings too, and insurance where homes can flood.
              flood === "in_warning_area" || flood === "in_alert_area"
                ? [
                    FLOOD_SIGN_UP,
                    ...(flood === "in_warning_area" ? [FLOOD_RE] : []),
                  ].join("\n\n")
                : null,
              airCardLine(
                await airQualityFor(
                  this.db,
                  result.subscription.id,
                  this.now(),
                ),
              ),
              radioLine(
                await radioForSubscription(this.db, result.subscription.id),
              ),
            ]
              .filter((part) => part !== null)
              .join("\n\n"),
            buttons: HELP_BUTTON,
          },
          added: true,
        };
      }
      default:
        // Lookup statuses cannot happen here: the postcode was found a moment ago.
        this.pending.delete(chatId);
        return { reply: { text: text.lookupFailed }, added: false };
    }
  }

  async list(chatId: string): Promise<Reply> {
    const subs = await this.subscriptionsOf(chatId);
    if (subs.length === 0) return { text: text.noPostcodes };
    return {
      text: text.list(
        subs.map((s) => ({
          label: s.label,
          postcode: s.postcode,
          flood: s.floodStatus,
        })),
      ),
    };
  }

  async remove(chatId: string): Promise<Reply> {
    const subs = await this.subscriptionsOf(chatId);
    if (subs.length === 0) return { text: text.noPostcodes };
    return {
      text: text.removePick,
      buttons: subs.map((s) => [
        { text: `${s.label} — ${s.postcode}`, data: `rm:${s.id}` },
      ]),
    };
  }

  /** One postcode: its summary at once. Several: buttons to pick one. */
  async status(chatId: string): Promise<Reply> {
    const subs = await this.subscriptionsOf(chatId);
    if (subs.length === 0) return { text: text.noPostcodes };
    if (subs.length === 1)
      return { text: await this.statusText(chatId, subs[0]!.id) };
    return {
      text: text.statusPick,
      buttons: subs.map((s) => [
        { text: `${s.label} — ${s.postcode}`, data: `st:${s.id}` },
      ]),
    };
  }

  private async statusText(
    chatId: string,
    subscriptionId: string,
  ): Promise<string> {
    const userId = await this.userId(chatId);
    const now = this.now();
    const status = userId
      ? await postcodeStatus(this.db, subscriptionId, userId, now)
      : null;
    return status ? statusMessage(status, now) : text.alreadyGone;
  }

  delete(): Reply {
    return {
      text: text.deleteConfirm,
      buttons: [
        [
          { text: text.deleteYes, data: "del:yes" },
          { text: text.deleteNo, data: "del:no" },
        ],
      ],
    };
  }

  /** A button press. Unknown or stale presses change nothing. */
  async callback(chatId: string, data: string): Promise<CallbackResult> {
    const none: CallbackResult = { edit: null, subscriptionsChanged: false };
    const userId = await this.userId(chatId);

    const st = /^st:(\d+)$/.exec(data);
    if (st)
      return {
        edit: await this.statusText(chatId, st[1]!),
        subscriptionsChanged: false,
      };

    const rm = /^rm:(\d+)$/.exec(data);
    if (rm) {
      if (!userId)
        return { edit: text.alreadyGone, subscriptionsChanged: false };
      const deleted = await this.db.query<{ label: string; postcode: string }>(
        "DELETE FROM subscriptions WHERE id = $1 AND user_id = $2 RETURNING label, postcode",
        [rm[1], userId],
      );
      const row = deleted.rows[0];
      return row
        ? {
            edit: text.removed(row.label, row.postcode),
            subscriptionsChanged: true,
          }
        : { edit: text.alreadyGone, subscriptionsChanged: false };
    }
    if (data === "del:yes") {
      this.pending.delete(chatId);
      if (!userId)
        return { edit: text.nothingToDelete, subscriptionsChanged: false };
      await deleteUser(this.db, userId);
      return { edit: text.deleted, subscriptionsChanged: true };
    }
    if (data === "del:no")
      return { edit: text.cancelled, subscriptionsChanged: false };
    // Under alerts and the card: the alert stays, the help comes as a new message.
    if (data === "help")
      return {
        edit: null,
        reply: await this.support(chatId),
        subscriptionsChanged: false,
      };
    return none;
  }

  private async userId(chatId: string): Promise<string | null> {
    const row = await this.db.query<{ id: string }>(
      "SELECT id FROM users WHERE channel = $1 AND channel_user_id = $2",
      [CHANNEL, chatId],
    );
    return row.rows[0]?.id ?? null;
  }

  private async subscriptionsOf(chatId: string) {
    const userId = await this.userId(chatId);
    return userId ? listSubscriptions(this.db, userId) : [];
  }
}
