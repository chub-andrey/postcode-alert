import type pg from "pg";
import type { Channel, ChannelButton } from "../channels/channel.js";
import type { RoadSource } from "../ingest/osm-roads.js";
import type { TileSource } from "../map/render.js";
import { type CheckItem, CHECKLIST, SECTIONS } from "./checklist.js";
import { assertSandbox } from "./db.js";
import { runScenario, SCENARIOS } from "./scenarios.js";
import { testChannel } from "./test-channel.js";

// /test: the maintainer's checklist, shown and marked in Telegram. Marks and scenario data
// live in the sandbox database only.

export interface TesterReply {
  text: string;
  buttons?: ChannelButton[][];
  /** Ask Telegram to open a reply to this message (for a bug note). */
  forceReply?: boolean;
}

export interface TesterDeps {
  chat: string;
  /** The real Telegram channel: scenario messages go through it, marked [TEST]. */
  channel: Channel;
  tiles?: TileSource;
  roads?: RoadSource;
  /** Sends a card when a scenario has finished (it runs in the background). */
  post: (reply: TesterReply) => Promise<void>;
}

interface Mark {
  result: "ok" | "bug";
  note: string | null;
}

const NOTE_PROMPT = "📝 What's wrong with";
const ICON = { ok: "✅", bug: "❌", none: "▫️" } as const;

export class Tester {
  private running: string | null = null;

  constructor(
    private readonly pool: pg.Pool,
    private readonly deps: TesterDeps,
  ) {}

