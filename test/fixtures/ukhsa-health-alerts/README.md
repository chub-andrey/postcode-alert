# UKHSA weather-health alerts fixtures

Requests to `https://ukhsa-dashboard.data.gov.uk/api/proxy/alerts/v1/…`, the address the UKHSA data dashboard itself uses (no key). Open Government Licence v3.0, © Crown copyright.

| File                          | Request                | Saved      | Shows                                                                                                      |
| ----------------------------- | ---------------------- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| `cold-list-2026-12-17.json`   | `GET …/cold`           | 2026-12-17 | All 9 regions of England Green, last refreshed 2026-12-13T09:00:00Z.                                       |
| `cold-london-2026-12-17.json` | `GET …/cold/E12000007` | 2026-12-17 | London in detail: Green, risk score 1, the period that ended 2026-12-13, text in HTML. Times in UTC (`Z`). |
| `heat-list-2026-12-17.json`   | `GET …/heat`           | 2026-12-17 | All 9 regions Green since 2026-08-18. Times with `+01:00`.                                                 |
| `heat-london-2026-12-17.json` | `GET …/heat/E12000007` | 2026-12-17 | London heat in detail, Green.                                                                              |
| `unknown-region-500.txt`      | `GET …/cold/E99999999` | 2026-12-17 | HTTP 500, plain text "Downstream service request failed".                                                  |

No alert was in force when these were saved and the service keeps no history, so tests make yellow, amber and red alerts from these real answers by changing only `status`, `risk_score` and the dates (said in each test). When a real alert comes, save it here.
