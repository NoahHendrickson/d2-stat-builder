// A weapon instance's roll for the manager's detail panel: frame, perk columns (the
// equipped perk plus the options it rolled with), mods, and its live stats. Read from
// the profile's sockets (305), reusable plugs (310), and stats (304) against the
// manifest's plug and stat definitions.
import type { DestinyProfileResponse } from "bungie-api-ts/destiny2";
import type { Manifest } from "@/lib/manifest/load";
import { WEAPON_STAT_NUMBERS, WEAPON_STAT_ORDER } from "@/lib/weapons/stat-order";

export interface DetailPlug {
  hash: number;
  name: string;
  icon?: string;
  description?: string;
  /** An enhanced perk (the game marks it with a gold arrow). */
  enhanced?: boolean;
}

export interface PerkColumn {
  socketIndex: number;
  /** The plug in the socket now. */
  current: DetailPlug;
  /** Everything this socket rolled with (current included), in Bungie's order. */
  options: DetailPlug[];
  /** The origin trait column. */
  origin: boolean;
  /** Plug category, e.g. "barrels", "magazines", or "frames" for the left and right traits. */
  category: string;
  /** What the game calls this column's perks ("Barrel", "Magazine", "Trait"), unenhanced. */
  typeName: string;
}

export type ModKind = "masterwork" | "mod" | "shader" | "ornament";

export interface WeaponRoll {
  frame?: DetailPlug;
  columns: PerkColumn[];
  mods: (DetailPlug & { kind: ModKind; stat?: MasterworkStat })[];
}

/** The stat a weapon is masterworked in ("Range"), from its masterwork plug. */
export interface MasterworkStat {
  hash: number;
  name: string;
}

export interface ItemStat {
  hash: number;
  name: string;
  value: number;
}

/** Plug categories of a weapon's rollable perk sockets (barrels through origin traits). */
const PERK_CATEGORIES = new Set([
  "barrels",
  "magazines",
  "magazines_gl",
  "frames",
  "origins",
  "scopes",
  "stocks",
  "grips",
  "blades",
  "guards",
  "batteries",
  "arrows",
  "tubes",
  "bowstrings",
  "hafts",
  "rails",
  "bolts",
]);
export const INTRINSIC_CATEGORY = "intrinsics";

function modKind(category: string): ModKind | undefined {
  if (category.includes("masterworks.stat")) return "masterwork";
  if (category.startsWith("v400.weapon.mod_")) return "mod";
  if (category === "shader") return "shader";
  if (category.includes("skins") || category.includes("ornament")) return "ornament";
  return undefined;
}

export function basePlugInfo(manifest: Manifest, hash: number): DetailPlug | undefined {
  const def = manifest.def("DestinyInventoryItemDefinition", hash);
  if (!def) return undefined;
  return {
    hash,
    name: def.displayProperties?.name || "Unknown",
    ...(def.displayProperties?.icon ? { icon: def.displayProperties.icon } : {}),
    ...(def.displayProperties?.description ? { description: def.displayProperties.description } : {}),
  };
}

function plugInfo(manifest: Manifest, hash: number): DetailPlug | undefined {
  const base = basePlugInfo(manifest, hash);
  if (!base) return undefined;
  const def = manifest.def("DestinyInventoryItemDefinition", hash);
  return /\benhanced\b/i.test(def?.itemTypeDisplayName ?? "") ? { ...base, enhanced: true } : base;
}

/** The stat a masterwork plug raises the most (catalysts can raise several). */
function masterworkStat(
  manifest: Manifest,
  investmentStats: readonly { statTypeHash: number; value: number }[] | undefined,
): MasterworkStat | undefined {
  let best: { statTypeHash: number; value: number } | undefined;
  for (const s of investmentStats ?? []) if (s.value > 0 && (!best || s.value > best.value)) best = s;
  if (!best) return undefined;
  const name = manifest.def("DestinyStatDefinition", best.statTypeHash)?.displayProperties?.name;
  return name ? { hash: best.statTypeHash, name } : undefined;
}

type LiveSocket = NonNullable<
  NonNullable<NonNullable<DestinyProfileResponse["itemComponents"]>["sockets"]["data"]>[string]["sockets"]
>[number];
type LivePlugs = { plugItemHash: number }[] | undefined;

/**
 * A perk column's plugs, by hash: the socket's current plug and what it can roll (the
 * reusable plugs the manifest knows), with the current one first when it isn't among
 * them. Undefined for a socket that isn't a visible perk column. The one rule both
 * `weaponRoll` (the details panel) and `weaponPerkColumns` (the armory) read columns by.
 */
function perkColumnHashes(
  manifest: Manifest,
  socket: LiveSocket,
  rolled: LivePlugs,
): { current: number; options: number[] } | undefined {
  const current = socket.plugHash;
  if (!current || socket.isVisible === false) return undefined;
  const def = manifest.def("DestinyInventoryItemDefinition", current);
  if (!def || !PERK_CATEGORIES.has(def.plug?.plugCategoryIdentifier ?? "")) return undefined;
  const options = (rolled ?? [])
    .map((p) => p.plugItemHash)
    .filter((hash) => manifest.def("DestinyInventoryItemDefinition", hash) !== undefined);
  return { current, options: options.includes(current) ? options : [current, ...options] };
}

/**
 * A weapon's perk columns by hash, for the armory: `weaponRoll`'s columns without
 * building a `DetailPlug` (name, icon, enhanced check) for every option.
 */
