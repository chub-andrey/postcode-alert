// The /test plan: every feature, in the order worth checking it. A scenario item is played
// in the sandbox by a button; a manual one is done in the bot as any person would.

export interface CheckItem {
  id: string;
  section: string;
  title: string;
  /** What to do (manual) or what to look at (scenario). */
  check: string;
  /** Scenario to play, from SCENARIOS; none for a manual check. */
  scenario?: string;
}

export const CHECKLIST: CheckItem[] = [
  // Getting started
  {
    id: "add_postcode",
    section: "Getting started",
    title: "Add a postcode",
    check:
      "Send a postcode, then a name for it. Expect the card: flood status, past floods, air, radio, and the home spot offer if on the edge of a flood area.",
  },
  {
    id: "bad_postcode",
    section: "Getting started",
    title: "Wrong postcode",
    check:
      "Send 'hello', then 'ZZ99 1ZZ'. Expect a clear 'not a postcode' and 'not found'.",
  },
  {
    id: "list_remove",
    section: "Getting started",
    title: "/list and /remove",
    check:
      "Add a second postcode, check /list, remove it with /remove. Old buttons do nothing when pressed again.",
  },
  {
    id: "help",
    section: "Getting started",
    title: "/start and /help",
    check: "Both texts read well and say the bot sends alerts on its own.",
  },
  // Floods
  {
    id: "flood_alert",
    section: "Floods",
    title: "New Flood Alert",
    scenario: "flood_alert",
    check:
      "One message: Flood Alert for the test place, EA text, what to do, the area's page, 'Source: Environment Agency'. Then a map.",
  },
  {
    id: "flood_warning",
    section: "Floods",
    title: "New Flood Warning",
    scenario: "flood_warning",
    check:
      "Flood Warning with what to do and Floodline; map; a message with the roads through the area; the river level if a gauge is near.",
  },
  {
    id: "flood_raised",
    section: "Floods",
    title: "Raised to Severe",
    scenario: "flood_raised",
    check:
      "Says the warning was raised from Flood Warning to Severe Flood Warning.",
  },
  {
    id: "flood_severe_quiet",
    section: "Floods",
    title: "Severe in quiet hours",
    scenario: "flood_severe_quiet",
    check:
      "Quiet hours are on for the test person, yet the Severe Flood Warning arrives at once.",
  },
  {
    id: "flood_quiet_held",
    section: "Floods",
    title: "Flood Warning in quiet hours",
    scenario: "flood_quiet_held",
    check:
      "Quiet hours are on: nothing should arrive, and the result should say 1 held.",
  },
  {
    id: "flood_lowered",
    section: "Floods",
    title: "Lowered",
    scenario: "flood_lowered",
    check: "Says the warning was lowered from Severe to Flood Warning.",
  },
  {
    id: "flood_removed",
    section: "Floods",
    title: "Removed",
    scenario: "flood_removed",
    check: "Says the Flood Warning was removed, with 'After a flood' advice.",
  },
  // Weather
  {
    id: "weather_yellow",
    section: "Weather",
    title: "Yellow warning",
    scenario: "weather_yellow",
    check:
      "Yellow wind warning for the test place: when, what to expect, the Met Office map link.",
  },
  {
    id: "weather_amber",
    section: "Weather",
    title: "Amber warning",
    scenario: "weather_amber",
    check: "Amber: what the level means, and wind advice.",
  },
  {
    id: "weather_red",
    section: "Weather",
    title: "Red warning",
    scenario: "weather_red",
    check: "Red: danger to life wording, 999, advice.",
  },
  {
    id: "weather_raised",
    section: "Weather",
    title: "Raised to amber",
    scenario: "weather_raised",
    check: "Says the warning was raised from yellow to amber.",
  },
  {
    id: "weather_cancelled",
    section: "Weather",
    title: "Cancelled",
    scenario: "weather_cancelled",
    check: "Says the amber warning was cancelled.",
  },
  // Cold and heat
  {
    id: "cold_amber",
    section: "Cold and heat",
    title: "Amber Cold-Health Alert",
    scenario: "cold_amber",
    check:
      "For London: dates, UKHSA text, what amber means, NHS advice (18°C), Cold Weather Payment line, region page, source.",
  },
  {
    id: "cold_raised",
    section: "Cold and heat",
    title: "Raised to red",
    scenario: "cold_raised",
    check: "Says raised from Amber to Red, with the red meaning.",
  },
  {
    id: "cold_new_dates",
    section: "Cold and heat",
    title: "New dates",
    scenario: "cold_new_dates",
    check: "Says 'new dates' and gives the later end.",
  },
  {
    id: "cold_ended",
    section: "Cold and heat",
    title: "Ended early",
    scenario: "cold_ended",
    check: "Says the Cold-Health Alert has ended.",
  },
  {
    id: "cold_yellow",
    section: "Cold and heat",
    title: "Yellow is not sent",
    scenario: "cold_yellow",
    check: "Nothing arrives (0 sent): yellow only shows in /status.",
  },
  {
    id: "heat_amber",
    section: "Cold and heat",
    title: "Amber Heat-Health Alert",
    scenario: "heat_amber",
    check: "Heat wording and NHS heat advice; no Cold Weather Payment line.",
  },
  // Power
  {
    id: "power_cut",
    section: "Power",
    title: "Power cut",
    scenario: "power_cut",
    check:
      "Power cut at the test postcode, homes off, 'not known yet', 105, radio, compensation hint.",
  },
  {
    id: "power_etr",
    section: "Power",
    title: "New restoration time",
    scenario: "power_etr",
    check: "Says when power is now expected back.",
  },
  {
    id: "power_restored",
    section: "Power",
    title: "Restored",
    scenario: "power_restored",
    check: "Says power is back.",
  },
  {
    id: "power_planned",
    section: "Power",
    title: "Planned cut tomorrow",
    scenario: "power_planned",
    check: "A planned cut tomorrow, with time and how to get ready.",
  },
  // Air and Emergency Alerts
  {
    id: "air_high",
    section: "Air and Emergency Alerts",
    title: "High air pollution",
    scenario: "air_high",
    check: "High today and tomorrow, with Defra advice.",
  },
  {
    id: "emergency",
    section: "Air and Emergency Alerts",
    title: "Emergency Alert",
    scenario: "emergency",
    check:
      "Arrives at once with the alert text and its GOV.UK page; nothing else about it later.",
  },
  // Status and help
  {
    id: "status_one",
    section: "Status and help",
    title: "/status",
    check:
      "Every block is there: floods, weather, cold or heat, power, air, radio, with update times.",
  },
  {
    id: "status_many",
    section: "Status and help",
    title: "/status with several postcodes",
    check: "With two postcodes, /status asks which one with buttons.",
  },
  {
    id: "support",
    section: "Status and help",
    title: "/support and the help button",
    check:
      "/support and 'What help can I get?' under an alert both show the help: power cut payments, Priority Services Register, flood help, Cold Weather Payment.",
  },
  {
    id: "quiet_hours",
    section: "Status and help",
    title: "/quiet",
    check:
      "/quiet shows quiet hours and what still comes at night. Pick 22:00–07:00, then Off. Old buttons do nothing when pressed again.",
  },
  // Home spot
  {
    id: "home",
    section: "Home spot",
    title: "/home",
    check:
      "/home, pick a postcode, send your location. Expect a confirmation and the flood risk of that spot.",
  },
  {
    id: "home_far",
    section: "Home spot",
    title: "Home spot too far",
    check: "Send a spot more than 2 km away: it is refused politely.",
  },
  // For you
  {
    id: "checkin",
    section: "For you",
    title: "Monthly 'all quiet'",
    scenario: "checkin",
    check:
      "The monthly check-in for someone who heard nothing for a month. Only sent 10:00–19:00 UK time.",
  },
  {
    id: "feed_down",
    section: "For you",
    title: "Feed down",
    scenario: "feed_down",
    check:
      "After three failed polls: 'Feed down: Environment Agency flood warnings' with the error.",
  },
  {
    id: "feed_back",
    section: "For you",
    title: "Feed back",
    scenario: "feed_back",
    check: "Down, then 'Feed working again'. Only the last message is sent.",
  },
  {
    id: "new_user",
    section: "For you",
    title: "New user note",
    scenario: "new_user",
    check: "'👤 New user, 1 postcode (England)…' with nothing personal.",
  },
  {
    id: "stats",
    section: "For you",
    title: "/stats",
    check:
      "Shows the week's numbers, not counting you. Anyone else gets /help.",
  },
  {
    id: "delete",
    section: "For you",
    title: "/delete (last)",
    check:
      "Asks to confirm; 'No' keeps everything; 'Yes' deletes your data. Do it last, then add your postcode again.",
  },
];

export const SECTIONS = [...new Set(CHECKLIST.map((i) => i.section))];
