import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ADVICE_SOURCES,
  checkAdviceSources,
  monthlyLinkCheck,
  pageText,
} from "../src/maintainer/link-check.js";
import { freshTestDb } from "./helpers/test-db.js";

/** A page that has every phrase, as a minimal HTML document. */
function pageWith(phrases: string[]): string {
  return `<html><body><ul>${phrases.map((p) => `<li>${p.toUpperCase()}</li>`).join("\n")}</ul></body></html>`;
}

function fakeWeb(overrides: Record<string, Response | Error> = {}) {
  return (async (url: string | URL | Request) => {
    const key = String(url);
    const override = overrides[key];
    if (override instanceof Error) throw override;
    if (override) return override;
    const source = ADVICE_SOURCES.find((s) => s.url === key);
    return source
      ? new Response(pageWith(source.phrases))
      : new Response("", { status: 404 });
  }) as typeof fetch;
}

describe("ADVICE_SOURCES", () => {
  it("covers every link in the advice texts", () => {
    const code = readFileSync(
      new URL("../src/messages/advice.ts", import.meta.url),
      "utf8",
    );
    const links = new Set(code.match(/https:\/\/[^"\s)]+/g));
    const checked = new Set(ADVICE_SOURCES.map((s) => s.url));
    expect([...links].filter((l) => !checked.has(l))).toEqual([]);
  });
});

describe("pageText", () => {
  it("matches text split by tags, escapes and curly quotes", () => {
    const text = pageText(
      "<li>turn off the gas,\n  <b>electricity</b> and water if it’s safe</li>\\u003cli\\u003e&pound;25&nbsp;paid",
    );
    expect(text).toContain("gas, electricity and water if it's safe");
    expect(text).toContain("£25 paid");
  });
});

describe("checkAdviceSources", () => {
  it("finds nothing wrong when every page has its phrases", async () => {
    expect(await checkAdviceSources(fakeWeb())).toEqual([]);
  });

  it("reports a missing phrase, an error page and an unreachable page", async () => {
    const [a, b, c] = ADVICE_SOURCES;
    const problems = await checkAdviceSources(
      fakeWeb({
        [a!.url]: new Response(pageWith(a!.phrases.slice(1))),
        [b!.url]: new Response("", { status: 410 }),
        [c!.url]: new Error("getaddrinfo ENOTFOUND"),
      }),
    );
    expect(problems).toEqual([
      `Missing "${a!.phrases[0]}": ${a!.url}`,
      `HTTP 410: ${b!.url}`,
      `Unreachable (getaddrinfo ENOTFOUND): ${c!.url}`,
    ]);
  });
});

describe("monthlyLinkCheck", () => {
  let db: pg.Client;

  beforeAll(async () => {
    db = await freshTestDb("link_check");
  });

  afterAll(async () => {
    await db?.end();
  });

  it("reports once a month, including when all is well", async () => {
    const sent: string[] = [];
    const send = async (t: string) => {
      sent.push(t);
    };
    const now = new Date("2026-12-17T10:00:00Z");

    expect(await monthlyLinkCheck(db, send, now, fakeWeb())).toBe("ran");
    expect(
      await monthlyLinkCheck(
        db,
        send,
        new Date("2026-12-30T10:00:00Z"),
        fakeWeb(),
      ),
    ).toBe("not_due");
    const later = new Date("2027-01-17T10:00:00Z");
    const broken = ADVICE_SOURCES[0]!.url;
    expect(
      await monthlyLinkCheck(
        db,
        send,
        later,
        fakeWeb({ [broken]: new Response("", { status: 404 }) }),
      ),
    ).toBe("ran");

    expect(sent).toEqual([
      `🔗 Monthly text check: all ${ADVICE_SOURCES.length} official pages behind the advice texts open, and every key phrase is still there.`,
      [
        `⚠️ Monthly text check: 1 of ${ADVICE_SOURCES.length} official pages changed or did not open. Check the texts in src/messages/advice.ts against them:`,
        `• HTTP 404: ${broken}`,
      ].join("\n"),
    ]);
  });
});
