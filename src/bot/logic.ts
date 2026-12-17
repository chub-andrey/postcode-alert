import {
  isFirstPostcode,
  peopleCount,
  recordActivity,
  type UserAction,
} from "../activity.js";
import type pg from "pg";
import {
  checkFloodRelevance,
  floodAreaNamesNear,
  floodPointInside,
  floodPointMetres,
  shouldAskForHome,
} from "../flood-relevance.js";
import {
  LONG_TERM_RISK,
  PREPARE,
  postcodeButton,
  text,
} from "../messages/bot.js";
import { b, quote } from "../messages/html.js";
import { airCardLine } from "../messages/air.js";
import { radioLine } from "../messages/radio.js";
import { FLOOD_RE, FLOOD_SIGN_UP, helpMessage } from "../messages/advice.js";
import { HELP_BUTTON } from "../notify/send.js";
import { floodHistoryLine } from "../messages/history.js";
import { floodHistoryFor } from "../history/flood-history.js";
import { statusMessage } from "../messages/status.js";
import { radioForSubscription } from "../radio/subscription-radio.js";
import { postcodeStatus } from "../status.js";
import { checkHomeRisk } from "../home-risk.js";
import {
  floodAreaCardMap,
  type MapImage,
  statusMaps,
} from "../map/status-maps.js";
import type { TileSource } from "../map/render.js";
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
  /** A keyboard under the text box: a button that sends the location, or remove it. */
  keyboard?: "location" | "remove";
  /** Pictures sent after the text, e.g. maps of what is going on at a postcode. */
  images?: MapImage[];
}

export interface CallbackResult {
  /** Replaces the message that had the buttons; null leaves it as it is. */
  edit: string | null;
  /** A new message to send after handling the press. */
  reply?: Reply;
  /** Pictures sent after the edit or reply. */
  images?: MapImage[];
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

/** Chats asked for their home's spot, with the subscription it is for. Outlives one update. */
export type PendingHomes = Map<string, string>;

/** A home spot further than this from its postcode is a mistake, not the house. */
export const HOME_MAX_METRES = 2_000;

interface Deps {
  /** The current time; tests pin it. */
  now?: () => Date;
  /** Shared across updates; each update gets a new BotLogic. */
  pending?: PendingPostcodes;
  pendingHomes?: PendingHomes;
  lookup?: (input: string) => Promise<PostcodeLookup>;
  fetchFn?: Fetch;
  /** Map tiles for /status maps; without them, /status is text only. */
  tiles?: TileSource;
  /** The maintainer's chat: never announced as a new user. */
  maintainerChat?: string;
}

/** A new person added their first postcode: what the maintainer is told (nothing personal). */
export interface NewUser {
  country: string | null;
  /** People receiving alerts now, not counting the maintainer. */
  people: number;
}

/** What a text message did. */
export interface TextResult {
  reply: Reply;
  added: boolean;
  newUser?: NewUser;
}

const CHANNEL = "telegram";

/** Quiet hours offered by /quiet (UK time). */
export const QUIET_PRESETS = [
  ["22:00", "07:00"],
  ["23:00", "07:00"],
  ["21:00", "08:00"],
] as const;

export class BotLogic {
  /** In memory: fine for a test bot (a restart forgets a half-added postcode). */
  private readonly pending: PendingPostcodes;
  private readonly pendingHomes: PendingHomes;
  private readonly lookup: (input: string) => Promise<PostcodeLookup>;
  private readonly fetchFn: Fetch;
  private readonly now: () => Date;
  private readonly tiles: TileSource | undefined;
  private readonly maintainerChat: string | undefined;

  constructor(
    private readonly db: pg.ClientBase,
    deps: Deps = {},
  ) {
    this.pending = deps.pending ?? new Map();
    this.pendingHomes = deps.pendingHomes ?? new Map();
    this.now = deps.now ?? (() => new Date());
    this.lookup = deps.lookup ?? ((input) => lookupPostcode(input));
    this.fetchFn = deps.fetchFn ?? fetch;
    this.tiles = deps.tiles;
    this.maintainerChat = deps.maintainerChat;
  }

