// Saved-loadout data model + defensive parser. The parser is the single validation
// point for everything that crosses a trust boundary: API request bodies, database
// rows, and share-link imports. Anything malformed → null (never throws).
//
// Runtime imports are relative (not `@/`) so the module also runs under vitest.
import type { DimLoadout, DimLoadoutItem } from "../dim/loadout-link";
import type { AppliedTuning, OptimizerLoadout } from "../optimizer/types";
import {
  parseLegacyArmor,
  parsePowerRange,
  type PersistedSelections,
} from "../builder/selection-storage";
import { SUBCLASSES, type Subclass } from "../armory/fragments";
import { parseRaidReqs } from "../armory/legacy-raids";
import { ARMOR_SLOTS } from "../armory/stats";
import { MAX_FASHION_PER_BUCKET, isArmorBucketHash } from "./fashion";

const ARMOR_BUCKET_COUNT = ARMOR_SLOTS.length;

export const LOADOUT_SCHEMA_VERSION = 1;

/** Size caps — keep a single row small and reject junk early. */
export const MAX_NAME_LENGTH = 120;
export const MAX_NOTES_LENGTH = 4000;
export const MAX_ITEMS = 12;
/** Also bounds how many plug inserts one apply request may carry (see apply-loadout route). */
export const MAX_MODS = 40;
export const MAX_SOCKET_OVERRIDES = 24;
export const MAX_ARTIFACT_UNLOCKS = 40;
const MAX_PLACEMENT_ITEMS = 8;
const MAX_PLACEMENT_SOCKETS = 12;
export const MAX_STAT_CONSTRAINTS = 6;
export const MAX_SET_BONUSES = 8;

/**
 * The builder state a loadout was generated from — the parts DIM's `parameters` can't
 * express. Lets "Load in builder" restore the optimizer UI exactly. It IS the builder's
 * `PersistedSelections` minus what isn't the loadout's business: the storage version,
 * the class (the DIM loadout carries it), list-display state (set filters), and
 * other subclasses' fragments. A new builder flag added to `PersistedSelections` must be
 * added to `parseBuilderSnapshot` too — the type makes the compiler say so.
 */
export type BuilderSnapshot = Omit<
  PersistedSelections,
  "version" | "classType" | "setFilters" | "fragSel"
> & {
  /** Selected fragment hashes for `activeSubclass` only. */
  fragmentHashes: number[];
};

/** What the client sends to create/update; the server adds id + timestamps. */
/** itemInstanceId → socketIndex → plug hash: where the user put each armor mod. */
export type ModPlacement = Record<string, Record<number, number>>;

export interface SavedLoadoutData {
  version: number;
  /** dim-api shape — source of truth for Open in DIM, share links, and apply. */
  loadout: DimLoadout;
  /**
   * The user's socket-by-socket mod choices (app-level; DIM only has the flat list in
   * `loadout.parameters.mods`). Apply honors these first, then auto-places the rest.
   */
  modPlacement?: ModPlacement;
  /**
   * The optimizer result the loadout was saved from (per-slot tuning/artifice picks,
   * stat breakdown), or the Edit drawer's totals for one built from live armor (see
   * `optimizerFromEditorTotals`). Absent when nothing computed totals (share import,
   * snapshot).
   */
  optimizer?: OptimizerLoadout;
  builder?: BuilderSnapshot;
  /**
   * A copy of an in-game slot kept for an activity set. The list route leaves these out
   * unless asked, so they're never shown as the player's loadouts, and the server deletes
   * one a while after no set uses it (see reconcileSetCopies).
   */
  setOnly?: true;
}

export interface SavedLoadout extends SavedLoadoutData {
  id: string;
  /** Epoch ms. */
  createdAt: number;
  updatedAt: number;
}

/**
 * A loadout from outside (a share link, an import) as one of the player's own: it never
 * comes in as an activity set's private copy, which they couldn't see or delete.
 */
export function asPlayerLoadout<T extends SavedLoadoutData | null>(data: T): T {
  if (!data?.setOnly) return data;
  const copy = { ...data };
  delete copy.setOnly;
  return copy;
}

/** Loadout data read as a saved row, for code that shows it; nothing about it is stored. */
export function transientLoadout(id: string, data: SavedLoadoutData): SavedLoadout {
  return { ...data, id, createdAt: 0, updatedAt: 0 };
}

/**
 * Prefer `cached` when it was written later. An in-flight PUT must not replace a
 * newer edit that already landed (tag vs rename racing on the same row).
 */