export function weaponPerkColumns(
  profile: DestinyProfileResponse,
  manifest: Manifest,
  instanceId: string,
): { current: number; options: number[] }[] {
  const sockets = profile.itemComponents?.sockets?.data?.[instanceId]?.sockets ?? [];
  const reusable = profile.itemComponents?.reusablePlugs?.data?.[instanceId]?.plugs;
  return sockets.flatMap((socket, i) => perkColumnHashes(manifest, socket, reusable?.[i]) ?? []);
}

/** The weapon's frame, perk columns, and mods, from its live sockets. */
export function weaponRoll(
  profile: DestinyProfileResponse,
  manifest: Manifest,
  instanceId: string,
): WeaponRoll {
  const sockets = profile.itemComponents?.sockets?.data?.[instanceId]?.sockets ?? [];
  const reusable = profile.itemComponents?.reusablePlugs?.data?.[instanceId]?.plugs ?? {};
  const roll: WeaponRoll = { columns: [], mods: [] };

  sockets.forEach((socket, socketIndex) => {
    if (!socket.plugHash || socket.isVisible === false) return;
    const def = manifest.def("DestinyInventoryItemDefinition", socket.plugHash);
    const category = def?.plug?.plugCategoryIdentifier ?? "";
    const current = plugInfo(manifest, socket.plugHash);
    if (!current) return;

    if (category === INTRINSIC_CATEGORY) {
      roll.frame ??= current;
      return;
    }
    const column = perkColumnHashes(manifest, socket, reusable[socketIndex]);
    if (column) {
      const options = column.options.map((hash) => plugInfo(manifest, hash)!);
      const typeName = (def?.itemTypeDisplayName ?? "").replace(/^enhanced\s+/i, "");
      roll.columns.push({ socketIndex, current, options, origin: category === "origins", category, typeName });
      return;
    }
    const kind = modKind(category);
    if (kind === "masterwork") {
      const stat = masterworkPlugStat(manifest, socket.plugHash);
      roll.mods.push({ ...current, kind, ...(stat ? { stat } : {}) });
    } else if (kind) roll.mods.push({ ...current, kind });
  });
  return roll;
}

/** The stat a weapon masterwork plug raises, at any tier; undefined for any other plug. */
export function masterworkPlugStat(manifest: Manifest, plugHash: number): MasterworkStat | undefined {
  const def = manifest.def("DestinyInventoryItemDefinition", plugHash);
  if (modKind(def?.plug?.plugCategoryIdentifier ?? "") !== "masterwork") return undefined;
  return masterworkStat(manifest, def?.investmentStats);
}

/**
 * Tiered weapons at full masterwork get +tier to each stat their masterwork plug lists
 * as a conditional 0 ("additional stats equal to the weapon's tier"). Bungie's live
 * stats (304) leave this out, so a Tier 5 gun read 5 short. Stat hash → investment
 * bonus; empty when it doesn't apply. Lower-tier masterwork plugs carry no conditional
 * stats, so a part-masterworked weapon gets nothing, as in-game.
 */
export function tieredMasterworkBonus(
  profile: DestinyProfileResponse,
  manifest: Manifest,
  instanceId: string,
): Map<number, number> {
  const bonus = new Map<number, number>();
  const tier = profile.itemComponents?.instances?.data?.[instanceId]?.gearTier ?? 0;
  if (tier <= 0) return bonus;
  for (const socket of profile.itemComponents?.sockets?.data?.[instanceId]?.sockets ?? []) {
    if (!socket.plugHash || socket.isEnabled === false) continue;
    const def = manifest.def("DestinyInventoryItemDefinition", socket.plugHash);
    if (!def?.plug?.plugCategoryIdentifier?.includes("weapons.masterworks.stat")) continue;
    for (const s of def.investmentStats ?? []) {
      if (s.isConditionallyActive && s.value === 0) bonus.set(s.statTypeHash, tier);
    }
  }
  return bonus;
}

/**
 * A displayed stat with `bonus` investment added, 1:1 capped at 100 on the 0–100 bars
 * the game lists (every Range, Stability, and Handling curve is 1:1). Times and counts
 * (Charge Time, a heat weapon's Cooling Efficiency) stay at the live value. So does a
 * stat at 0: its investment may sit far below (a grenade launcher's Disorienting
 * Grenades sink Blast Radius to -100, and +5 keeps it at 0).
 */
export function addInvestment(name: string, value: number, bonus: number): number {
  return WEAPON_STAT_ORDER.includes(name) && value > 0 ? Math.min(100, value + bonus) : value;
}

/**
 * The instance's stats that the game shows for weapons, in its order: the live values
 * (304) plus the tiered masterwork bonus they leave out.
 */
export function weaponStats(
  profile: DestinyProfileResponse,
  manifest: Manifest,
  instanceId: string,
): ItemStat[] {
  const stats = profile.itemComponents?.stats?.data?.[instanceId]?.stats ?? {};
  const bonus = tieredMasterworkBonus(profile, manifest, instanceId);
  const rank = (name: string) => {
    const at = WEAPON_STAT_ORDER.indexOf(name);
    if (at >= 0) return at;
    const number = WEAPON_STAT_NUMBERS.indexOf(name);
    return number >= 0 ? 100 + number : -1;
  };
  const out: ItemStat[] = [];
  for (const stat of Object.values(stats)) {
    const name = manifest.def("DestinyStatDefinition", stat.statHash)?.displayProperties?.name;
    if (!name || rank(name) < 0) continue;
    const extra = bonus.get(stat.statHash);
    const value = extra ? addInvestment(name, stat.value, extra) : stat.value;
    out.push({ hash: stat.statHash, name, value });
  }
  return out.sort((a, b) => rank(a.name) - rank(b.name));
}