  async start(chatId: string): Promise<Reply> {
    await findOrCreateUser(this.db, CHANNEL, chatId);
    this.pending.delete(chatId);
    this.pendingHomes.delete(chatId);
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
    const wasHome = this.pendingHomes.delete(chatId);
    return wasHome
      ? { text: text.cancelled, keyboard: "remove" }
      : { text: text.cancelled };
  }

  /** /home: which postcode the home's spot is for (at once if there is only one). */
  async home(chatId: string): Promise<Reply> {
    const subs = await this.subscriptionsOf(chatId);
    if (subs.length === 0) return { text: text.noPostcodes };
    if (subs.length === 1) return this.askHome(chatId, subs[0]!.id);
    return {
      text: text.homePick,
      buttons: subs.map((s) => [
        { text: postcodeButton(s.label, s.postcode), data: `home:${s.id}` },
      ]),
    };
  }

  private async askHome(
    chatId: string,
    subscriptionId: string,
  ): Promise<Reply> {
    const sub = await this.ownSubscription(chatId, subscriptionId);
    if (!sub) return { text: text.alreadyGone };
    this.pending.delete(chatId);
    this.pendingHomes.set(chatId, sub.id);
    return {
      text: text.homeAsk(sub.label, sub.postcode),
      keyboard: "location",
    };
  }

  /** A location sent in the chat: the home's spot, if we asked for one. */
  async location(
    chatId: string,
    latitude: number,
    longitude: number,
  ): Promise<{ reply: Reply; changed: boolean }> {
    const subscriptionId = this.pendingHomes.get(chatId);
    if (!subscriptionId)
      return { reply: { text: text.homeNotAsked }, changed: false };
    const userId = await this.userId(chatId);
    const found = await this.db.query<{
      label: string;
      postcode: string;
      metres: number;
    }>(
      `SELECT label, postcode,
              ST_Distance(location, ST_MakePoint($3, $4)::geography) AS metres
       FROM subscriptions WHERE id = $1 AND user_id = $2`,
      [subscriptionId, userId, longitude, latitude],
    );
    const sub = found.rows[0];
    if (!sub) {
      this.pendingHomes.delete(chatId);
      return {
        reply: { text: text.alreadyGone, keyboard: "remove" },
        changed: false,
      };
    }
    if (sub.metres > HOME_MAX_METRES) {
      return {
        reply: {
          text: text.homeTooFar(sub.postcode, (sub.metres / 1000).toFixed(1)),
        },
        changed: false,
      };
    }
    await this.db.query(
      `UPDATE subscriptions
       SET home_location = ST_MakePoint($2, $3)::geography, home_set_at = $4
       WHERE id = $1`,
      [subscriptionId, longitude, latitude, this.now()],
    );
    this.pendingHomes.delete(chatId);
    const flood = await checkFloodRelevance(
      this.db,
      subscriptionId,
      this.fetchFn,
    );
    // Official maps for the spot; if they do not answer, it is tried again in the background.
    const risk = await checkHomeRisk(
      this.db,
      subscriptionId,
      this.fetchFn,
      this.now(),
    );
    return {
      reply: {
        text: text.homeSaved(
          sub.label,
          sub.postcode,
          flood,
          risk,
          flood === "in_warning_area" || flood === "in_alert_area"
            ? await floodPointInside(
                this.db,
                subscriptionId,
                flood === "in_warning_area" ? "warning" : "alert",
              )
            : true,
        ),
        keyboard: "remove",
      },
      changed: true,
    };
  }

