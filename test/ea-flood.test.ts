import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  type EaFloodItem,
  fetchFloodWarnings,
  normaliseFloodWarning,
} from "../src/ingest/ea-flood.js";

function fixtureText(name: string): string {
  return readFileSync(
    new URL(`./fixtures/ea-flood/${name}`, import.meta.url),
    "utf8",
  );
}

function fixtureItems(name: string): EaFloodItem[] {
  return (JSON.parse(fixtureText(name)) as { items: EaFloodItem[] }).items;
}

describe("fetchFloodWarnings", () => {
  it("returns the items of a real response", async () => {
    const fetchFn = vi.fn(
      async () => new Response(fixtureText("floods-2026-12-15.json")),
    );

    const items = await fetchFloodWarnings(fetchFn);

    expect(items.map((i) => i.floodAreaID)).toEqual(["031WAF114", "054WATBT1"]);
  });

  it("throws when the feed fails, so warnings are never ended by mistake", async () => {
    const fetchFn = vi.fn(
      async () => new Response("Bad Gateway", { status: 502 }),
    );

    await expect(fetchFloodWarnings(fetchFn)).rejects.toThrow("HTTP 502");
  });

  it("throws on a response without an items list", async () => {
    const fetchFn = vi.fn(async () => Response.json({ meta: {} }));

    await expect(fetchFloodWarnings(fetchFn)).rejects.toThrow("no items array");
  });

  it("gives up when the feed does not answer in time", async () => {
    const fetchFn = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason),
          );
        }),
    );

    await expect(fetchFloodWarnings(fetchFn, 20)).rejects.toThrow(
      "timed out after 20 ms",
    );
  });
});

describe("normaliseFloodWarning", () => {
  const [alert, noLonger] = fixtureItems("floods-2026-12-15.json");

  it("turns a real Flood Alert into an active event", () => {
    expect(normaliseFloodWarning(alert!)).toMatchObject({
      source: "ea_flood",
      sourceId: "031WAF114",
      type: "flood",
      severity: "flood_alert",
      status: "active",
      title: "Flood alert: Severn Vyrnwy confluence",
      validFrom: new Date("2026-12-15T16:06:22Z"),
      raw: alert,
    });
  });

  it("treats a real 'no longer in force' item as ended", () => {
    expect(normaliseFloodWarning(noLonger!)).toMatchObject({
      sourceId: "054WATBT1",
      severity: "no_longer_in_force",
      status: "ended",
    });
  });

  it("maps every EA severity level", () => {
    // Real Flood Alert with only the level changed: the fixtures have no warnings above it.
    const levels = [1, 2, 3, 4].map(
      (severityLevel) =>
        normaliseFloodWarning({ ...alert!, severityLevel }).severity,
    );

    expect(levels).toEqual([
      "severe_flood_warning",
      "flood_warning",
      "flood_alert",
      "no_longer_in_force",
    ]);
  });

  it("refuses an unknown severity level instead of guessing", () => {
    expect(() =>
      normaliseFloodWarning({ ...alert!, severityLevel: 7 }),
    ).toThrow("Unknown EA severityLevel 7");
  });

  it("reads EA times as UK local time", () => {
    const [summer] = fixtureItems("floods-active.json");

    expect(normaliseFloodWarning(summer!).validFrom).toEqual(
      new Date("2026-10-02T14:52:32Z"),
    );
  });
});
