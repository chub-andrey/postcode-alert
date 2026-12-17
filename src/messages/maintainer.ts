// Messages to the maintainer (not to users): plain English, short, what to look at first.

import type { NewUser } from "../bot/logic.js";
import type { Metrics } from "../metrics.js";
import { b, esc } from "./html.js";
import { when } from "./power.js";

export function feedDownMessage(
  name: string,
  lastSuccess: Date | null,
  failures: number,
  error: string | null,
  now: Date,
): string {
  const worked = lastSuccess
    ? `last worked ${when(lastSuccess, now)}`
    : "no success since the bot started";
  return [
    b(
      failures > 0
        ? `⚠️ Feed down: ${esc(name)}`
        : `⚠️ Feed quiet: ${esc(name)}`,
    ),
    failures > 0
      ? `${failures} ${failures === 1 ? "failure" : "failures"} in a row · ${worked}`
      : `No poll has failed: it has not been polled since, or its polls hang · ${worked}`,
    ...(error ? [`<code>${esc(error)}</code>`] : []),
    "Users see “no data right now” for it in /status until it works again.",
  ].join("\n");
}

export function feedBackMessage(
  name: string,
  downSince: Date,
  now: Date,
): string {
  const minutes = Math.max(
    1,
    Math.round((now.getTime() - downSince.getTime()) / 60_000),
  );
  const length =
    minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
  return `${b(`✅ Feed working again: ${esc(name)}`)}\nReported down ${length} ago.`;
}

export function radioCheckMessage(changes: string[]): string {
  if (changes.length === 0) {
    return "📻 Monthly radio check: Ofcom's FM list has no changes for our BBC stations.";
  }
  const shown = changes.slice(0, 30);
  return [
    `📻 Monthly radio check: ${changes.length} changes in Ofcom's FM list for our BBC stations.`,
    ...shown.map(esc),
    ...(changes.length > shown.length
      ? [`… and ${changes.length - shown.length} more`]
      : []),
    "Update with: npm run radio:check -- --write",
  ].join("\n");
}

export function radioCheckFailedMessage(error: string): string {
  return `⚠️ Monthly radio check failed: ${esc(error)}. I'll try again tomorrow.`;
}

export function floodArchiveMessage(coversTo: string): string {
  return `🕘 The flood history archive ends on ${coversTo}; the Environment Agency has likely published a newer one. Update with: npm run flood-history`;
}

export function entitlementsMessage(year: string, validUntil: string): string {
  return [
    `💷 The amounts users are told about are for ${year} and were due for a check on ${validUntil}.`,
    "Check Ofgem's power cut payments (Guaranteed Standards table) and the Cold Weather Payment season, then update src/entitlements.ts.",
    "https://www.ofgem.gov.uk/information-consumers/check-if-you-can-get-payment-power-cut",
    "https://www.gov.uk/cold-weather-payment",
  ].join("\n");
}

export function linkCheckMessage(pages: number, problems: string[]): string {
  if (problems.length === 0) {
    return `🔗 Monthly text check: all ${pages} official pages behind the advice texts open, and every key phrase is still there.`;
  }
  return [
    `⚠️ Monthly text check: ${problems.length} of ${pages} official pages changed or did not open. Check the texts in src/messages/ (advice.ts, health-alerts.ts) against them:`,
    ...problems.map((p) => `• ${esc(p)}`),
  ].join("\n");
}

const KIND_NAMES: Record<Metrics["sent"][number]["kind"], string> = {
  flood: "floods",
  weather: "Met Office warnings",
  power_cut: "power cuts",
  air_quality: "air pollution",
  emergency_alert: "Emergency Alerts",
  cold_health: "cold-health alerts",
  heat_health: "heat-health alerts",
  check_in: "monthly check-ins",
};