  /** Any plain text: a label if we asked for one, otherwise a postcode. */
  async text(chatId: string, message: string): Promise<TextResult> {
    if (this.pendingHomes.has(chatId))
      return { reply: { text: text.homeWaiting }, added: false };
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
  ): Promise<TextResult> {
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
        await this.active(chatId, user.id, "postcode_added");
        const newUser =
          chatId !== this.maintainerChat &&
          (await isFirstPostcode(this.db, user.id, this.now()))
            ? {
                country: found.country,
                people: await peopleCount(this.db),
              }
            : undefined;
        const flood = await checkFloodRelevance(
          this.db,
          result.subscription.id,
          this.fetchFn,
        );
        const kind =
          flood === "in_warning_area"
            ? "warning"
            : flood === "in_alert_area"
              ? "alert"
              : null;
        const areas = kind
          ? await floodAreaNamesNear(this.db, result.subscription.id, kind)
          : [];
        const metres = kind
          ? ((await floodPointMetres(this.db, result.subscription.id, kind)) ??
            0)
          : 0;
        // In or near a flood area: a close-up map shows where its edge is.
        const map =
          kind && this.tiles
            ? await floodAreaCardMap(
                this.db,
                result.subscription.id,
                kind,
                this.tiles,
              )
            : null;
        const { label: saved, postcode } = result.subscription;
        // Only on the edge of a flood area can the home's own spot change anything.
        const askHome = await shouldAskForHome(this.db, result.subscription.id);
        return {
          reply: {
            text: [
              text.added(
                saved,
                postcode,
                flood,
                areas,
                await activeFloodsFor(this.db, result.subscription.id),
                metres,
              ),
              airCardLine(
                await airQualityFor(
                  this.db,
                  result.subscription.id,
                  this.now(),
                ),
              ),
              askHome ? text.homeOffer : null,
              worthDoing([
                // Official flood warnings too, and insurance where homes can flood.
                ...(flood === "in_warning_area" || flood === "in_alert_area"
                  ? [FLOOD_SIGN_UP, LONG_TERM_RISK, PREPARE]
                  : []),
                ...(flood === "in_warning_area" ? [FLOOD_RE] : []),
                floodHistoryLine(
                  await floodHistoryFor(this.db, result.subscription.id, flood),
                ),
                radioLine(
                  await radioForSubscription(this.db, result.subscription.id),
                ),
              ]),
            ]
              .filter((part) => part !== null)
              .join("\n\n"),
            buttons: askHome
              ? [
                  ...HELP_BUTTON,
                  [
                    {
                      text: text.homeSet,
                      data: `home:${result.subscription.id}`,
                    },
                    {
                      text: text.homeSkip,
                      data: `home-skip:${result.subscription.id}`,
                    },
                  ],
                ]
              : HELP_BUTTON,
            ...(map ? { images: [map] } : {}),
          },
          added: true,
          ...(newUser ? { newUser } : {}),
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
        await Promise.all(
          subs.map(async (s) => ({
            label: s.label,
            postcode: s.postcode,
            flood: s.floodStatus,
            inside:
              s.floodStatus === "in_warning_area" ||
              s.floodStatus === "in_alert_area"
                ? await floodPointInside(
                    this.db,
                    s.id,
                    s.floodStatus === "in_warning_area" ? "warning" : "alert",
                  )
                : true,
          })),
        ),
      ),
    };
  }

  async remove(chatId: string): Promise<Reply> {
    const subs = await this.subscriptionsOf(chatId);
    if (subs.length === 0) return { text: text.noPostcodes };
    return {
      text: text.removePick,
      buttons: subs.map((s) => [
        { text: postcodeButton(s.label, s.postcode), data: `rm:${s.id}` },
      ]),
    };
  }

  /** Quiet hours: what they are now, and buttons to change them. */
  async quiet(chatId: string): Promise<Reply> {
    const userId = await this.userId(chatId);
    if (!userId) return { text: text.noPostcodes };
    const r = await this.db.query<{ start: string | null; end: string | null }>(
      `SELECT to_char(quiet_hours_start, 'HH24:MI') AS start,
              to_char(quiet_hours_end, 'HH24:MI') AS end FROM users WHERE id = $1`,
      [userId],
    );
    const { start, end } = r.rows[0]!;
    return {
      text: text.quiet(start, end),
      buttons: [
        QUIET_PRESETS.map(([from, to]) => ({
          text: `${from}–${to}`,
          data: `qh:${from}-${to}`,
        })),
        [{ text: text.quietOffButton, data: "qh:off" }],
      ],
    };
  }

