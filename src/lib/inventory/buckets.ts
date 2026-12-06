import { POSTMASTER_BUCKET } from "../bungie/constants";
import type { VaultTab } from "./view-settings";

/** Inventory bucket hashes the manager lays out (DestinyInventoryBucketDefinition). */
export const BUCKETS = {
  kinetic: 1498876634,
  energy: 2465295065,
  power: 953998645,
  helmet: 3448274439,
  arms: 3551918588,
  chest: 14239492,
  legs: 20886954,
  classItem: 1585787867,
  ghost: 4023194814,
  vehicle: 2025709351,
  ships: 284967655,
  /** The equipped subclass (shown on the character, never moved). */
  subclass: 3284755031,
  consumables: 1469714392,
  modifications: 3313201758,
  /** Lost Items: character-scoped, but its items can be anything. */
  postmaster: POSTMASTER_BUCKET,
  /** The vault ("General"): every vault item reports this live bucket. */
  vault: 138197802,
} as const;

/** DestinyClass.Unknown: gear any class can use. */
export const ANY_CLASS = 3;

export interface BucketRow {
  hash: number;
  label: string;
}

export interface BucketGroup {
  label: string;
  rows: BucketRow[];
}

/** A character's weapon slots, top to bottom, as the game lists them under the subclass. */
export const WEAPON_ROWS: BucketRow[] = [
  { hash: BUCKETS.kinetic, label: "Kinetic" },
  { hash: BUCKETS.energy, label: "Energy" },
  { hash: BUCKETS.power, label: "Power" },
];

/** A character's armor slots, top to bottom. */
export const ARMOR_ROWS: BucketRow[] = [
  { hash: BUCKETS.helmet, label: "Helmet" },
  { hash: BUCKETS.arms, label: "Arms" },
  { hash: BUCKETS.chest, label: "Chest" },
  { hash: BUCKETS.legs, label: "Legs" },
  { hash: BUCKETS.classItem, label: "Class item" },
];

/** A character's general gear slots: Ghost, Sparrow, Ship. */
export const GENERAL_ROWS: BucketRow[] = [
  { hash: BUCKETS.ghost, label: "Ghost" },
  { hash: BUCKETS.vehicle, label: "Sparrow" },
  { hash: BUCKETS.ships, label: "Ship" },
];

const WEAPONS_GROUP: BucketGroup = { label: "Weapons", rows: WEAPON_ROWS };
const ARMOR_GROUP: BucketGroup = { label: "Armor", rows: ARMOR_ROWS };

/** Every movable character bucket: weapons, armor, then the rest of the gear. */
export const CHARACTER_GROUPS: BucketGroup[] = [
  WEAPONS_GROUP,
  ARMOR_GROUP,
  { label: "General", rows: GENERAL_ROWS },
];

/** A slot row in a character column, and whether it starts a group (a wider gap above it). */
export interface SlotRow {
  row: BucketRow;
  groupStart: boolean;
}

/** Every slot of a character, top to bottom, as the one-column layouts draw them. */
export const SLOT_ROWS: SlotRow[] = CHARACTER_GROUPS.flatMap((group) =>
  group.rows.map((row, i) => ({ row, groupStart: i === 0 })),
);

/** The character groups a vault tab shows: every one on All, else just its own. */
export function groupsForVaultTab(tab: VaultTab): BucketGroup[] {
  switch (tab) {
    case "all":
      return CHARACTER_GROUPS;
    case "weapons":
      return [WEAPONS_GROUP];
    case "armor":
      return [ARMOR_GROUP];
  }
}

/** The slot rows a vault tab's groups cover, in SLOT_ROWS's order. */
export function slotRowsForVaultTab(tab: VaultTab): SlotRow[] {
  if (tab === "all") return SLOT_ROWS;
  const rows = new Set(groupsForVaultTab(tab).flatMap((g) => g.rows));
  return SLOT_ROWS.filter(({ row }) => rows.has(row));
}

/** Vault sections follow the character rows; anything else lands in "Other". */
export const VAULT_GROUPS: BucketGroup[] = CHARACTER_GROUPS;

/** Account-wide inventories (not in the vault, reachable from every character). */
export const ACCOUNT_ROWS: BucketRow[] = [
  { hash: BUCKETS.consumables, label: "Consumables" },
  { hash: BUCKETS.modifications, label: "Modifications" },
];

/** Every bucket shown as its own vault row; the rest of the vault is "Other". */
export const VAULT_ROW_HASHES: ReadonlySet<number> = new Set(
  VAULT_GROUPS.flatMap((g) => g.rows.map((r) => r.hash)),
);
