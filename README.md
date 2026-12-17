# PostcodeAlert

Emergency alerts for the UK, by postcode: floods, severe weather, power cuts and poor air quality.

Add the postcodes you care about (home, parents, work) and get only the alerts that affect them, with clear advice on what to do and who to call.

> **Status:** early development. Nothing is usable yet.

## What it will do

- Emergency Alerts: the government's alerts to phones, from the [GOV.UK feed](https://www.gov.uk/alerts/feed.atom), forwarded to every postcode in the area named (nation, council, county or EA flood area), through quiet hours. Tests of the service are not forwarded.
- Flood alerts and warnings from the Environment Agency
- Met Office severe weather warnings
- UKHSA Cold-Health and Heat-Health Alerts for the 9 regions of England (amber and red sent, after quiet hours; yellow shown in /status), read from the address the [UKHSA data dashboard](https://ukhsa-dashboard.data.gov.uk/weather-health-alerts) itself uses, under the Open Government Licence v3.0. Wales, Scotland and Northern Ireland have no such alerts; Met Office warnings cover them.
- Unplanned and planned power cuts from network operators
- High air pollution forecasts from DEFRA
- What to do, who to call and which local BBC radio station to tune in to
- After a new or raised flood alert, the roads within 1.5 km that run through the flood area, as they may flood or be closed and cut people off. Roads © OpenStreetMap contributors, from the public Overpass API, asked once per person and alert and kept a day; a public launch will need a hosted or own copy of the road data.
- A map of the flood area with your postcode (or home) pinned, after a new flood alert, and in /status whenever a flood or Met Office warning is in force there. Map data © OpenStreetMap contributors, tiles from tile.openstreetmap.org under the [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/); a public launch will move to a tile provider or our own tiles.

## Principles

- Alerts are rare, relevant and actionable. Noise is a bug.
- Only the postcodes you added, nothing else.
- Minimal personal data, and you can delete it at any time.
- Your home's exact spot is asked for only when it changes anything: when a postcode is on the edge of a flood area (some of its homes in the area, some not). It is optional, kept as a single point, and deleted with the postcode. Once set, flood alerts go by that spot instead of the whole postcode. The bot then also says what the Environment Agency's long-term flood risk map gives for that spot, and how its ground height (LIDAR) compares with the nearest edge of the flood area: a guide, never a promise that a home is safe.

## Development

You need Node.js 22+ and Docker (for example OrbStack or Docker Desktop).

```sh
npm ci
cp .env.example .env    # local settings; never commit .env
npm run db:up           # start PostgreSQL + PostGIS
npm run db:migrate      # create or update the tables
npm test                # tests need the database running, but no internet
```

`npm run test:mutation` runs mutation testing (StrykerJS) on the core: it makes small changes to the code, such as `<` to `<=`, and checks that some test fails for each. It is slow (about 35 minutes), so it is not part of `npm test`; the report is in `reports/mutation/index.html`.

### Try it on a real postcode

`npm run try -- "SW1A 1AA"` looks the postcode up on postcodes.io, checks it against Environment Agency flood areas and shows any current flood warnings for it. It calls the live APIs and needs the local database (`npm run db:up`).

Postcodes that show each case (checked on 15 December 2026; live warnings change):

| Postcode   | What it shows                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| `SY10 8HE` | In a wide Flood Alert area (267 m), with a live Flood Alert at the time of checking; no Flood Warning area within 1 km |
| `SY10 8HU` | Just outside a flood area (522 m): no alerts; the nearby alert is not sent                                             |
| `SW1A 1AA` | In a Flood Warning area (27 m): homes can flood; several more areas nearby                                             |
| `CF10 1EP` | Wales: flood alerts not available yet (same for `EH1 1YZ`, `BT1 5GS`)                                                  |
| `GY1 1AA`  | Exists but has no location (Channel Islands)                                                                           |
| `AB1 0AA`  | No longer in use                                                                                                       |
| `ZZ99 1ZZ` | Well-formed but does not exist                                                                                         |
| `hello`    | Not a postcode                                                                                                         |

### Poll flood warnings

`npm run poll` fetches Environment Agency flood warnings every 5 minutes, keeps the `events` table current and works out which subscribers to tell (`npm run poll -- --once` for a single run). There is no real channel yet, so the messages are printed instead of sent. It also fetches the DEFRA air quality forecast once an hour and alerts postcodes whose nearest forecast point is High or Very High today or tomorrow, then says when it improves. Power cuts from National Grid (Midlands, South West, South Wales), UK Power Networks, SSEN and Northern Powergrid are polled every 5 minutes too: postcodes in a cut get an alert, an update when the expected restoration time moves, and a message when the cut is no longer listed. Met Office weather warnings (yellow, amber and red) are polled every 2 minutes by the bot when `METOFFICE_NSWWS_API_KEY` is set in `.env` (a free Weather DataHub key): postcodes inside a warning's area get it, then any new version, a note if a redrawn area leaves them out, and a message if it is cancelled. Message texts live in `src/messages/`.

### Telegram test bot

1. Create a bot for development with [@BotFather](https://t.me/BotFather) (`/newbot`). Keep the launch username for later: a bot's username can never be changed.
2. Put its token in `.env` as `TELEGRAM_BOT_TOKEN=...`.
3. `npm run bot`, then open the bot in Telegram and press Start.

The bot sets its own description, about text and command menu on start. It also polls flood warnings every 5 minutes and sends alerts, so do not run `npm run poll` at the same time. Only one copy of the bot may run per token. Bot texts live in `src/messages/bot.ts`. Messages use Telegram's HTML formatting: a bold first line with the hazard and the place's name, the postcode and times under it, then what to do. Official texts and advice sit in quotes, and links are words rather than bare addresses. Every value from a feed or a person is escaped (`src/messages/html.ts`); if Telegram still rejects the formatting, the same message goes as plain text.

`/status` says "Power cuts: not covered in your area yet" where the postcode's network operator is one we do not read yet (SP Energy Networks, Electricity North West, Northern Ireland). The operator comes from NESO's approximate licence area boundaries in `data/network-areas.geojson` (Supported by National Energy SO Open Data).

### Emergency radio

When a postcode is in or near a flood area, its card says which ("in" only when the postcode's own point is inside the area, otherwise "near"), links to GOV.UK's long-term flood risk check, and comes with a close-up map of the nearest area around the postcode, so its edge can be seen.

Each postcode card, `/status`, power cut alerts and Severe Flood Warnings name the local BBC station to tune to if the internet or power goes down, with its FM frequency. The station comes from the place postcodes.io gives (county or district, see `src/radio/stations.ts`); the frequency is that station's transmitter with the strongest signal at the postcode, from Ofcom's transmitter list saved in `src/radio/transmitters.ts`. Run `npm run radio:check` about once a month to compare it with Ofcom's current list, and `npm run radio:check -- --write` to update it. Contains Ofcom data © Ofcom, under the Open Government Licence.

### What to do

Alerts carry short "what to do" advice from official pages (GOV.UK, Environment Agency, Met Office, Ofgem, NHS, Defra), linked to the page it comes from: flood advice per level and "After a flood" when a warning is removed; Met Office level guidance, with advice per weather type for amber and red; what to do in a power cut, getting ready for a planned one, and compensation once a fault has lasted 12 hours; air pollution advice for High and Very High. Flood, power and weather alerts, and the postcode card, have a "What help can I get?" button (also `/support`): power cut compensation, the Priority Services Register, help after a flood, Flood Re for homes in flood warning areas, and the Cold Weather Payment in its season. All texts are in `src/messages/advice.ts`. Amounts that change every year are in `src/entitlements.ts`; the bot reminds the maintainer to check them after 1 April. Once a month the bot also opens every official page the texts link to, looks for the key phrases they rest on (`src/maintainer/link-check.ts`), and tells the maintainer the result.

### River levels in flood messages

Flood Alerts and Warnings include the latest reading from the Environment Agency gauge on the flood area's own river nearest the area, with its trend over the last hour and its usual range, e.g. "📏 River Severn at Diglis: 3.10 m and rising, above its usual 0.55–2.80 m, reading at 22:51." The gauge is looked up once a month per area and the reading refreshed every round while a warning is in force, so a message never waits for EA. No line when the river has no EA gauge nearby (coastal areas, rivers gauged by Natural Resources Wales) or the reading is over two hours old.

### Quiet hours

`/quiet` shows a person's quiet hours and sets them from a few choices (22:00–07:00, 23:00–07:00, 21:00–08:00, UK time) or turns them off. In quiet hours, alerts wait until the morning; Severe Flood Warnings, red weather warnings, Emergency Alerts and a new power cut still come at once.

### Monthly check-in

Someone who has had no message from the bot for 30 days (no alert, no check-in) gets a short "all quiet" note listing the postcodes still being watched, between 10:00 and 19:00 UK time and outside their quiet hours. It is skipped while any feed is down, so it never says all is quiet when the bot cannot see.

### Flood history

The postcode card and `/status` show past flood warnings for the postcode's flood area, e.g. "56 Flood Warnings for this area since 2006, the last in December 2025". The counts come from the Environment Agency's Historic Flood Warnings archive (`data/flood-history.json`, England only, published quarterly), plus warnings the bot has seen since the archive ends. Refresh the archive with `npm run flood-history`; the bot reminds the maintainer when it is two quarters old.

### Maintainer alerts

With `MAINTAINER_TELEGRAM_CHAT_ID` set in `.env` (your own chat id with the bot), the bot messages you when a feed goes down (three failures in a row) or quiet (no success for longer than the feed allows, counting only time the bot was running, so a computer that slept does not raise it) and again when it works, once each. It also reports, at most once an hour each, a crashed round, an update it could not answer, alert messages that could not be sent, postcodes.io failing, and flood warnings whose area outline could not be fetched (nobody can get those). Once a month it also compares the saved BBC transmitter list with Ofcom's and sends the result. Without it, these go to the log only.

### Testing everything from Telegram (`/test`)

In the maintainer's chat, `/test` opens a checklist of every feature, by section, with ✅ and ❌ (a ❌ asks for a short note). Items marked ▶️ are played on the spot: the bot sets up a test place through the real onboarding (live postcodes.io and EA flood areas), replaces only the data source's HTTP answer with one built from the saved fixtures, and runs the real code from there on (parsing, the database, change detection, matching, quiet hours, the message, the map, roads and river levels). Earlier steps of a scenario run silently, so only the change being tested is sent. There are scenarios for every source: EA floods, Met Office warnings, UKHSA cold and heat alerts, UKPN power cuts, Defra air quality, GOV.UK Emergency Alerts, plus the monthly check-in, feed down and back, and the new-user note. Where a source had nothing in force when its fixtures were saved (Met Office), the answer is built from its documented fields, as in the tests. Other items are done in the bot as anyone would.

Scenarios run in a database of their own beside the working one (`<name>_sandbox`, created on start, with its own connection pool); the code refuses to reset or play anything in a database whose name does not end in `_sandbox`. The checklist's marks are kept there too. Test messages go only to the maintainer, start with `[TEST]`, and keep only the help button (other buttons would act on the working database). Nothing a scenario does reaches real users or the numbers.

### Weekly numbers

Once a week (the first time when the bot starts) the maintainer gets the numbers for the last 7 whole days: people receiving alerts, how many joined and how many blocked the bot, postcodes by country, messages sent by kind and channel, how much of the week the bot was running, and any feed whose polls failed. Days before counting began are left out (the first report only says counting has started), and time the bot was off (the computer asleep) is shown as downtime, not as broken feeds. `/stats` sends the same in the maintainer's chat; it is not in the command menu and shows `/help` to anyone else. It also says how many people used the bot themselves (opened `/status`, added or removed a postcode), and the maintainer gets a short note when someone adds their first postcode (only its country, nothing that identifies them). The maintainer's own chat is left out of every number. A person's row keeps only when they were last active; the counts (`sent_messages`, `feed_poll_days`, `user_actions`) hold no link to a person: a message is stored only as its kind, channel and time.

Other checks: `npm run lint`, `npm run typecheck`, `npm run format:check`. Stop the database with `npm run db:down`.

## Licence

MIT
