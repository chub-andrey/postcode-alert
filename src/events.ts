// The shape every ingest adapter produces, whatever the source. Stored in `events`.

export type EventType = "flood" | "power_cut" | "weather" | "air_quality";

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
  /** The source item exactly as received. */
  raw: unknown;
}
