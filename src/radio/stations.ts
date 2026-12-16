// Which BBC station serves a place. The editorial areas come from each station's own
// description (BBC "About" pages, summarised on Wikipedia, checked 16 Dec 2026); the
// frequency is then the station's strongest transmitter at the postcode (see radio.ts).

export interface Station {
  /** As people know it. */
  name: string;
  /** The station's name in Ofcom's transmitter list. */
  ofcom: string;
}

export const STATIONS = {
  scotland: { name: "BBC Radio Scotland", ofcom: "BBC Radio Scotland (FM)" },
  wales: { name: "BBC Radio Wales", ofcom: "BBC Radio Wales" },
  ulster: { name: "BBC Radio Ulster", ofcom: "BBC Radio Ulster/Foyle (FM)" },
  london: { name: "BBC Radio London", ofcom: "BBC London 94.9" },
  berkshire: { name: "BBC Radio Berkshire", ofcom: "BBC Radio Berkshire" },
  bristol: { name: "BBC Radio Bristol", ofcom: "BBC Radio Bristol (FM)" },
  cambridgeshire: {
    name: "BBC Radio Cambridgeshire",
    ofcom: "BBC Radio Cambridgeshire (FM)",
  },
  cornwall: { name: "BBC Radio Cornwall", ofcom: "BBC Radio Cornwall (FM)" },
  coventry: {
    name: "BBC Coventry & Warwickshire",
    ofcom: "BBC Coventry and Warwickshire",
  },
  cumbria: { name: "BBC Radio Cumbria", ofcom: "BBC Radio Cumbria (FM)" },
  derby: { name: "BBC Radio Derby", ofcom: "BBC Radio Derby (FM)" },
  devon: { name: "BBC Radio Devon", ofcom: "BBC Radio Devon (FM)" },
  essex: { name: "BBC Essex", ofcom: "BBC Essex (FM)" },
  gloucestershire: {
    name: "BBC Radio Gloucestershire",
    ofcom: "BBC Radio Gloucestershire (FM)",
  },
  herefordWorcester: {
    name: "BBC Hereford & Worcester",
    ofcom: "BBC Hereford and Worcester (FM)",
  },
  humberside: {
    name: "BBC Radio Humberside",
    ofcom: "BBC Radio Humberside (FM)",
  },
  kent: { name: "BBC Radio Kent", ofcom: "BBC Radio Kent (FM)" },
  lancashire: {
    name: "BBC Radio Lancashire",
    ofcom: "BBC Radio Lancashire (FM)",
  },
  leeds: { name: "BBC Radio Leeds", ofcom: "BBC Radio Leeds (FM)" },
  leicester: { name: "BBC Radio Leicester", ofcom: "BBC Radio Leicester" },
  lincolnshire: {
    name: "BBC Radio Lincolnshire",
    ofcom: "BBC Lincolnshire (FM)",
  },
  manchester: { name: "BBC Radio Manchester", ofcom: "BBC Radio Manchester" },
  merseyside: {
    name: "BBC Radio Merseyside",
    ofcom: "BBC Radio Merseyside (FM)",
  },
  newcastle: { name: "BBC Radio Newcastle", ofcom: "BBC Newcastle (FM)" },
  norfolk: { name: "BBC Radio Norfolk", ofcom: "BBC Radio Norfolk (FM)" },
  northampton: {
    name: "BBC Radio Northampton",
    ofcom: "BBC Radio Northampton",
  },
  nottingham: {
    name: "BBC Radio Nottingham",
    ofcom: "BBC Radio Nottingham (FM)",
  },
  oxford: { name: "BBC Radio Oxford", ofcom: "BBC Oxford" },
  sheffield: { name: "BBC Radio Sheffield", ofcom: "BBC Radio Sheffield (FM)" },
  shropshire: { name: "BBC Radio Shropshire", ofcom: "BBC Radio Shropshire" },
  solent: { name: "BBC Radio Solent", ofcom: "BBC Radio Solent (FM)" },
  somerset: { name: "BBC Radio Somerset", ofcom: "BBC Somerset (FM)" },
  stoke: { name: "BBC Radio Stoke", ofcom: "BBC Radio Stoke (FM)" },
  suffolk: { name: "BBC Radio Suffolk", ofcom: "BBC Radio Suffolk" },
  // One FM service in Ofcom's list, two names on air.
  surrey: { name: "BBC Radio Surrey", ofcom: "BBC Surrey/Sussex (FM)" },
  sussex: { name: "BBC Radio Sussex", ofcom: "BBC Surrey/Sussex (FM)" },
  tees: { name: "BBC Radio Tees", ofcom: "BBC Tees" },
  threeCounties: {
    name: "BBC Three Counties Radio",
    ofcom: "BBC Three Counties Radio (FM)",
  },
  wiltshire: { name: "BBC Radio Wiltshire", ofcom: "BBC Wiltshire (FM)" },
  wm: { name: "BBC Radio WM", ofcom: "BBC WM" },
  york: { name: "BBC Radio York", ofcom: "BBC Radio York (FM)" },
} as const satisfies Record<string, Station>;

export type StationId = keyof typeof STATIONS;

/**
 * English counties and unitary authorities (ONS names, as postcodes.io gives them) to the
 * stations that serve them. Where a county is shared, the strongest signal decides.
 */