export function newerSavedLoadout(
  cached: SavedLoadout,
  incoming: SavedLoadout,
): SavedLoadout {
  return cached.updatedAt > incoming.updatedAt ? cached : incoming;
}

// --- primitives ---

export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const isInt = (v: unknown): v is number => Number.isInteger(v);
const isFiniteNum = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

function intArray(v: unknown, max: number): number[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  return v.every(isInt) ? (v as number[]) : null;
}

function statArray(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length !== 6 || !v.every(isFiniteNum)) return null;
  return v as number[];
}

/** JSON object keys are strings; accept numeric-looking keys and coerce. */
function intKeyedRecord(
  v: unknown,
  max: number,
  isValue: (x: unknown) => boolean,
): Record<number, number> | null {
  if (!isObj(v)) return null;
  const entries = Object.entries(v);
  if (entries.length > max) return null;
  const out: Record<number, number> = {};
  for (const [k, val] of entries) {
    const key = Number(k);
    if (!Number.isInteger(key) || !isValue(val)) return null;
    out[key] = val as number;
  }
  return out;
}

const SUBCLASS_SET = new Set<string>(SUBCLASSES);

// --- DimLoadout ---

function parseItem(v: unknown): DimLoadoutItem | null {
  if (!isObj(v) || !isInt(v.hash)) return null;
  const item: DimLoadoutItem = { hash: v.hash };
  if (v.id !== undefined) {
    if (typeof v.id !== "string" || v.id.length > 64) return null;
    item.id = v.id;
  }
  if (v.socketOverrides !== undefined) {
    const so = intKeyedRecord(v.socketOverrides, MAX_SOCKET_OVERRIDES, isInt);
    if (!so) return null;
    item.socketOverrides = so;
  }
  return item;
}

function parseItems(v: unknown): DimLoadoutItem[] | null {
  if (!Array.isArray(v) || v.length > MAX_ITEMS) return null;
  const out: DimLoadoutItem[] = [];
  for (const raw of v) {
    const item = parseItem(raw);
    if (!item) return null;
    out.push(item);
  }
  return out;
}

export function parseDimLoadout(v: unknown): DimLoadout | null {
  if (!isObj(v)) return null;
  if (typeof v.id !== "string" || v.id.length > 64) return null;
  const name = typeof v.name === "string" ? v.name.trim() : "";
  if (!name || name.length > MAX_NAME_LENGTH) return null;
  if (!isInt(v.classType) || v.classType < 0 || v.classType > 3) return null;
  const equipped = parseItems(v.equipped);
  const unequipped = parseItems(v.unequipped ?? []);
  if (!equipped || !unequipped) return null;
  if (!isObj(v.parameters)) return null;
  const p = v.parameters;
  const mods = intArray(p.mods ?? [], MAX_MODS);
  if (!mods) return null;
  if (!isInt(p.assumeArmorMasterwork)) return null;

  const loadout: DimLoadout = {
    id: v.id,
    name,
    classType: v.classType,
    equipped,
    unequipped,
    parameters: { mods, assumeArmorMasterwork: p.assumeArmorMasterwork },
  };

  if (v.notes !== undefined) {
    if (typeof v.notes !== "string" || v.notes.length > MAX_NOTES_LENGTH) return null;
    if (v.notes) loadout.notes = v.notes;
  }
  if (p.exoticArmorHash !== undefined) {
    if (!isInt(p.exoticArmorHash)) return null;
    loadout.parameters.exoticArmorHash = p.exoticArmorHash;
  }
  if (p.statConstraints !== undefined) {
    if (!Array.isArray(p.statConstraints) || p.statConstraints.length > MAX_STAT_CONSTRAINTS)
      return null;
    const out: { statHash: number; minStat: number }[] = [];
    for (const c of p.statConstraints) {
      if (!isObj(c) || !isInt(c.statHash) || !isInt(c.minStat)) return null;
      out.push({ statHash: c.statHash, minStat: c.minStat });
    }
    loadout.parameters.statConstraints = out;
  }
  if (p.setBonuses !== undefined) {
    const sb = intKeyedRecord(p.setBonuses, MAX_SET_BONUSES, (x) => x === 2 || x === 4);
    if (!sb) return null;
    loadout.parameters.setBonuses = sb;
  }
  if (p.artifactUnlocks !== undefined) {
    const a = p.artifactUnlocks;
    if (!isObj(a) || !isInt(a.seasonNumber)) return null;
    const hashes = intArray(a.unlockedItemHashes, MAX_ARTIFACT_UNLOCKS);
    if (!hashes) return null;
    loadout.parameters.artifactUnlocks = {
      unlockedItemHashes: hashes,
      seasonNumber: a.seasonNumber,
    };
  }
  if (p.modsByBucket !== undefined) {
    const mb = parseModsByBucket(p.modsByBucket);
    if (mb === null) return null;
    if (mb) loadout.parameters.modsByBucket = mb;
  }
  return loadout;
}

