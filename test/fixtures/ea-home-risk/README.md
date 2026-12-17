# Environment Agency long-term flood risk and LIDAR ground height

Saved 17 December 2026. Both services are open, with no key.

| File                              | Request                                                                                                | Shows                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `rofrs-high-tewkesbury.json`      | WMS GetFeatureInfo, layer `rofrs_4band`, JSON, at 51.9960, -2.1590 (Tewkesbury, by the Avon)           | one feature, `risk_band` "High"                                              |
| `rofrs-very-low-westminster.json` | the same at 51.4945, -0.1340                                                                           | `risk_band` "Very low"                                                       |
| `rofrs-none-sw1a-1aa.json`        | the same at SW1A 1AA                                                                                   | no feature: outside the mapped bands, which the EA service shows as very low |
| `rofrs-rate-limited.html`         | the same, after a burst of requests                                                                    | the HTML page the service sends with HTTP 429                                |
| `lidar-dtm-sw1a-1aa.txt`          | WCS GetCoverage, `Lidar_Composite_Elevation_DTM_1m`, `format=text/plain`, a few metres around SW1A 1AA | a 7×6 grid of ground heights, about 6.3 m                                    |
| `lidar-dtm-sea.txt`               | the same at sea, 50.5, -1.0                                                                            | all values 0.0: no LIDAR here                                                |

RoFRS: `https://environment.data.gov.uk/geoservices/datasets/96ab4342-82c1-4095-87f1-0082e8d84ef1/wms`.
LIDAR: `https://environment.data.gov.uk/spatialdata/lidar-composite-digital-terrain-model-dtm-1m/wcs`.
