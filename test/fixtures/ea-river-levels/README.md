# EA river levels (flood-monitoring API)

Saved 16 December 2026, 23:05–23:20 UK time, from https://environment.data.gov.uk/flood-monitoring (Open Government Licence, no key).

| File                                          | Request                                                                                  | What it shows                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `flood-area-031FWFSE450.json`                 | `/id/floodAreas/031FWFSE450`                                                             | River Severn in South Worcester: `riverOrSea` "River Severn", centre 52.18092, -2.22459.          |
| `flood-area-031FWFVY60.json`                  | `/id/floodAreas/031FWFVY60`                                                              | River Vyrnwy at Melverley.                                                                        |
| `stations-river-severn-near-031FWFSE450.json` | `/id/stations?parameter=level&riverName=River Severn&lat=52.18092&long=-2.22459&dist=15` | Four Severn gauges; Diglis is nearest. The list gives `stageScale` only as a link.                |
| `stations-river-vyrnwy-near-031FWFVY60.json`  | `/id/stations?parameter=level&riverName=River Vyrnwy&lat=52.75425&long=-2.98844&dist=15` | Empty: EA has no level gauge on the Vyrnwy (the gauges there are run by Natural Resources Wales). |
| `station-2085.json`                           | `/id/stations/2085`                                                                      | Diglis, with `typicalRangeLow` 0.548 and `typicalRangeHigh` 2.8.                                  |
| `readings-2085.json`                          | `/id/measures/2085-level-stage-i-15_min-mASD/readings?_sorted&_limit=12`                 | The last 12 readings, 0.779 m at 21:30 to 0.801 m at 22:51 UTC: rising slowly.                    |