/**
 * Fashion (`parameters.modsByBucket`): keys are armor bucket hashes, each list holds at
 * most an ornament and a shader once repeats are dropped. Which is which needs the
 * manifest, so that's left to the readers (fashion.ts) and the DIM import. Empty lists
 * and an empty map are dropped (undefined); anything malformed is null.
 */
function parseModsByBucket(v: unknown): Record<number, number[]> | null | undefined {
  if (!isObj(v)) return null;
  const entries = Object.entries(v);
  if (entries.length > ARMOR_BUCKET_COUNT) return null;
  const out: Record<number, number[]> = {};
  for (const [k, list] of entries) {
    const bucket = Number(k);
    if (!Number.isInteger(bucket) || !isArmorBucketHash(bucket)) return null;
    const hashes = intArray(list, MAX_MODS);
    if (!hashes) return null;
    const unique = [...new Set(hashes)];
    if (unique.length > MAX_FASHION_PER_BUCKET) return null;
    if (unique.length > 0) out[bucket] = unique;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// --- OptimizerLoadout ---

function parseTuning(v: unknown): AppliedTuning | null | undefined {
  if (v === null) return null;
  if (!isObj(v)) return undefined;
  if (v.kind === "balanced") return { kind: "balanced" };
  if (v.kind === "directional" && isInt(v.plus) && isInt(v.minus))
    return { kind: "directional", plus: v.plus, minus: v.minus };
  return undefined;
}

export function parseOptimizerLoadout(v: unknown): OptimizerLoadout | null {
  if (!isObj(v)) return null;
  if (
    !Array.isArray(v.pieceIds) ||
    v.pieceIds.length !== 5 ||
    !v.pieceIds.every((id) => typeof id === "string" && id.length <= 64)
  )
    return null;
  const baseStats = statArray(v.baseStats);
  const stats = statArray(v.stats);
  const tuningBonus = statArray(v.tuningBonus);
  const modBonus = statArray(v.modBonus);
  const artificeBonus = statArray(v.artificeBonus);
  if (!baseStats || !stats || !tuningBonus || !modBonus || !artificeBonus) return null;
  if (!Array.isArray(v.tuning) || v.tuning.length !== 5) return null;
  const tuning: (AppliedTuning | null)[] = [];
  for (const t of v.tuning) {
    const parsed = parseTuning(t);
    if (parsed === undefined) return null;
    tuning.push(parsed);
  }
  if (
    !Array.isArray(v.artifice) ||
    v.artifice.length !== 5 ||
    !v.artifice.every((a) => a === null || isInt(a))
  )
    return null;
  if (!isObj(v.modsUsed) || !isInt(v.modsUsed.major) || !isInt(v.modsUsed.minor))
    return null;
  if (!isFiniteNum(v.total) || typeof v.exotic !== "boolean") return null;
  // Added after the first loadouts shipped: absent (or malformed) reads as unknown.
  const power = isInt(v.power) ? v.power : null;
  return {
    pieceIds: v.pieceIds as string[],
    baseStats,
    stats,
    tuningBonus,
    tuning,
    modBonus,
    modsUsed: { major: v.modsUsed.major, minor: v.modsUsed.minor },
    artificeBonus,
    artifice: v.artifice as (number | null)[],
    total: v.total,
    exotic: v.exotic,
    power,
  };
}

// --- BuilderSnapshot ---

export function parseBuilderSnapshot(v: unknown): BuilderSnapshot | null {
  if (!isObj(v)) return null;
  const targets = statArray(v.targets);
  if (!targets || !isInt(v.major)) return null;
  const setReqs = intKeyedRecord(v.setReqs ?? {}, MAX_SET_BONUSES, (x) => x === 2 || x === 4);
  if (!setReqs) return null;
  if (
    !(
      v.exoticName === null ||
      (typeof v.exoticName === "string" && v.exoticName.length <= MAX_NAME_LENGTH)
    )
  )
    return null;
  const ep = v.exoticPerks;
  if (!Array.isArray(ep) || ep.length !== 2 || !ep.every((x) => x === null || isInt(x)))
    return null;
  if (
    typeof v.allowTuning !== "boolean" ||
    typeof v.balancedTuning !== "boolean" ||
    typeof v.legacyExotics !== "boolean"
  )
    return null;
  if (typeof v.activeSubclass !== "string" || !SUBCLASS_SET.has(v.activeSubclass)) return null;
  const fragmentHashes = intArray(v.fragmentHashes ?? [], MAX_SOCKET_OVERRIDES);
  if (!fragmentHashes) return null;
  return {
    targets,
    major: v.major,
    setReqs: setReqs as Record<number, 2 | 4>,
    // Added after the first snapshots shipped: none when absent.
    raidReqs: parseRaidReqs(v.raidReqs),
    exoticName: v.exoticName,
    exoticPerks: [ep[0], ep[1]] as [number | null, number | null],
    allowTuning: v.allowTuning,
    balancedTuning: v.balancedTuning,
    legacyExotics: v.legacyExotics,
    // Added after the first snapshots shipped: default off when absent.
    lowerTierArmor: v.lowerTierArmor === true,
    legacyArmor: parseLegacyArmor(v),
    powerRange: parsePowerRange(v.powerRange),
    activeSubclass: v.activeSubclass as Subclass,
    fragmentHashes,
  };
}

// --- ModPlacement ---

export function parseModPlacement(v: unknown): ModPlacement | null {
  if (!isObj(v)) return null;
  const entries = Object.entries(v);
  if (entries.length > MAX_PLACEMENT_ITEMS) return null;
  const out: ModPlacement = {};
  for (const [id, sockets] of entries) {
    if (!id || id.length > 64) return null;
    const parsed = intKeyedRecord(sockets, MAX_PLACEMENT_SOCKETS, isInt);
    if (!parsed) return null;
    out[id] = parsed;
  }
  return out;
}

// --- SavedLoadout ---

/** Validate a client-supplied body (create / update / import). */
export function parseSavedLoadoutData(v: unknown): SavedLoadoutData | null {
  if (!isObj(v) || v.version !== LOADOUT_SCHEMA_VERSION) return null;
  const loadout = parseDimLoadout(v.loadout);
  if (!loadout) return null;
  const out: SavedLoadoutData = { version: LOADOUT_SCHEMA_VERSION, loadout };
  if (v.optimizer !== undefined && v.optimizer !== null) {
    const opt = parseOptimizerLoadout(v.optimizer);
    if (!opt) return null;
    out.optimizer = opt;
  }
  if (v.builder !== undefined && v.builder !== null) {
    const b = parseBuilderSnapshot(v.builder);
    if (!b) return null;
    out.builder = b;
  }
  if (v.modPlacement !== undefined && v.modPlacement !== null) {
    const mp = parseModPlacement(v.modPlacement);
    if (!mp) return null;
    if (Object.keys(mp).length > 0) out.modPlacement = mp;
  }
  if (v.setOnly === true) out.setOnly = true;
  return out;
}

/** Validate a full stored record (API response / database row). */
export function parseSavedLoadout(v: unknown): SavedLoadout | null {
  if (!isObj(v)) return null;
  const data = parseSavedLoadoutData(v);
  if (!data) return null;
  if (typeof v.id !== "string" || !v.id) return null;
  if (!isFiniteNum(v.createdAt) || !isFiniteNum(v.updatedAt)) return null;
  return { ...data, id: v.id, createdAt: v.createdAt, updatedAt: v.updatedAt };
}

/** Same alphabet as `loadoutHashtags` — letters, numbers, underscore, hyphen. */
export const MAX_TAG_LENGTH = 40;
export const MAX_TAGS = 24;
const TAG_BODY = /^[\p{L}\p{N}_-]+$/u;

/** Hashtags (`#pve`, `#raid`) from a loadout's name + notes, lower-cased and deduped. */
export function loadoutHashtags(loadout: Pick<DimLoadout, "name" | "notes">): string[] {
  return hashtagsIn(`${loadout.name} ${loadout.notes ?? ""}`);
}

/** Hashtags stored in notes only — the ones the tag menu can toggle. */
export function loadoutNotesHashtags(notes: string | undefined): string[] {
  return hashtagsIn(notes ?? "");
}

function hashtagsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|\s)#([\p{L}\p{N}_-]+)/gu)) {
    out.add(m[1].toLowerCase());
  }
  return [...out];
}

