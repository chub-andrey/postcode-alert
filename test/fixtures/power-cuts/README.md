# Power cut fixtures

Real responses from distribution network operators, saved on 2026-10-02 around 15:40 UTC.
Files are stored exactly as returned.

| File                                | Operator                               | Source                                                                                                              |
| ----------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ukpn-live-faults.json`             | UK Power Networks                      | `GET https://ukpowernetworks.opendatasoft.com/api/explore/v2.1/catalog/datasets/ukpn-live-faults/records?limit=100` |
| `ssen-getallfaults.json`            | SSEN                                   | `GET https://external.distribution.prd.ssen.co.uk/opendataportal-prd/v4/api/getallfaults`                           |
| `nged-live-power-cuts.csv`          | National Grid Electricity Distribution | "Live Power Cuts" CSV from the `live-power-cuts` dataset on connecteddata.nationalgrid.co.uk                        |
| `nged-live-detailed-power-cuts.csv` | National Grid Electricity Distribution | "Live Detailed Power Cuts" CSV from the same dataset                                                                |

Timestamps: SSEN uses UTC (`...Z`). UKPN and NGED give local UK time with no offset.

## NGED, 16 December 2026

`nged-live-detailed-power-cuts-2026-12-16.csv`: "Live Detailed Power Cuts" CSV
(`https://connecteddata.nationalgrid.co.uk/dataset/d6672e1e-c684-4cea-bb78-c7e5248b62a2/resource/a1365982-4e05-463c-8304-8323a2ba0ccd/download/live_detailed_power_cuts.csv`),
saved 13:40 UTC. 50 incidents: 39 planned (all already started), 11 faults; 12 in the West
Midlands licence area, none in Worcestershire that day. Header changed since October
(snake_case, planned outage and Priority Services Register counts added). Restoration and
completion dates were empty for every row: restored incidents seem to drop out of the file.

## UKPN, 16 December 2026

`ukpn-live-faults-2026-12-16.json`: the whole `ukpn-live-faults` dataset as a JSON array
(`GET https://ukpowernetworks.opendatasoft.com/api/explore/v2.1/catalog/datasets/ukpn-live-faults/exports/json`),
saved about 15:50 UTC. The export has no 100-record limit, unlike the October `records` file.
100 records: 13 unplanned in progress, 4 planned in progress or due later that night,
11 planned already finished (type still "Planned", with a restoration time), 59 restored,
13 "Multiple" groups whose incidents are also listed on their own. Postcodes come without
spaces, separated by ";". Times have no offset (UK local), some with milliseconds.
UKPN omits cuts affecting five homes or fewer, and often gives 0 homes for live faults.

## SSEN, 16 December 2026

`ssen-getallfaults-2026-12-16.json`: `GET https://external.distribution.prd.ssen.co.uk/opendataportal-prd/v4/api/getallfaults`,
saved 16:08 UTC. 24 faults: 12 LV and 6 HV faults, 6 planned supply interruptions (type
"PSI", with the planned start in `loggedAtUtc` and the planned end in
`estimatedRestorationTimeUtc`). Full postcodes in `affectedAreas`. Times are UTC. Job status
codes (I, P, FI, OR, IN) are undocumented. A response at 15:45 the same day had a fault with
`mergedTo: "Closed by manual merge"`. The old `api.sse.com` address no longer answers.

## Northern Powergrid, 16 December 2026

`npg-live-power-cuts-2026-12-16.json`: the whole `live-power-cuts-data` dataset as a JSON array
(`GET https://northernpowergrid.opendatasoft.com/api/explore/v2.1/catalog/datasets/live-power-cuts-data/exports/json`),
saved about 16:35 UTC. 274 rows, one per incident and postcode, for 39 incidents: 13 in progress
(status 5), 26 finished (status 6), of which 21 planned ("Planned Work on System", "The scheduled
work has now been completed"). `isaffected` marks the postcodes still off; INCD-849292-A has one
of eight still off. Postcodes are one-item lists, some with a double space ("S11 8BY").
Times have an offset (+00:00).

## Northern Powergrid, 17 December 2026

`npg-live-power-cuts-2026-12-17.json`: the same export, saved about 00:12 UTC. 190 rows. First
export with status 4: 91 rows for 18 planned jobs not started yet ("Planned Work on System",
"Work is scheduled to start", `isaffected` 1). PPCR81258: 14 postcodes around DL14 0EA, 09:00–13:30 UTC on 17 Dec.
