import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadNetworkAreas, networkOperatorFor } from "../src/network-areas.js";
import { POWER_OPERATORS } from "../src/power-operators.js";
import { freshTestDb } from "./helpers/test-db.js";

let db: pg.Client;
let userId: string;

beforeAll(async () => {
  db = await freshTestDb("network_areas");
  await loadNetworkAreas(db);
  const user = await db.query<{ id: string }>(
    "INSERT INTO users (channel, channel_user_id) VALUES ('telegram', 'n') RETURNING id",
  );
  userId = user.rows[0]!.id;
});

afterAll(async () => {
  await db?.end();
});

async function operatorAt(lon: number, lat: number): Promise<string | null> {
  const sub = await db.query<{ id: string }>(
    `INSERT INTO subscriptions (user_id, postcode, label, location, district)
     VALUES ($1, $2, $2, ST_MakePoint($3, $4)::geography, 'X') RETURNING id`,
    [userId, `${lon},${lat}`, lon, lat],
  );
  return networkOperatorFor(db, sub.rows[0]!.id);
}

describe("network areas", () => {
  it("loads once", async () => {
    await loadNetworkAreas(db);
    const count = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM network_areas",
    );
    expect(count.rows[0]!.n).toBe(14);
  });

  it("names the operator at real places", async () => {
    expect(await operatorAt(-1.8986, 52.4796)).toBe("NGED"); // Birmingham
    expect(await operatorAt(-0.1276, 51.5072)).toBe("UKPN"); // London
    expect(await operatorAt(-4.2247, 57.4778)).toBe("SSEN"); // Inverness
    expect(await operatorAt(-1.5491, 53.8008)).toBe("NPG"); // Leeds
    expect(await operatorAt(-2.2426, 53.4808)).toBe("ENWL"); // Manchester
    expect(await operatorAt(-3.0546, 52.859)).toBe("SPEN"); // Oswestry (SY10)
    expect(await operatorAt(-5.93, 54.597)).toBeNull(); // Belfast
  });

  it("uses the short names our operators are listed under", async () => {
    const names = await db.query<{ operator: string }>(
      "SELECT DISTINCT operator FROM network_areas",
    );
    const known = names.rows.map((r) => r.operator);
    for (const o of POWER_OPERATORS) expect(known).toContain(o.network);
  });
});
