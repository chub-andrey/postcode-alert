# Environment Agency flood fixtures

Real responses from the EA Real Time Flood Monitoring API
(https://environment.data.gov.uk/flood-monitoring), saved on 2026-10-02.
JSON files are stored exactly as returned.

| File                                       | Request                                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `floods-active.json`                       | `GET /id/floods` (all current warnings; one Flood Alert in Cumbria at the time)    |
| `floods-2026-12-15.json`                   | `GET /id/floods` on 2026-12-15 (one Flood Alert, one "Warning no longer in force") |
| `flood-areas-near-sw1a-1aa.json`           | `GET /id/floodAreas?lat=51.50101&long=-0.141563&dist=1`                            |
| `flood-area-063FWT23WestminC.json`         | `GET /id/floodAreas/063FWT23WestminC`                                              |
| `flood-area-063FWT23WestminC-polygon.json` | `GET /id/floodAreas/063FWT23WestminC/polygon` (GeoJSON)                            |
| `flood-area-<id>-polygon.json` (7 more)    | `GET /id/floodAreas/<id>/polygon` on 2026-12-15 for the other areas near SW1A 1AA  |

Notes:

- The `lat`/`long`/`dist` filter on `/id/floodAreas` matches on the area's extent, not its outline: for SW1A 1AA with `dist=1` it returns `064FAG99SElondon`, whose polygon is 8.8 km away. It is a safe superset; the 500 m check is done in PostGIS against the real polygons.
- Distances from SW1A 1AA to each polygon (PostGIS, metres): WestminC 27, 063WAT232N 27, WestminA 569, WestminB 924, 063WAT23Central 1179, BermH 1365, 063WAT232S 1365, 064FAG99SElondon 8828.
