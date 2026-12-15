const londonOffset = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  timeZoneName: "shortOffset",
});

/**
 * Parses a UK wall-clock time without an offset ("2026-10-02T15:52:32"), as several
 * UK feeds publish, into an exact Date. GMT in winter, BST (UTC+1) in summer.
 */
export function parseUkLocalTime(text: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) {
    throw new Error(`Not a local date-time: ${text}`);
  }
  const asIfUtc = new Date(`${text}Z`);
  const zone = londonOffset
    .formatToParts(asIfUtc)
    .find((p) => p.type === "timeZoneName")?.value;
  const hours = Number(/^GMT([+-]\d+)?$/.exec(zone ?? "")?.[1] ?? 0);
  return new Date(asIfUtc.getTime() - hours * 3_600_000);
}
