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
