# OpenStreetMap roads fixtures

Road data © OpenStreetMap contributors, ODbL.

| File                                   | Request                                                                                                                                                            | Saved      | Shows                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | --------------------------------------------------------------------------------------- |
| `overpass-al2-2dy-1500m.json`          | `POST https://overpass-api.de/api/interpreter`, named ways with `highway` motorway to residential within 1500 m of AL2 2DY (51.709037, -0.316453), `out tags geom` | 2026-12-17 | 80 ways, 29 road names, e.g. Radlett Road (A5183), Shenley Lane (B5378).                |
| `overpass-busy-502.txt`                | the same endpoint                                                                                                                                                  | 2026-12-17 | HTTP 502 with a plain text "at capacity" page, which the public server sends when busy. |
| `ea-area-062WAF28UpColne-clipped.json` | the EA outline of flood alert area 062WAF28UpColne (Upper River Colne and Radlett Brook), clipped in PostGIS to -0.345,51.69 to -0.29,51.73 to keep it small       | 2026-12-17 | The real area around AL2 2DY, where a Flood Alert was in force that day.                |
