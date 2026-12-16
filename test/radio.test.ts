import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCsv } from "../src/csv.js";
import { radioLine } from "../src/messages/radio.js";
import { parseOfcomFm } from "../src/radio/ofcom.js";
import { type Place, radioFor, stationsFor } from "../src/radio/radio.js";
import { STATIONS } from "../src/radio/stations.js";
import { TRANSMITTERS } from "../src/radio/transmitters.js";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/radio/${name}`, import.meta.url), "utf8");

const OFCOM = fixture("ofcom-txparamsvhf-excerpt-2026-12-16.csv");

interface Sample extends Place {
  postcode: string;
  expect: string;
}
const SAMPLES = JSON.parse(
  fixture("sample-places-2026-12-16.json"),
) as Sample[];
const sample = (postcode: string) =>
  SAMPLES.find((s) => s.postcode === postcode)!;

describe("parseOfcomFm", () => {
  it("keeps BBC local and nation stations, with power in kW", () => {
    const txs = parseOfcomFm(OFCOM);

    expect(txs.map((t) => `${t.station} @ ${t.site}`)).toEqual([
      "BBC Radio Shropshire @ Clun",
      "BBC Radio Shropshire @ Hazler Hill",
      "BBC Radio Shropshire @ Ludlow",
      "BBC Radio Shropshire @ The Wrekin",
      "BBC Surrey/Sussex (FM) @ Burton Down",
      "BBC Surrey/Sussex (FM) @ Guildford",
    ]);
    expect(txs.find((t) => t.site === "The Wrekin")).toEqual({
      station: "BBC Radio Shropshire",
      site: "The Wrekin",
      mhz: 96,
      latitude: 52.670949,
      longitude: -2.550228,
      // Ofcom writes "2.399,999".
      erpKw: 2.399999,
    });
    // Horizontal 0, vertical 0.040,000: the larger one counts.
    expect(txs.find((t) => t.site === "Clun")!.erpKw).toBe(0.04);
  });

  it("throws when a column it needs is gone", () => {
    expect(() => parseOfcomFm(OFCOM.replace("Frequency", "Freq"))).toThrow(
      /Frequency/,
    );
  });

  it("throws when a BBC row has no location", () => {
    const broken = OFCOM.replace("52.41318", "");
    expect(() => parseOfcomFm(broken)).toThrow(/Clun/);
  });
});

describe("the shipped transmitter list", () => {
  it("has transmitters for every station we name", () => {
    const known = new Set(TRANSMITTERS.map((t) => t.station));
    for (const s of Object.values(STATIONS)) {
      expect(known, s.name).toContain(s.ofcom);
    }
  });
});

describe("stationsFor", () => {
  it("knows every English county and unitary authority outside London", () => {
    const ons = parseCsv(fixture("ons-lad24-ctyua24-england.csv"));
    for (const row of ons) {
      if (row.CTYUA24CD!.startsWith("E09")) continue; // London boroughs: by region
      const twoTier = row.LAD24CD !== row.CTYUA24CD;
      const place: Place = {
        country: "England",
        region: "Somewhere",
        adminCounty: twoTier ? row.CTYUA24NM! : null,
        adminDistrict: row.LAD24NM!,
        latitude: 52,
        longitude: -1,
      };
      expect(stationsFor(place), row.LAD24NM).not.toBeNull();
    }
  });

  it("uses the nation's station in Scotland, Wales and Northern Ireland", () => {
    expect(stationsFor(sample("SY23 2AY"))).toEqual(["wales"]);
    expect(stationsFor(sample("IV1 9UW"))).toEqual(["scotland"]);
    expect(stationsFor(sample("BT48 8GQ"))).toEqual(["ulster"]);
  });

  it("does not guess where it does not know the place", () => {
    const place = { ...sample("SY1 3GB"), country: "Channel Islands" };
    expect(stationsFor(place)).toBeNull();
    expect(radioFor(place)).toBeNull();
    expect(
      stationsFor({
        ...sample("SY1 3GB"),
        adminCounty: null,
        adminDistrict: null,
      }),
    ).toBeNull();
  });
});

describe("radioFor", () => {
  it("picks the expected station for real postcodes across the UK", () => {
    const wrong = SAMPLES.filter((s) => {
      const tip = radioFor(s);
      return !tip?.station
        .toLowerCase()
        .includes(s.expect.toLowerCase().split(" ")[0]!);
    }).map((s) => `${s.postcode}: ${radioFor(s)?.station ?? "none"}`);
    expect(wrong).toEqual([]);
  });

  it("gives the strongest transmitter of that station", () => {
    expect(radioFor(sample("SY1 3GB"))).toEqual({
      station: "BBC Radio Shropshire",
      mhz: 96,
      site: "The Wrekin",
    });
    expect(radioFor(sample("WR1 1NA"))).toMatchObject({
      station: "BBC Hereford & Worcester",
      mhz: 104,
    });
  });

  it("splits shared counties by district and by signal", () => {
    // East Staffordshire is Radio Derby's; Stafford is Radio Stoke's.
    expect(radioFor(sample("DE14 1DP"))!.station).toBe("BBC Radio Derby");
    expect(radioFor(sample("ST16 1LS"))!.station).toBe("BBC Radio Stoke");
  });

  it("names Surrey and Sussex apart though Ofcom lists one service", () => {
    expect(radioFor(sample("GU1 3AF"))!.station).toBe("BBC Radio Surrey");
    expect(radioFor(sample("BN1 8FA"))!.station).toBe("BBC Radio Sussex");
  });
});

describe("radioLine", () => {
  it("says what to tune to, with one decimal", () => {
    expect(
      radioLine({
        station: "BBC Radio Shropshire",
        mhz: 96,
        site: "The Wrekin",
      }),
    ).toBe(
      "📻 If the internet or power goes down: BBC Radio Shropshire, 96.0 FM",
    );
    expect(radioLine(null)).toBeNull();
  });
});
