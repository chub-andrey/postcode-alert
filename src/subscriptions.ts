import type pg from "pg";
import { lookupPostcode, type PostcodeLookup } from "./postcodes-io.js";

// Subscriptions: which postcodes each user follows. Channel-agnostic; bots call these.

export const MAX_SUBSCRIPTIONS = 5;
export const MAX_LABEL_LENGTH = 30;

export type Channel = "telegram" | "push" | "whatsapp";

export interface User {
  id: string;
  channel: Channel;
  channelUserId: string;
  language: string;
}

export interface Subscription {
  id: string;
  postcode: string;
  label: string;
  district: string;
  latitude: number;
  longitude: number;
  country: string | null;
  floodStatus: FloodStatus;
}

/** See migrations/004_subscription_flood_status.sql and 005_flood_area_kinds.sql. */
export type FloodStatus =
  | "unknown"
  | "in_warning_area"
  | "in_alert_area"
  | "not_in_area"
  | "unavailable";

export type AddResult =
  | { status: "added"; subscription: Subscription }
  | { status: "bad_label" }
  | { status: "invalid_postcode" }
  | { status: "not_found" }
  | { status: "no_location" }
  | { status: "terminated" }
  | { status: "duplicate_postcode" }
  | { status: "duplicate_label" }
  | { status: "limit_reached" };

type Lookup = (postcode: string) => Promise<PostcodeLookup>;

/** Returns the user for this channel account, creating it on first contact. */
export async function findOrCreateUser(
  db: pg.ClientBase,
  channel: Channel,
  channelUserId: string,
): Promise<User> {
  // On conflict the update makes RETURNING give back the existing row; hearing from
  // the person also means they can be reached again.
  const result = await db.query<User>(
    `INSERT INTO users (channel, channel_user_id) VALUES ($1, $2)
     ON CONFLICT (channel, channel_user_id) DO UPDATE SET blocked_at = NULL
     RETURNING id, channel, channel_user_id AS "channelUserId", language`,
    [channel, channelUserId],
  );
  return result.rows[0]!;
}

/**
 * Checks the postcode with postcodes.io and saves it for the user under a label.
 * Every expected problem comes back as a status, not an exception.
 */
export async function addSubscription(
  db: pg.ClientBase,
  userId: string,
  postcodeInput: string,
  labelInput: string,
  lookup: Lookup = lookupPostcode,
): Promise<AddResult> {
  const label = labelInput.trim();
  if (label === "" || label.length > MAX_LABEL_LENGTH)
    return { status: "bad_label" };

  const found = await lookup(postcodeInput);
  switch (found.status) {
    case "invalid":
      return { status: "invalid_postcode" };
    case "not_found":
    case "no_location":
    case "terminated":
      return { status: found.status };
  }

  await db.query("BEGIN");
  try {
    // Lock the user row so two parallel adds cannot both pass the limit check.
    await db.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const count = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM subscriptions WHERE user_id = $1",
      [userId],
    );
    if (count.rows[0]!.n >= MAX_SUBSCRIPTIONS) {
      await db.query("ROLLBACK");
      return { status: "limit_reached" };
    }

    const inserted = await db.query<{ id: string }>(
      `INSERT INTO subscriptions (user_id, postcode, label, location, district, country,
                                  region, admin_county, admin_district, place_known)
       VALUES ($1, $2, $3, ST_MakePoint($4, $5)::geography, $6, $7, $8, $9, $10, true)
       RETURNING id`,
      [
        userId,
        found.postcode,
        label,
        found.longitude,
        found.latitude,
        found.outcode,
        found.country,
        found.region,
        found.adminCounty,
        found.adminDistrict,
      ],
    );
    await db.query("COMMIT");
    return {
      status: "added",
      subscription: {
        id: inserted.rows[0]!.id,
        postcode: found.postcode,
        label,
        // The outward code (e.g. "SW1A") is always present, unlike admin_district.
        district: found.outcode,
        latitude: found.latitude,
        longitude: found.longitude,
        country: found.country,
        floodStatus: "unknown",
      },
    };
  } catch (err) {
    await db.query("ROLLBACK");
    const constraint = (err as { constraint?: string }).constraint;
    if (constraint === "subscriptions_user_id_postcode_key") {
      return { status: "duplicate_postcode" };
    }
    if (constraint === "subscriptions_user_id_lower_label_key") {
      return { status: "duplicate_label" };
    }
    throw err;
  }
}

/** The user's postcodes, oldest first. */
export async function listSubscriptions(
  db: pg.ClientBase,
  userId: string,
): Promise<Subscription[]> {
  const result = await db.query<Subscription>(
    `SELECT id, postcode, label, district,
            ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude,
            country, flood_status AS "floodStatus"
     FROM subscriptions WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );
  return result.rows;
}

/** Removes one postcode by its label (case-insensitive). Returns false if no such label. */
export async function removeSubscription(
  db: pg.ClientBase,
  userId: string,
  label: string,
): Promise<boolean> {
  const result = await db.query(
    "DELETE FROM subscriptions WHERE user_id = $1 AND lower(label) = lower($2)",
    [userId, label.trim()],
  );
  return result.rowCount === 1;
}

/** Deletes the user and, through ON DELETE CASCADE, all their subscriptions. */
export async function deleteUser(
  db: pg.ClientBase,
  userId: string,
): Promise<boolean> {
  const result = await db.query("DELETE FROM users WHERE id = $1", [userId]);
  return result.rowCount === 1;
}
