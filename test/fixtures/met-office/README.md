# Met Office fixtures

Real responses from the Met Office National Severe Weather Warning Service on Weather DataHub (v1.1), saved on 2026-12-16 around 22:00 UTC, exactly as returned. Requests need an API key (`apikey` header); the key is not in these files. Crown copyright, Met Office.

| File                                 | Request                                                             | What it shows                                        |
| ------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------- |
| `feed-no-warnings-2026-12-16.xml`    | `GET https://data.hub.api.metoffice.gov.uk/nswws/v1.1/objects/feed` | The Atom feed, with its link to the current warnings |
| `issued-no-warnings-2026-12-16.json` | The feed's `rel="related"` link (`/objects/issued/<uuid>/`)         | No warnings in force anywhere in the UK that day     |

No warning was in force while these were saved, so the tests build warnings from the documented fields (`test/met-office.test.ts`). Replace them with a real saved warning when one is issued.
