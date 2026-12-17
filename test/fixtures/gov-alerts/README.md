# GOV.UK Emergency Alerts fixtures

| File                   | Request                                   | Saved      | Shows                                                                                                                                                                                                                                                                                 |
| ---------------------- | ----------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feed-2026-12-17.atom` | `GET https://www.gov.uk/alerts/feed.atom` | 2026-12-17 | The newest 18 alerts, all stopped: service tests (English and Welsh), a WWII bomb in Plymouth, EA severe flood alerts named by flood area, red wind warnings for lists of councils (including "Bristol, City of"), and the national wildfire alerts for "Wales" and "England, Wales". |

No alert was being sent on the day, so tests make a current one from a real entry by removing its "Stopped sending at" line, which is how the feed shows an alert still being sent (see `_add_stopped_time_to_content` in alphagov/emergency-alerts-govuk, `app/render.py`).
