// The electricity network operators we read power cuts from. Their names and map links
// appear in messages; the areas they cover appear in /status.

export interface PowerOperator {
  source: string;
  name: string;
  /** Regions covered, for "no power cuts reported" in /status. */
  areas: string;
  mapUrl: string;
}

export const POWER_OPERATORS: PowerOperator[] = [
  {
    source: "nged",
    name: "National Grid Electricity Distribution",
    areas: "Midlands, South West, South Wales",
    mapUrl: "https://powercuts.nationalgrid.co.uk/",
  },
  {
    source: "ukpn",
    name: "UK Power Networks",
    areas: "London, South East, East of England",
    mapUrl: "https://www.ukpowernetworks.co.uk/power-cut",
  },
  {
    source: "ssen",
    name: "Scottish and Southern Electricity Networks",
    areas: "North of Scotland, central Southern England",
    mapUrl: "https://powertrack.ssen.co.uk/powertrack",
  },
  {
    source: "npg",
    name: "Northern Powergrid",
    areas: "North East, Yorkshire",
    mapUrl: "https://www.northernpowergrid.com/power-cuts",
  },
];

export function powerOperator(source: string): PowerOperator {
  const operator = POWER_OPERATORS.find((o) => o.source === source);
  if (!operator) throw new Error(`Unknown power cut source: ${source}`);
  return operator;
}