function dayName(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/** "1 postcode", "2 postcodes": the number in bold. */
function counted(n: number, one: string, many = `${one}s`): string {
  return `${b(String(n))} ${n === 1 ? one : many}`;
}

function percent(part: number, whole: number): string {
  if (whole === 0) return "0%";
  const p = (100 * part) / whole;
  return p >= 99.95 || p === 0 ? `${Math.round(p)}%` : `${p.toFixed(1)}%`;
}

const ACTION_NAMES: Record<
  Metrics["activity"]["actions"][number]["action"],
  string
> = {
  status: "opened /status",
  postcode_added: "added a postcode",
  postcode_removed: "removed a postcode",
};

function activityLine(a: Metrics["activity"]): string {
  const did = a.actions.map(
    (x) =>
      `${ACTION_NAMES[x.action]} ${x.count} ${x.count === 1 ? "time" : "times"}`,
  );
  return (
    `🙋 ${b(String(a.people))} ${a.people === 1 ? "person" : "people"} used the bot` +
    (did.length > 0 ? `: ${did.join(", ")}` : "")
  );
}

/** The weekly numbers for the maintainer (and /stats). */
export function metricsMessage(m: Metrics): string {
  const people = [
    `👥 ${b(String(m.users.active))} receiving alerts · ${b(`+${m.users.joined}`)} joined · ${m.users.blocked} blocked in all`,
    `📍 ${counted(m.postcodes.total, "postcode")}` +
      (m.postcodes.total > 0
        ? `: ${m.postcodes.byCountry.map((c) => `${esc(c.country)} ${c.count}`).join(", ")}`
        : ""),
  ];
  if (m.days === 0) {
    return [
      b("📊 Weekly numbers"),
      "",
      m.countingSince
        ? `Counting started ${dayName(m.countingSince)}. Messages, uptime and feeds are counted from the next whole day, so the first numbers come in the next report.`
        : "Counting has not started yet: no feed has been polled.",
      "",
      `👥 ${b(String(m.users.active))} receiving alerts · ${m.users.blocked} blocked in all`,
      people[1]!,
      "",
      "<i>Not counting you.</i>",
    ].join("\n");
  }

  const sentTotal = m.sent.reduce((n, r) => n + r.count, 0);
  const byKind = new Map<string, number>();
  const byChannel = new Map<string, number>();
  for (const r of m.sent) {
    byKind.set(
      KIND_NAMES[r.kind],
      (byKind.get(KIND_NAMES[r.kind]) ?? 0) + r.count,
    );
    byChannel.set(r.channel, (byChannel.get(r.channel) ?? 0) + r.count);
  }
  const list = (map: Map<string, number>) =>
    [...map].map(([k, n]) => `${k} ${n}`).join(", ");

  const running = Math.min(m.rounds.made, m.rounds.expected);
  const offHours = Math.round(((m.rounds.expected - running) * 5) / 60);
  const bot =
    running === 0
      ? "🤖 Bot running: not at all in these days, so nothing was checked."
      : `🤖 Bot ran ${b(percent(running, m.rounds.expected))} of the time (${running} of ${m.rounds.expected} rounds)` +
        (offHours >= 1
          ? `, off about ${offHours} h (the bot stopped, or the computer slept). Feeds are judged only while it ran.`
          : "");

  // Feeds count only while the bot ran: a stopped bot is not a broken feed.
  const troubled = m.feeds.filter((f) => f.failed > 0 || f.ok === 0);
  const fine = m.feeds.length - troubled.length;
  const feeds =
    running === 0
      ? []
      : [
          ...troubled.map((f) =>
            f.ok + f.failed === 0
              ? `⚠️ ${esc(f.name)}: not polled, though the bot ran`
              : `⚠️ ${esc(f.name)}: ${percent(f.ok, f.ok + f.failed)} of polls worked (${f.failed} of ${f.ok + f.failed} failed)`,
          ),
          ...(fine === 0
            ? []
            : [
                troubled.length === 0
                  ? fine === 1
                    ? "✅ The feed: every poll worked"
                    : `✅ All ${fine} feeds: every poll worked`
                  : fine === 1
                    ? "✅ The other feed: every poll worked"
                    : `✅ The other ${fine} feeds: every poll worked`,
              ]),
        ];

  const partial =
    m.days < 7 && m.countingSince
      ? ` (${m.days} ${m.days === 1 ? "day" : "days"}: counting started ${dayName(m.countingSince)})`
      : "";
  return [
    b(`📊 Week of ${dayName(m.from)} – ${dayName(m.to)}${partial}`),
    "",
    ...people,
    activityLine(m.activity),
    `✉️ ${counted(sentTotal, "message")}` +
      (sentTotal > 0
        ? `: ${list(byKind)}` +
          // By channel only once there is more than one.
          (byChannel.size > 1 ? `. By channel: ${list(byChannel)}` : "")
        : ""),
    "",
    bot,
    ...feeds,
    "",
    "<i>Not counting you.</i>",
  ].join("\n");
}

/** Someone added their first postcode. Nothing that could identify them. */
export function newUserMessage(user: NewUser): string {
  return `${b(`👤 New user: 1 postcode (${esc(user.country ?? "country unknown")})`)}\nPeople receiving alerts now: ${user.people}, not counting you.`;
}