  /** One postcode: its summary at once. Several: buttons to pick one. */
  async status(chatId: string): Promise<Reply> {
    const subs = await this.subscriptionsOf(chatId);
    if (subs.length === 0) return { text: text.noPostcodes };
    const userId = await this.userId(chatId);
    if (userId) await this.active(chatId, userId, "status");
    if (subs.length === 1)
      return {
        text: await this.statusText(chatId, subs[0]!.id),
        images: await this.statusMaps(subs[0]!.id),
      };
    return {
      text: text.statusPick,
      buttons: subs.map((s) => [
        { text: postcodeButton(s.label, s.postcode), data: `st:${s.id}` },
      ]),
    };
  }

  /** Maps only when something is going on at the postcode; none when all is quiet. */
  private async statusMaps(subscriptionId: string): Promise<MapImage[]> {
    return this.tiles
      ? statusMaps(this.db, subscriptionId, this.tiles, this.now())
      : [];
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
    if (st) {
      const own = await this.ownSubscription(chatId, st[1]!);
      if (userId) await this.active(chatId, userId, "status");
      return {
        edit: await this.statusText(chatId, st[1]!),
        ...(own ? { images: await this.statusMaps(own.id) } : {}),
        subscriptionsChanged: false,
      };
    }

    const rm = /^rm:(\d+)$/.exec(data);
    if (rm) {
      if (!userId)
        return { edit: text.alreadyGone, subscriptionsChanged: false };
      const deleted = await this.db.query<{ label: string; postcode: string }>(
        "DELETE FROM subscriptions WHERE id = $1 AND user_id = $2 RETURNING label, postcode",
        [rm[1], userId],
      );
      const row = deleted.rows[0];
      if (row) await this.active(chatId, userId, "postcode_removed");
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
    const qh = /^qh:(?:(off)|(\d\d:\d\d)-(\d\d:\d\d))$/.exec(data);
    if (qh) {
      if (!userId)
        return { edit: text.alreadyGone, subscriptionsChanged: false };
      const preset = QUIET_PRESETS.find(([f, t]) => f === qh[2] && t === qh[3]);
      if (!qh[1] && !preset) return none; // only the offered times
      await this.db.query(
        "UPDATE users SET quiet_hours_start = $2, quiet_hours_end = $3 WHERE id = $1",
        [userId, preset?.[0] ?? null, preset?.[1] ?? null],
      );
      return {
        edit: preset ? text.quietSet(preset[0], preset[1]) : text.quietOff,
        // Alerts held for quiet hours may be due now.
        subscriptionsChanged: true,
      };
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
    // Under the card and flood alerts: the message stays, the question comes as a new one.
    const home = /^home:(\d+)$/.exec(data);
    if (home)
      return {
        edit: null,
        reply: await this.askHome(chatId, home[1]!),
        subscriptionsChanged: false,
      };
    if (/^home-skip:\d+$/.test(data))
      return {
        edit: null,
        reply: { text: text.homeSkipped },
        subscriptionsChanged: false,
      };
    return none;
  }

  /** Notes that someone used the bot; the maintainer's own chat is never counted. */
  private async active(
    chatId: string,
    userId: string,
    action: UserAction,
  ): Promise<void> {
    if (chatId === this.maintainerChat) return;
    await recordActivity(this.db, userId, action, this.now());
  }

  private async userId(chatId: string): Promise<string | null> {
    const row = await this.db.query<{ id: string }>(
      "SELECT id FROM users WHERE channel = $1 AND channel_user_id = $2",
      [CHANNEL, chatId],
    );
    return row.rows[0]?.id ?? null;
  }

  private async ownSubscription(chatId: string, subscriptionId: string) {
    return (
      (await this.subscriptionsOf(chatId)).find(
        (s) => s.id === subscriptionId,
      ) ?? null
    );
  }

  private async subscriptionsOf(chatId: string) {
    const userId = await this.userId(chatId);
    return userId ? listSubscriptions(this.db, userId) : [];
  }
}

/** The useful extras on the postcode card, as one quote under the main lines. */
function worthDoing(lines: (string | null)[]): string | null {
  const kept = lines.filter((l): l is string => l !== null);
  return kept.length > 0 ? quote([b("Worth knowing"), ...kept]) : null;
}