export const ENGLISH_AREAS: Record<string, StationId[]> = {
  // London
  "City of London": ["london"],
  // South East
  "Bracknell Forest": ["berkshire"],
  Reading: ["berkshire"],
  Slough: ["berkshire"],
  "West Berkshire": ["berkshire"],
  "Windsor and Maidenhead": ["berkshire"],
  Wokingham: ["berkshire"],
  Buckinghamshire: ["threeCounties"],
  "Milton Keynes": ["threeCounties"],
  Kent: ["kent"],
  Medway: ["kent"],
  Oxfordshire: ["oxford"],
  Surrey: ["surrey"],
  "East Sussex": ["sussex"],
  "West Sussex": ["sussex"],
  "Brighton and Hove": ["sussex"],
  Hampshire: ["solent"],
  Southampton: ["solent"],
  Portsmouth: ["solent"],
  "Isle of Wight": ["solent"],
  // East
  Bedford: ["threeCounties"],
  "Central Bedfordshire": ["threeCounties"],
  Luton: ["threeCounties"],
  Hertfordshire: ["threeCounties"],
  Cambridgeshire: ["cambridgeshire"],
  Peterborough: ["cambridgeshire"],
  Essex: ["essex"],
  "Southend-on-Sea": ["essex"],
  Thurrock: ["essex"],
  Norfolk: ["norfolk"],
  Suffolk: ["suffolk"],
  // South West
  "Bournemouth, Christchurch and Poole": ["solent"],
  Dorset: ["solent"],
  "Bath and North East Somerset": ["bristol"],
  "Bristol, City of": ["bristol"],
  "North Somerset": ["bristol"],
  "South Gloucestershire": ["bristol"],
  Somerset: ["somerset"],
  Gloucestershire: ["gloucestershire"],
  Wiltshire: ["wiltshire"],
  Swindon: ["wiltshire"],
  Devon: ["devon"],
  Plymouth: ["devon"],
  Torbay: ["devon"],
  Cornwall: ["cornwall"],
  "Isles of Scilly": ["cornwall"],
  // West Midlands
  "Herefordshire, County of": ["herefordWorcester"],
  Worcestershire: ["herefordWorcester"],
  Shropshire: ["shropshire"],
  "Telford and Wrekin": ["shropshire"],
  Coventry: ["coventry"],
  Warwickshire: ["coventry"],
  Birmingham: ["wm"],
  Dudley: ["wm"],
  Sandwell: ["wm"],
  Solihull: ["wm"],
  Walsall: ["wm"],
  Wolverhampton: ["wm"],
  // Staffordshire is shared: north and mid (Stoke), east (Derby), south (WM).
  "Stoke-on-Trent": ["stoke"],
  Staffordshire: ["stoke", "derby", "wm"],
  // East Midlands
  Derby: ["derby"],
  // North Derbyshire is served by Sheffield.
  Derbyshire: ["derby", "sheffield"],
  Leicester: ["leicester"],
  Leicestershire: ["leicester"],
  Rutland: ["leicester"],
  Nottingham: ["nottingham"],
  // North Nottinghamshire is served by Sheffield.
  Nottinghamshire: ["nottingham", "sheffield"],
  Lincolnshire: ["lincolnshire"],
  "North Lincolnshire": ["humberside"],
  "North East Lincolnshire": ["humberside"],
  "North Northamptonshire": ["northampton"],
  "West Northamptonshire": ["northampton"],
  // Yorkshire and the Humber
  "East Riding of Yorkshire": ["humberside"],
  "Kingston upon Hull, City of": ["humberside"],
  Barnsley: ["sheffield"],
  Doncaster: ["sheffield"],
  Rotherham: ["sheffield"],
  Sheffield: ["sheffield"],
  Bradford: ["leeds"],
  Calderdale: ["leeds"],
  Kirklees: ["leeds"],
  Leeds: ["leeds"],
  Wakefield: ["leeds"],
  York: ["york"],
  // BBC Radio York describes its area as North Yorkshire. Tees also reaches the north of
  // the county, but the strongest signal there would wrongly pick Tees for Harrogate.
  "North Yorkshire": ["york"],
  // North East
  Middlesbrough: ["tees"],
  "Redcar and Cleveland": ["tees"],
  "Stockton-on-Tees": ["tees"],
  Hartlepool: ["tees"],
  Darlington: ["tees"],
  // County Durham is shared between Newcastle (north-east) and Tees (south-east).
  "County Durham": ["newcastle", "tees"],
  Gateshead: ["newcastle"],
  "Newcastle upon Tyne": ["newcastle"],
  "North Tyneside": ["newcastle"],
  "South Tyneside": ["newcastle"],
  Sunderland: ["newcastle"],
  Northumberland: ["newcastle"],
  // North West
  Cumberland: ["cumbria"],
  "Westmorland and Furness": ["cumbria"],
  Lancashire: ["lancashire"],
  "Blackburn with Darwen": ["lancashire"],
  Blackpool: ["lancashire"],
  Knowsley: ["merseyside"],
  Liverpool: ["merseyside"],
  "St. Helens": ["merseyside"],
  Sefton: ["merseyside"],
  Wirral: ["merseyside"],
  Halton: ["merseyside"],
  Warrington: ["merseyside"],
  "Cheshire West and Chester": ["merseyside"],
  // South Cheshire is served by Stoke; north-east Cheshire by Manchester.
  "Cheshire East": ["stoke", "manchester"],
  Bolton: ["manchester"],
  Bury: ["manchester"],
  Manchester: ["manchester"],
  Oldham: ["manchester"],
  Rochdale: ["manchester"],
  Salford: ["manchester"],
  Stockport: ["manchester"],
  Tameside: ["manchester"],
  Trafford: ["manchester"],
  Wigan: ["manchester"],
};

/** Districts of shared counties whose station the stations themselves name. */
export const ENGLISH_DISTRICTS: Record<string, StationId[]> = {
  // BBC Radio Derby: "Derbyshire and East Staffordshire".
  "East Staffordshire": ["derby"],
};

export const NATIONS: Record<string, StationId> = {
  Scotland: "scotland",
  Wales: "wales",
  "Northern Ireland": "ulster",
};
