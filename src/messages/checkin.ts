// The monthly "all quiet" check-in: no news is good news, and the bot is still working.

export function checkInMessage(
  postcodes: { label: string; postcode: string }[],
): string {
  const list = postcodes.map((p) => `${p.label} — ${p.postcode}`).join(", ");
  return [
    "✅ All quiet: no alerts for your postcodes in the last month.",
    `I'm still watching ${list} for floods, power cuts, Met Office weather warnings and air pollution.`,
    "See what's happening now: /status",
  ].join("\n");
}
