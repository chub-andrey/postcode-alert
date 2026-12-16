// Money amounts and dates quoted to users, in one place: they change every year.
// Ofgem's Guaranteed Standards payments change on 1 April (inflation); the Cold Weather
// Payment season runs 1 November to 31 March. The bot reminds the maintainer to check these
// once `validUntil` has passed (src/maintainer/monthly.ts).

export const ENTITLEMENTS = {
  /** The year these figures are for, and the day they stop being current. */
  year: "2026/27",
  validUntil: "2027-04-01",
  /**
   * Ofgem, "Reliability Guaranteed Standards of Performance payments 2026 to 2027", from
   * 1 April 2026: £100 for homes after 12 hours off, then £45 for each further 12 hours.
   */
  powerCut: { homeAfter12h: 100, eachFurther12h: 45 },
  /** GOV.UK Cold Weather Payment: £25 for each 7 days of very cold weather. */
  coldWeatherPayment: {
    amount: 25,
    seasonFrom: "2026-11-01",
    seasonTo: "2027-03-31",
  },
  /** Flood Re Build Back Better: up to this much for flood resilience in a repair. */
  buildBackBetter: 10_000,
} as const;
