import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  daqiBand,
  fetchAirQualityForecast,
  normaliseForecast,
  parseForecast,
} from "../src/ingest/defra-air-quality.js";

function fixture(name: string): string {
  return readFileSync(
    new URL(`./fixtures/defra-air-quality/${name}`, import.meta.url),
    "utf8",
  );
}

const WINTER = fixture("forecast-2026-12-16-sample.xml");
const SUMMER_TIME = fixture("forecast-sample.xml");

/** Real winter feed with Southampton Airport's first two days changed to the given values. */
function withSouthampton(wed: number, thu: number): string {
  const real = "Wed: 3 Thu: 3 Fri: 3 Sat: 3 Sun: 2";
  expect(WINTER).toContain(real);
  return WINTER.replace(real, `Wed: ${wed} Thu: ${thu} Fri: 3 Sat: 3 Sun: 2`);
}

describe("parseForecast", () => {
  it("reads points, coordinates and dated index levels (winter feed)", () => {
    const forecast = parseForecast(WINTER);

    expect(forecast.issuedAt).toEqual(new Date("2026-12-16T06:00:00Z"));
    expect(forecast.points).toHaveLength(20);
    const first = forecast.points[0]!;
    expect(first.name).toBe("SOUTHAMPTON AIRPORT");
    expect(first.latitude).toBeCloseTo(50.9503, 4); // 50°57'1.08"N
    expect(first.longitude).toBeCloseTo(-1.3567, 4); // 1°21'24.12"W
    expect(first.days).toEqual([
      { date: "2026-12-16", index: 3 },
      { date: "2026-12-17", index: 3 },
      { date: "2026-12-18", index: 3 },
      { date: "2026-12-19", index: 3 },
      { date: "2026-12-20", index: 2 },
    ]);
    // East of Greenwich is positive.
    expect(forecast.points[1]).toMatchObject({ name: "LONDON CITY AIRPORT" });
    expect(forecast.points[1]!.longitude).toBeGreaterThan(0);
  });

  it("dates days by the UK calendar in summer time too", () => {
    const forecast = parseForecast(SUMMER_TIME);

    // Fri, 02 Oct 2026 06:00 +0100 is Friday 2 October in the UK.
    expect(forecast.points[0]!.days[0]).toEqual({
      date: "2026-10-02",
      index: 3,
    });
    expect(forecast.points[0]!.days[4]!.date).toBe("2026-10-06");
  });

  it("throws when a weekday does not match the date", () => {
    expect(() =>
      parseForecast(WINTER.replace("Wed: 3 Thu: 3", "Thu: 3 Fri: 3")),
    ).toThrow(/does not match/);
  });

  it("throws on an index outside 1–10", () => {
    expect(() => parseForecast(withSouthampton(11, 3))).toThrow(
      /DAQI 11 is not 1–10/,
    );
    expect(() => parseForecast(withSouthampton(0, 3))).toThrow(
      /DAQI 0 is not 1–10/,
    );
  });

  it("throws when an item has no location", () => {
    const broken = WINTER.replace(
      "Location: 50&deg;57&acute;1.08&quot;N",
      "Location: somewhere",
    );
    expect(() => parseForecast(broken)).toThrow(
      /No location for SOUTHAMPTON AIRPORT/,
    );
  });

  it("throws on something that is not the forecast RSS", () => {
    expect(() => parseForecast("<html>Service unavailable</html>")).toThrow(
      /not the expected RSS/,
    );
    expect(() =>
      parseForecast('<rss version="2.0"><channel></channel></rss>'),
    ).toThrow(/no forecast points/);
  });
});

describe("daqiBand", () => {
  it("maps every index to its band", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(daqiBand)).toEqual([
      "low",
      "low",
      "low",
      "moderate",
      "moderate",
      "moderate",
      "high",
      "high",
      "high",
      "very_high",
    ]);
  });
});

describe("normaliseForecast", () => {
  it("makes no events from a clean-air day", () => {
    expect(normaliseForecast(parseForecast(WINTER))).toEqual([]);
  });

  it("makes one event per point and day that is High or Very High", () => {
    const events = normaliseForecast(parseForecast(withSouthampton(7, 10)));

    expect(events).toEqual([
      {
        source: "defra_aq",
        sourceId: "SOUTHAMPTON AIRPORT|2026-12-16",
        type: "air_quality",
        severity: "high",
        status: "active",
        title: "High air pollution forecast",
        details: "SOUTHAMPTON AIRPORT: 7 out of 10",
        validFrom: null,
        raw: expect.objectContaining({
          point: "SOUTHAMPTON AIRPORT",
          date: "2026-12-16",
          index: 7,
        }),
      },
      expect.objectContaining({
        sourceId: "SOUTHAMPTON AIRPORT|2026-12-17",
        severity: "very_high",
        title: "Very High air pollution forecast",
      }),
    ]);
  });
});

describe("fetchAirQualityForecast", () => {
  const respond = (body: string, status = 200) =>
    vi.fn(async () => new Response(body, { status }));

  it("fetches and parses the feed", async () => {
    const forecast = await fetchAirQualityForecast(respond(WINTER), 1000, 10);
    expect(forecast.points).toHaveLength(20);
  });

  it("throws when the feed has far fewer points than expected", async () => {
    await expect(fetchAirQualityForecast(respond(WINTER))).rejects.toThrow(
      /only 20 points/,
    );
  });

  it("throws on an HTTP error", async () => {
    await expect(fetchAirQualityForecast(respond("", 503))).rejects.toThrow(
      /HTTP 503/,
    );
  });

  it("throws on a timeout", async () => {
    const hang = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason),
          ),
        ),
    );
    await expect(fetchAirQualityForecast(hang, 20)).rejects.toThrow(
      /timed out after 20 ms/,
    );
  });
});