/** Strip a leading `#`, trim, lower-case. Null when empty or not a legal tag. */
function tagBody(raw: string): string | null {
  const tag = raw.trim().replace(/^#+/, "").toLowerCase();
  return tag && TAG_BODY.test(tag) ? tag : null;
}

/** `tagBody`, held to the length a new tag may be. Null when it doesn't qualify. */
export function normalizeTag(raw: string): string | null {
  const tag = tagBody(raw);
  return tag !== null && tag.length <= MAX_TAG_LENGTH ? tag : null;
}

/**
 * Remove one hashtag from a body of text, taking only the whitespace that attached
 * it: a tag between words leaves a single space behind, a tag that had a line to
 * itself takes the line. Blank lines, indentation and runs of spaces elsewhere are
 * the user's prose and are left exactly as typed.
 */
function stripTag(text: string, tag: string): string {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text
    .replace(
      new RegExp(`(^|\\s)#${escaped}(?![\\p{L}\\p{N}_-])[ \\t]*`, "giu"),
      (match: string, before: string, offset: number, whole: string) => {
        const end = offset + match.length;
        const endOfLine = end >= whole.length || whole[end] === "\n";
        if (before === "\n" || before === "\r") return endOfLine ? "" : before;
        return before === "" || endOfLine ? "" : " ";
      },
    )
    .trim();
}

export type TagEditResult =
  | { status: "applied"; loadout: DimLoadout }
  | { status: "unchanged" }
  | { status: "refused"; reason: "invalid" | "cap" | "overflow" };

/**
 * Add or remove a hashtag on a loadout. New tags are written to `loadout.notes`
 * (DIM's tag storage); removal also clears the name, because the badges, the tag
 * filter and the cap all read name + notes — a tag left in the name would keep
 * showing after the player took it off. Distinguishes a no-op from a refused edit.
 */
export function editLoadoutTag(
  loadout: DimLoadout,
  raw: string,
  present: boolean,
): TagEditResult {
  // Adding is held to MAX_TAG_LENGTH; removing is not, so a longer tag that
  // predates the limit (or arrived from DIM) can still be taken off.
  const tag = present ? normalizeTag(raw) : tagBody(raw);
  if (!tag) return { status: "refused", reason: "invalid" };
  const tags = new Set(loadoutHashtags(loadout));
  if (present) {
    if (tags.has(tag)) return { status: "unchanged" };
    if (tags.size >= MAX_TAGS) return { status: "refused", reason: "cap" };
    const notes = (loadout.notes ?? "").trimEnd();
    const next = notes ? `${notes} #${tag}` : `#${tag}`;
    if (next.length > MAX_NOTES_LENGTH) return { status: "refused", reason: "overflow" };
    return { status: "applied", loadout: { ...loadout, notes: next } };
  }

  if (!tags.has(tag)) return { status: "unchanged" };
  const notes = loadout.notes ?? "";
  const strippedNotes = stripTag(notes, tag);
  // A name that is nothing but the tag stays as it is — every loadout needs a name.
  const strippedName = stripTag(loadout.name, tag);
  const name = strippedName || loadout.name;
  if (strippedNotes === notes.trim() && name === loadout.name) {
    return { status: "unchanged" };
  }
  const next: DimLoadout = { ...loadout, name };
  if (strippedNotes) next.notes = strippedNotes;
  else delete next.notes;
  return { status: "applied", loadout: next };
}

/** `editLoadoutTag`, where a no-op or a refusal returns the same object. */
export function withLoadoutTag(loadout: DimLoadout, raw: string, present: boolean): DimLoadout {
  const result = editLoadoutTag(loadout, raw, present);
  return result.status === "applied" ? result.loadout : loadout;
}

// --- Query origin ---

/** The active subclass's DIM handoff data (undefined hash = unknown subclass/class combo). */
export interface DimSubclassInput {
  name: string;
  itemHash?: number;
  fragmentHashes: number[];
  socketStart: number;
}

/**
 * The builder configuration an optimizer query was dispatched from. The optimizer store
 * pairs it with that query's result (`shown: { result, origin }`), and a shown build's
 * actions (Save, Open in DIM) act on THIS, never on the live slider/subclass state — the
 * list stays on screen while a newer query runs, and a loadout must never mix one
 * query's stats with another's targets or fragments.
 */
export interface QueryOrigin {
  targets: number[];
  builderSnapshot?: BuilderSnapshot;
  /** Set bonuses the query's pool could satisfy — DIM export, not "Load in builder". */
  setBonuses?: Record<number, 2 | 4>;
  /** The subclass + fragments the query's stats assumed. */
  subclass?: DimSubclassInput;
  /** The class the query searched (the armor usage history keys queries on it). */
  classType?: number;
}
