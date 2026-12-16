import type { MaintainerSend } from "./feed-alerts.js";

// Unexpected problems (a crashed round, failed sends) told to the maintainer, at most once an
// hour for the same kind of problem, so a loop of failures does not flood the chat.

const EVERY_MS = 60 * 60_000;

export type ReportProblem = (key: string, text: string) => Promise<void>;

export function problemReporter(
  send: MaintainerSend,
  now: () => number = Date.now,
  everyMs = EVERY_MS,
): ReportProblem {
  const lastSent = new Map<string, number>();
  return async (key, text) => {
    console.error(text);
    const last = lastSent.get(key);
    if (last !== undefined && now() - last < everyMs) return;
    try {
      await send(text);
      lastSent.set(key, now());
    } catch (err) {
      console.warn("Could not message the maintainer:", err);
    }
  };
}
