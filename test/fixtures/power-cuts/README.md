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
