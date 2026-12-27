/**
 * The sidebar's Changelog, newest first. What qualifies for an entry, and how to
 * word it, is in "Changelog rules" in AGENTS.md.
 */
export interface ChangelogEntry {
  /** Release day, YYYY-MM-DD. "Seen" tracks it with the line count: a newer top date, or a new line under it, is news. */
  date: string;
  changes: string[];
  /** A video or post that goes with the release. */
  link?: { label: string; href: string };
}

export const CHANGELOG: readonly ChangelogEntry[] = [
  {
    date: "2026-12-27",
    changes: [
      "An activity set can keep in-game slots empty: open the set, pick a slot and choose Keep this slot empty.",
    ],
  },
  {
    date: "2026-12-21",
    changes: [
      "An activity set saves every slot it can when one item can't be moved, instead of stopping.",
      "Equip and Save in-game make room in a full vault.",
      "Equip and Save in-game find gear you moved in-game since the page loaded.",
    ],
  },
  {
    date: "2026-12-20",
    changes: [
      "Loadouts, activity sets and Move gear can pull any weapon or armor another character is wearing.",
    ],
  },
  {
    date: "2026-12-19",
    changes: [
      "Applying a loadout counts mods already in place as done and stops at once during an activity, and an activity set skips a slot Bungie refuses.",
      "Equip and Save in-game now put in every fragment when a loadout changes your aspects.",
      "Save in-game leaves the slot alone if a weapon is gone or a mod won't stay in.",
    ],
  },
  {
    date: "2026-12-17",
    changes: [
      "Loadouts and activity sets now move armor mods between sockets even when the piece is at its energy or mod copy limit.",
    ],
  },
  {
    date: "2026-12-16",
    changes: [
      "Apply in-game keeps matching armor mods and warns when their effects may be inactive instead of skipping the activity set slot.",
      "Delete several in-game loadouts at once for the selected character from the In-game tab.",
      "Choose armor ornaments, shaders, or a saved outfit when editing an in-game loadout or activity set slot.",
      "Items stays more responsive when searching perks, refreshing inventory, and locking several items at once.",
    ],
  },
  {
    date: "2026-12-15",
    changes: [
      "Items: smoother scrolling across the vault and character grids.",
    ],
  },
  {
    date: "2026-12-14",
    changes: [
      "Delete loadouts and outfits one after another without waiting for each change to save.",
      "Apply in-game can fit larger activity sets by vaulting gear from saved slots as space runs out.",
    ],
  },
  {
    date: "2026-12-12",
    changes: [
      "Apply in-game can now make room for an activity set when a locked spare fills the last inventory slot.",
      "See which version you’re running and copy it from the Changelog header.",
    ],
  },
  {
    date: "2026-12-11",
    changes: [
      "Loadouts: an open activity set shows how many different armor pieces and weapons it uses in each slot.",
      "Apply in-game skips matching activity set slots, updates slots marked Unsure, moves missing gear, checks mod energy and verifies saves with Bungie.",
    ],
  },
  {
    date: "2026-12-10",
    changes: [
      "Loadouts: applying an activity set puts the right armor mods on each slot when slots share armor, even when a piece is near its energy limit.",
      "Loadouts: Optimize on a loadout imported from in-game or saved from Equipped now sets its stats as the targets.",
    ],
  },
  {
    date: "2026-12-09",
    changes: [
      "Stat optimizer: a Theoretical Builds card whose pieces you all own has Use in Builds, which opens Builds with the same targets, exotic, set bonuses, and fragments.",
    ],
  },
  {
    date: "2026-12-07",
    changes: [
      "Loadouts: Equip now works when an armor piece is missing, and puts on the rest.",
      "Drag your links in the sidebar to reorder them.",
      "Farm list: filter your armor by set, slot, class, and archetype.",
    ],
  },
  {
    date: "2026-12-06",
    changes: [
      "Loadouts: applying an activity set on the In-game tab runs faster, skips slots that already match, and shows live slot progress.",
      "Loadouts: drag a loadout to another slot in an activity set, or use its Move button, on the In-game tab.",
      "Loadouts: move all the gear in an activity set or in-game loadout to your character without equipping it, on the In-game tab.",
    ],
  },
  {
    date: "2026-12-03",
    changes: [
      "Faster page loads, scrolling, filtering, and hover interactions across Stat optimizer, Weapon search, Items, Armor table, Loadouts, and Farm list.",
      "Loadouts: applying an outfit on the Fashion tab dresses the armor you're wearing now, even if you changed it in-game after opening the page.",
      "Loadouts: Edit opens faster and no longer stutters or jumps partway on slower computers.",
    ],
  },
  {
    date: "2026-12-01",
    changes: [
      "Armor table: show only helmets, arms, chests, legs or class items with the Slot filter.",
      "Stat optimizer: stat maximums and Theoretical Builds work out several times faster.",
      "The app opens faster when you come back to it.",
    ],
  },
  {
    date: "2026-11-29",
    changes: [
      "Loadouts: set an ornament and shader for each armor piece in Edit, and Equip puts them on along with the mods.",
      "Loadouts: the Fashion tab saves outfits built around an exotic, to apply to whatever you're wearing or copy into a loadout with Choose outfit in Edit.",
      "Loadouts: search shaders by color, such as pink or gold, in the shader picker.",
    ],
  },
  {
    date: "2026-11-27",
    changes: [
      "Weapon search: Popularity shows which masterwork players have on each weapon.",
      "Farm list: a weapon roll with a masterwork picked, including ones already on your list, only counts as owned or dropped when your copy has that masterwork.",
    ],
  },
  {
    date: "2026-11-22",
    changes: [
      "Theoretical Builds: save builds by name in the Save menu and load them again later.",
      "Theoretical Builds: your stats and picks stay put when you reload the page.",
    ],
  },
  {
    date: "2026-11-21",
    changes: [
      "Items: search perkcombo:outlaw+killclip to find weapons that rolled both perks, one in each trait column.",
    ],
  },
  {
    date: "2026-11-14",
    changes: [
      "Loadouts: Equip checks your armor's current mods first, so mods changed in-game since the page loaded no longer get left off or block others.",
      "Items: the search button in a weapon's details opens every roll it can have in Weapon search.",
    ],
  },
  {
    date: "2026-11-13",
    changes: [
      "Items: search is:oncurrentchar or is:onwarlock (onhunter, ontitan) to find what a character holds.",
      "Items: typing in the search box no longer lags.",
    ],
  },
  {
    date: "2026-11-12",
    changes: [
      "Weapon search: pattern:incomplete and pattern:complete find craftable weapons by your own pattern progress.",
      "Weapon search: raid Adept weapons can go on the Farm list, since they can't be crafted.",
    ],
  },
  {
    date: "2026-11-11",
    changes: [
      "Items and Weapon search: craftable weapons show how many of their patterns you've unlocked.",
    ],
  },
  {
    date: "2026-11-10",
    changes: [
      "Loadouts: Equipped gear at the top of the list shows what each character has on, and saves it as a loadout in one click.",
    ],
  },
  {
    date: "2026-11-09",
    changes: [
      "Optimizer: builds show up sooner, and clicks search at once instead of after a pause.",
      "Optimizer: when a target is past its max, the empty Builds list names it and sets it to the max in one click.",
      "Loadouts: the In-game tab shows what's in each character's slots and is where you build activity sets.",
      "Loadouts: Import DIM loadout in the ⋮ menu brings in a loadout from a DIM link.",
      "Loadouts: saving or applying a build now puts each tuning on the right piece when your exotic already has one on.",
    ],
  },
  {
    date: "2026-11-08",
    changes: [
      "Farm list: add weapon rolls from Weapon search and armor from Theoretical or Dream builds, and get told when one drops.",
    ],
  },
  {
    date: "2026-11-07",
    changes: [
      "Optimizer: if you have no Tier 5 armor for a slot, the empty Builds list says so and takes you to the setting that fixes it.",
      "Items: Current character now stays picked on smaller screens.",
      "Items: you can drag to your character however far down the vault you scroll.",
    ],
  },
  {
    date: "2026-11-06",
    changes: [
      "Loadouts: after Optimize, Update loadout puts a better build's armor into that loadout instead of saving a new one.",
      "Items: turn on Show ornaments in the Items settings to see each item's applied ornament.",
    ],
  },
  {
    date: "2026-11-03",
    changes: [
      "Items: Legacy columns show each character's champions and set bonuses, and can show just your current character from a dropdown by the vault tabs.",
    ],
  },
  {
    date: "2026-11-02",
    changes: [
      "Sidebar: Send feedback lets you suggest an idea as well as report a bug.",
    ],
  },
  {
    date: "2026-11-01",
    changes: [
      "Loadouts: applying a big loadout no longer stops partway and leaves the last few mods unslotted.",
      "Loadouts: Share now copies a short link.",
      "Weapon search: is: and not: filters like is:arc, is:heavy and not:exotic now match exactly.",
      "Weapon search: a word like arc or smg typed alone lists those weapons first, then name matches.",
    ],
  },
  {
    date: "2026-10-27",
    changes: [
      "Armor table: sort by one column then another from the column headers, and filter Class, Archetype, Tertiary, Tuned and Set bonus right from their headers.",
      "Loadouts: delete in-game loadouts from the More (⋮) menu.",
    ],
  },
  {
    date: "2026-10-24",
    changes: [
      "Items: pick Large, Medium or Small item tiles in the Items settings.",
      "Armor: Cleanup and the Searches column are paused for now.",
    ],
  },
  {
    date: "2026-10-19",
    changes: [
      "Optimizer: Set bonuses has a Popularity button showing the sets players wear in raids, dungeons, GM Vanguard Alerts and Conquests.",
    ],
  },
  {
    date: "2026-10-18",
    changes: [
      "Weapon search: Popularity now updates every 3 hours.",
      "Weapon search: Try most popular roll picks the trait pair players run together.",
      "Weapon search: Popularity now counts each copy once, from equipped weapons and public vaults.",
      "Weapon search: Popularity keeps a player's weapons for as long as they keep playing.",
      "Weapon search: Popularity counts the whole vault of everyone signed in to D2 Conflux.",
    ],
  },
  {
    date: "2026-10-17",
    changes: [
      "Weapon search: new two-card layout. Stats on the left, perks and mods on the right.",
      "Weapon search: weapon mods, with a stat preview on hover.",
      "Weapon search: boss DPS and total damage for about 160 weapons, under Advanced stats.",
      "Weapon search: Popularity shows the most-used PvE perks and combos. Click one to try it.",
      "Weapon search: an empty masterwork and mod socket, to see stats without one.",
      "Weapon search: every origin trait a weapon offers, like Dream Work and Tex Balanced Stock on Yeartide Apex. Khvostov 7G-02 shows all its traits too.",
    ],
  },
  {
    date: "2026-10-16",
    changes: ["Stat optimizer: faster searches with Legacy armor, legacy raid sets and artifice pieces."],
  },
  {
    date: "2026-10-15",
    changes: [
      "Items: new layout, one row per character like the in-game screen. The old one is in the search bar's gear menu.",
      "Items: fixed the swapped Titan and Hunter icons.",
      "Favorite armor with the heart on Armor table rows and optimizer builds.",
      "Loadouts: a name list beside the cards. Click one to jump to it.",
      "Stat optimizer: Legacy armor moved to Advanced settings and works without Power matters.",
    ],
  },
  {
    date: "2026-10-14",
    changes: [
      "Legacy raid sets: build with Armor 2.0 raid armor, under Set bonuses.",
      "This changelog.",
      "Items: a pinned vault header with your currencies.",
      "Weapon search: fixed clicks on weapons while suggestions are open.",
      "Loadout tooltips show what mods, aspects, fragments and artifact perks do.",
    ],
  },
  {
    date: "2026-10-13",
    changes: [
      "Theoretical Builds: the Tier 5 rolls to farm for your stat targets, next to your real builds.",
      "Weapon search shows crafted-only perks, like Sticky Grenades on Tarnation.",
    ],
  },
  {
    date: "2026-10-12",
    changes: [
      "Every page works on phones.",
      "Exotic class items show both Spirit perks, and the optimizer flags pairs you don't own.",
      "Postmaster items, including tiered Distorted Engrams, all have names.",
    ],
  },
  {
    date: "2026-10-11",
    changes: [
      "Import an in-game loadout as a saved loadout from the + on Loadouts.",
      "The Armor table shows how often the optimizer's searches use each piece, with a Cleanup view.",
      "Weapon stats include the tiered masterwork bonus.",
      "Set bonuses can hide sets you own fewer than 4 pieces of.",
    ],
  },
  {
    date: "2026-10-10",
    changes: [
      "A sidebar with every tool, plus your own links.",
      "Items: move, equip, tag, compare and search all of your gear.",
      "Weapon search across every weapon in the game.",
      "Loadouts get their own page, with weapons, artifacts and in-game slot saving.",
      "Reset buttons on the optimizer's settings sections.",
    ],
    link: { label: "Watch the tour", href: "https://www.youtube.com/watch?v=3u1CGhr0BAE" },
  },
  {
    date: "2026-10-07",
    changes: ["The app is now D2 Conflux, at d2conflux.com."],
  },
  {
    date: "2026-09-26",
    changes: ["Equipping a loadout makes room from your inventory when a slot is full."],
  },
  {
    date: "2026-09-25",
    changes: ["Applying a loadout sets its mods exactly, clearing any it doesn't list."],
  },
  {
    date: "2026-09-24",
    changes: [
      "Dream build: the new Tier 5 rolls that would lift a build to higher stats.",
      "Every set's rolls by archetype, from the grid button on its Set bonuses row.",
    ],
  },
  {
    date: "2026-09-23",
    changes: ["Faster startup, and a snappier optimizer while you drag sliders."],
  },
  {
    date: "2026-09-22",
    changes: ["The optimizer finds every build that reaches your targets, and its stat maximums are exact."],
  },
  {
    date: "2026-09-21",
    changes: ["Smoother scrolling in Firefox."],
  },
  {
    date: "2026-09-19",
    changes: [
      "Build cards show what finishing the masterworks would cost.",
      "Tags on saved loadouts.",
      "Options to include legacy (Armor 2.0) and Tier 1–4 armor in builds.",
    ],
  },
  {
    date: "2026-09-15",
    changes: ["Dreamer's Bond moves into Power matters."],
  },
  {
    date: "2026-09-14",
    changes: [
      "Festival of the Lost masks count toward gear power, and can fill the helmet slot while Power matters is on.",
    ],
  },
  {
    date: "2026-09-13",
    changes: [
      "Saved loadouts: save a build, edit it, and apply it in-game.",
      "Power matters: keep builds inside a gear power range.",
    ],
  },
  {
    date: "2026-07-17",
    changes: ["Search builds without Balanced Tuning mods."],
  },
  {
    date: "2026-07-09",
    changes: [
      "Apply Current copies your equipped fragments into the optimizer.",
      "Sort the optimizer's builds.",
      "The Armor table sorts by more than one column.",
    ],
  },
  {
    date: "2026-07-08",
    changes: ["Pick Spirit perks for an exotic class item, owned or not."],
  },
  {
    date: "2026-07-03",
    changes: [
      "Long searches keep refining in the background and offer better builds when they find them.",
    ],
  },
  {
    date: "2026-07-02",
    changes: [
      "The Armor table: search, filter, sort and pin filters, plus a feed of new drops.",
      "Legacy exotics, with their artifice +3 mods.",
      "A phone layout for builds.",
      "Set bonus tooltips with each perk's description.",
    ],
  },
  {
    date: "2026-07-01",
    changes: [
      "The first release: an armor stat optimizer with tuning mods, and equipping builds in-game.",
    ],
  },
];
