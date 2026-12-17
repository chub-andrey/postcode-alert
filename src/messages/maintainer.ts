// Messages to the maintainer (not to users): plain English, short, what to look at first.

import { when } from "./power.js";

export function feedDownMessage(
  name: string,
  lastSuccess: Date | null,
  failures: number,
  error: string | null,
  now: Date,
): string {
  return [
    `⚠️ Feed down: ${name}`,
    `Last worked: ${lastSuccess ? when(lastSuccess, now) : "never"}. Failures in a row: ${failures}.`,
    ...(error ? [`Last error: ${error}`] : []),
    'Users see "no data right now" for it in /status until it works again.',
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
  return `✅ Feed working again: ${name} (reported down ${length} ago).`;
}

export function radioCheckMessage(changes: string[]): string {
  if (changes.length === 0) {
    return "📻 Monthly radio check: Ofcom's FM list has no changes for our BBC stations.";
  }
  const shown = changes.slice(0, 30);
  return [
    `📻 Monthly radio check: ${changes.length} changes in Ofcom's FM list for our BBC stations.`,
    ...shown,
    ...(changes.length > shown.length
      ? [`… and ${changes.length - shown.length} more`]
      : []),
    "Update with: npm run radio:check -- --write",
  ].join("\n");
}

export function radioCheckFailedMessage(error: string): string {
  return `⚠️ Monthly radio check failed: ${error}. I'll try again tomorrow.`;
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
    ...problems.map((p) => `• ${p}`),
  ].join("\n");
}