  private async withDb<T>(fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await assertSandbox(db);
      return await fn(db);
    } finally {
      db.release();
    }
  }

  private marks(): Promise<Map<string, Mark>> {
    return this.withDb(async (db) => {
      const r = await db.query<{ item: string } & Mark>(
        "SELECT item, result, note FROM test_checks",
      );
      return new Map(r.rows.map((m) => [m.item, m]));
    });
  }

  async menu(): Promise<TesterReply> {
    const marks = await this.marks();
    const done = CHECKLIST.filter((i) => marks.has(i.id));
    const bugs = done.filter((i) => marks.get(i.id)!.result === "bug").length;
    return {
      text: [
        `🧪 Test plan: ${done.length} of ${CHECKLIST.length} checked (✅ ${done.length - bugs}, ❌ ${bugs}).`,
        "",
        "▶️ items are played in a separate sandbox database: the source's answer is replaced, everything after it is the real code. Real users and the working database are never touched, and every test message starts with [TEST].",
        "Other items: do them in the bot as anyone would, then mark them.",
      ].join("\n"),
      buttons: [
        ...SECTIONS.map((section, n) => {
          const items = CHECKLIST.filter((i) => i.section === section);
          const checked = items.filter((i) => marks.has(i.id)).length;
          return [
            { text: `${section} ${checked}/${items.length}`, data: `t:s:${n}` },
          ];
        }),
        [{ text: "♻️ Clear all marks", data: "t:clear" }],
      ],
    };
  }

  private async section(n: number): Promise<TesterReply> {
    const section = SECTIONS[n];
    if (!section) return this.menu();
    const marks = await this.marks();
    const items = CHECKLIST.filter((i) => i.section === section);
    return {
      text: [
        `🧪 ${section}`,
        "",
        ...items.map(
          (i) =>
            `${ICON[marks.get(i.id)?.result ?? "none"]} ${i.scenario ? "▶️ " : ""}${i.title}`,
        ),
      ].join("\n"),
      buttons: [
        ...items.map((i) => [{ text: i.title, data: `t:i:${i.id}` }]),
        [{ text: "⬅️ All sections", data: "t:menu" }],
      ],
    };
  }

  private async card(item: CheckItem, header?: string): Promise<TesterReply> {
    const mark = (await this.marks()).get(item.id);
    const n = SECTIONS.indexOf(item.section);
    return {
      text: [
        ...(header ? [header, ""] : []),
        `🧪 ${item.section}: ${item.title}`,
        "",
        `${item.scenario ? "Look for" : "Do"}: ${item.check}`,
        "",
        mark
          ? `${ICON[mark.result]} Marked ${mark.result === "ok" ? "working" : "bug"}${mark.note ? `: ${mark.note}` : ""}`
          : "Not checked yet.",
      ].join("\n"),
      buttons: [
        ...(item.scenario
          ? [[{ text: "▶️ Play", data: `t:run:${item.id}` }]]
          : []),
        [
          { text: "✅ Works", data: `t:ok:${item.id}` },
          { text: "❌ Bug", data: `t:bug:${item.id}` },
        ],
        [{ text: "⬅️ Back", data: `t:s:${n}` }],
      ],
    };
  }

  private async mark(
    id: string,
    result: "ok" | "bug",
    note: string | null,
  ): Promise<void> {
    await this.withDb((db) =>
      db.query(
        `INSERT INTO test_checks (item, result, note, at) VALUES ($1, $2, $3, now())
         ON CONFLICT (item) DO UPDATE SET result = $2, note = $3, at = now()`,
        [id, result, note],
      ),
    );
  }

  /** A press on a /test button. Returns what replaces the card, and any new message. */
  async callback(
    data: string,
  ): Promise<{ edit?: TesterReply; reply?: TesterReply }> {
    if (data === "t:menu") return { edit: await this.menu() };
    if (data === "t:clear")
      return {
        edit: {
          text: "Clear every ✅ and ❌ and start the plan again?",
          buttons: [
            [
              { text: "Yes, clear", data: "t:clear!" },
              { text: "No", data: "t:menu" },
            ],
          ],
        },
      };
    if (data === "t:clear!") {
      await this.withDb((db) => db.query("TRUNCATE test_checks"));
      return { edit: await this.menu() };
    }
    const s = /^t:s:(\d+)$/.exec(data);
    if (s) return { edit: await this.section(Number(s[1])) };

    const m = /^t:(i|ok|bug|run):([a-z0-9_]+)$/.exec(data);
    const item = m && CHECKLIST.find((i) => i.id === m[2]);
    if (!m || !item) return {}; // a stale button: nothing to do
    switch (m[1]) {
      case "i":
        return { edit: await this.card(item) };
      case "ok":
        await this.mark(item.id, "ok", null);
        return { edit: await this.card(item) };
      case "bug":
        await this.mark(item.id, "bug", null);
        return {
          edit: await this.card(item),
          reply: {
            text: `${NOTE_PROMPT} “${item.title}” [${item.id}]? Reply to this message in a few words (optional).`,
            forceReply: true,
          },
        };
      default:
        return { edit: this.play(item) };
    }
  }

  /** Starts a scenario in the background; its card comes back when it is done. */
  private play(item: CheckItem): TesterReply {
    if (this.running)
      return {
        text: `⏳ Still playing “${this.running}”. Try again in a moment.`,
        buttons: [[{ text: "⬅️ Back", data: `t:i:${item.id}` }]],
      };
    const scenario = SCENARIOS.find((s) => s.id === item.scenario);
    if (!scenario) return { text: `No scenario called ${item.scenario}.` };
    this.running = item.title;
    void (async () => {
      let header: string;
      try {
        const r = await this.withDb((db) =>
          runScenario(db, scenario, {
            chat: this.deps.chat,
            channel: testChannel(this.deps.channel, this.deps.chat),
            tiles: this.deps.tiles,
            roads: this.deps.roads,
          }),
        );
        header = `▶️ Played “${item.title}”: ${r.sent} sent, ${r.held} held for quiet hours${r.failed ? `, ${r.failed} failed` : ""}. Did it look right?`;
      } catch (err) {
        header = `⚠️ “${item.title}” could not be played: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        this.running = null;
      }
      await this.deps
        .post(await this.card(item, header))
        .catch((err) => console.warn("Could not send the test card:", err));
    })();
    return {
      text: `▶️ Playing “${item.title}” in the sandbox… The [TEST] messages come first, then this card again.`,
    };
  }

  /** A reply to the bug-note prompt; null if the text is not one. */
  async note(promptText: string, text: string): Promise<TesterReply | null> {
    if (!promptText.startsWith(NOTE_PROMPT)) return null;
    const id = /\[([a-z0-9_]+)\]/.exec(promptText)?.[1];
    const item = CHECKLIST.find((i) => i.id === id);
    if (!item) return null;
    await this.mark(item.id, "bug", text.trim().slice(0, 500));
    return this.card(item, "📝 Note saved.");
  }
}
