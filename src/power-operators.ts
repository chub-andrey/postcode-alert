// The electricity network operators we read power cuts from. Their names and map links
// appear in messages.

export interface PowerOperator {
  source: string;
  name: string;
  /** The operator's short name in data/network-areas.geojson. */
  network: string;
  mapUrl: string;
}

export const POWER_OPERATORS: PowerOperator[] = [
  {
    source: "nged",
    name: "National Grid Electricity Distribution",
    network: "NGED",
    mapUrl: "https://powercuts.nationalgrid.co.uk/",
  },
  {
    source: "ukpn",
    name: "UK Power Networks",
    network: "UKPN",
    mapUrl: "https://www.ukpowernetworks.co.uk/power-cut",
  },
  {
    source: "ssen",
    name: "Scottish and Southern Electricity Networks",
    network: "SSEN",
    mapUrl: "https://powertrack.ssen.co.uk/powertrack",
  },
  {
    source: "npg",
    name: "Northern Powergrid",
    network: "NPG",
    mapUrl: "https://www.northernpowergrid.com/power-cuts",
  },
];

export function powerOperator(source: string): PowerOperator {
  const operator = POWER_OPERATORS.find((o) => o.source === source);
  if (!operator) throw new Error(`Unknown power cut source: ${source}`);
  return operator;
}

/** Operators whose power cuts we do not read yet: /status links to their own page. */
export const OTHER_OPERATORS: {
  network: string;
  name: string;
  mapUrl: string;
}[] = [
  {
    network: "SPEN",
    name: "SP Energy Networks",
    mapUrl: "https://www.spenergynetworks.co.uk/pages/power_cuts.aspx",
  },
  {
    network: "ENWL",
    name: "Electricity North West",
    mapUrl: "https://www.enwl.co.uk/power-cuts/",
  },
  {
    // Not in NESO's GB areas: found by country instead.
    network: "NIE",
    name: "NIE Networks",
    mapUrl: "https://powercheck.nienetworks.co.uk/",
  },
];
