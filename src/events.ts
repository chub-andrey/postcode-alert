// The shape every ingest adapter produces, whatever the source. Stored in `events`.

export type EventType =
  | "flood"
  | "power_cut"
  | "weather"
  | "air_quality"
  | "emergency_alert"
  | "cold_health"
  | "heat_health";

export interface NormalisedEvent {
  source: string;
  sourceId: string;
  type: EventType;
  severity: string;
  /** "ended" only when the source says so explicitly; absence is handled by ingest. */
  status: "active" | "ended";
  title: string;
  details: string | null;
  validFrom: Date | null;
  /** Postcodes affected, normalised ("B37 7JL"), when the source lists them. */
  postcodes?: string[];
  /** Estimated restoration time (power cuts), when known. */
  etr?: Date | null;
  /** What caused it, in the source's words (power cuts). */
  cause?: string | null;
  /** Homes without power, when the source gives a number above zero (power cuts). */
  homesOff?: number | null;
  /** When it is due to end, e.g. the end of planned work (power cuts). */
  validTo?: Date | null;
  /** Area affected as GeoJSON geometry (WGS84), when the source gives a shape. */
  geometry?: unknown;
  /**
   * The source's own version of the item, when it has one (Met Office warningVersion).
   * A new revision is a change people are told about.
   */
  revision?: string | null;
  /** The source item exactly as received. */
  raw: unknown;
}
