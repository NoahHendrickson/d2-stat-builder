// The socket half of the apply-loadout contract. The client sends the state each item
// should END in (its targets); the route reads every targeted item's live sockets
// overlapping staging (re-reading any missing item after equips) and works out the
// inserts from those (`planFromLive`).
//
// The client used to send the inserts themselves, diffed against the profile the page
// held, which can be minutes old. A socket that profile showed as already right was
// never sent, and a mod really on the armor but missing from it was never removed, so
// its energy blocked inserts that should have fit (NoahHendrickson/d2-conflux-feedback#9).
//
// The client still decides WHERE each mod goes (`planLoadoutPlugs` needs the manifest);
// the server only diffs and orders, with the same helpers the client planner uses.
// Runtime imports are relative so the module runs under vitest.
import { SINGLE_APPLY, type Problem } from "./apply-policy";
import type { DestinyItemSocketState } from "bungie-api-ts/destiny2";
import { planArtifactPlugs, type ArtifactPerkSocket } from "../armory/artifact-items";
import { visiblePlug } from "../armory/equipped-subclass";
import type { PlugRequest } from "../bungie/equip-server";
import { baselineEnergy, clearsLeftover } from "./energy";
import {
  diffArmorSockets,
  planSubclassGroups,
  type ApplyPlan,
  type PlanPiece,
  type PlugInfo,
  type SocketChange,
  type SubclassPlugGroup,
} from "./apply-plan";
import type { ArtifactApplyPlan } from "./artifact-apply";

export interface ArmorSocketTarget {
  index: number;
  /** The loadout's plug for this socket. Absent: the loadout leaves the socket unfilled. */
  plug?: number;
  /**
   * The socket's empty plug. An unfilled socket that holds a plug costing energy is reset
   * to it (see `clearsLeftover`); without one the socket is left alone.
   */
  empty?: number;
  /** The plug the client's copy of the profile shows. Used only when the live read fails. */
  current?: number;
}

export interface ArmorTarget {
  kind: "armor";
  itemInstanceId: string;
  /** Every mod socket the planner manages on the piece. */
  sockets: ArmorSocketTarget[];
}

/** A subclass socket group: which plugs it should hold, wherever they sit in the group. */
export interface SubclassGroupTarget extends Omit<SubclassPlugGroup, "current" | "unavailable"> {
  /** The client's copy of the group's plugs. Used only when the live read fails. */
  current?: Record<number, number>;
}

export interface SubclassTarget {
  kind: "subclass";
  itemInstanceId: string;
  groups: SubclassGroupTarget[];
}

export interface ArtifactSocketTarget {
  index: number;
  empty: number;
  /** The perk the socket should end with. Absent: it keeps what it holds (unless that perk moves). */
  plug?: number;
  /** The client's copy of the socket's perk. Used only when the live read fails. */
  current?: number;
}

export interface ArtifactTarget {
  kind: "artifact";
  itemInstanceId: string;
  /** Every perk socket on the artifact. */
  sockets: ArtifactSocketTarget[];
}

export interface CosmeticSocketTarget {
  index: number;
  /** The ornament or shader the socket should end with. */
  plug: number;
  /** The client's copy of the socket's plug. Used only when the live read fails. */
  current?: number;
  /**
   * A plug the client knows the player couldn't put back (a worn shader that isn't
   * unlocked). If the live socket still holds it, it's kept, like a protected plug.
   */
  protect?: number;
}

/**
 * A piece's ornament and shader sockets (fashion). Kept apart from its `armor` target, which
 * may name the same piece: cosmetics cost no energy, take no part in clearing leftover
 * mods, and run after every mod, subclass and artifact insert.
 */
export interface CosmeticTarget {
  kind: "cosmetic";
  itemInstanceId: string;
  sockets: CosmeticSocketTarget[];
}

export type ItemTarget = ArmorTarget | SubclassTarget | ArtifactTarget | CosmeticTarget;

export interface ApplyTargets {
  /** Armor first, then the subclass, the artifact, then fashion: the order the inserts run in. */
  items: ItemTarget[];
  /**
   * Armor energy per plug hash, for every plug with a cost that a targeted armor socket
   * can hold. The server has no manifest, and it needs these to clear a leftover it only
   * finds on the live piece and to run inserts that free energy first. Absent = free.
   */
  costs: Record<number, number>;
}

/** For a plan without fashion, or the client's guess at one: nothing is protected. */
export const NO_PROTECTED_PLUGS: ReadonlySet<number> = new Set();

/** One socket as Bungie reports it. */
export type LiveSocket = Partial<Pick<DestinyItemSocketState, "plugHash" | "isVisible" | "isEnabled">>;

export const socketInactive = (s: LiveSocket | undefined) => s?.isEnabled === false || s?.isVisible === false;
export const HIDDEN_ARMOR = "Bungie reports a hidden armor socket that cannot be changed";

/** One item as read from Bungie right before inserting. */
export interface LiveItem {
  sockets: LiveSocket[];
  energy?: { capacity: number; used: number };
  /**
   * Is it equipped on the character being dressed? Absent when that isn't known (the
   * client's copy, or Bungie didn't say). Fashion on a piece that isn't is never sent.
   */
  worn?: boolean;
  /**
   * Set by the apply route on the states it sends back: straight from Bungie's answer to
   * an insert (or worked out exactly from one), so newer than a GetItem read, which can lag.
   * An activity-set run sends these back as `known` (see known-moves.ts).
   */
  confirmed?: true;
}

/** One insert's identity within an apply. */
export const plugKey = (p: PlugRequest) => `${p.itemInstanceId}:${p.socketIndex}:${p.plugItemHash}`;

/**
 * A subclass plug (a fragment, in practice) its closed sockets hold up, so it's never sent:
 * a pick with nowhere to go, or (`clear`) the removal of one the loadout doesn't want.
 * `socketIndex` is a closed socket it waits on, not one it was planned for.
 */
export type ClosedPlug = PlugRequest & Pick<PlannedPlug, "current" | "clear">;

/** An insert the server will make, with what the socket holds before it. */
export interface PlannedPlug extends PlugRequest {
  /** The kind of target it comes from (a piece can have an armor and a cosmetic target). */
  kind: ItemTarget["kind"];
  current?: number;
  /** The insert empties the socket: a leftover mod is removed, or a perk is freed to move. */
  clear?: true;
  /** Final hash after an intermediate armor clear. Internal to the planner. */
  refill?: number;
  /** Fashion for a piece the character no longer wears: reported as skipped, never sent. */
  notWorn?: true;
}

export interface LivePlan {
  /** In the order they run. */
  plugs: PlannedPlug[];
  /** Target plugs already in their live sockets. */
  inPlace: PlugRequest[];
  /**
   * Items planned from the client's copy because Bungie didn't return them. Their plugs
   * that copy shows in place are sent anyway: only Bungie's answer can confirm them.
   */
  fromSnapshot: string[];
  /** Armor pieces whose target needs more energy than the piece has. */
  overEnergy: string[];
  /**
   * Fashion left as it is, never sent: the socket holds a plug that couldn't be put back
   * once replaced (`current`). Not a failure: the rest of the outfit still goes on.
   */
  kept: PlannedPlug[];
  /**
   * Held up by a closed socket. An aspect that opens it moves the plug to `plugs`. With
   * `plugs`, this is everything the live state lacks of the targets.
   */
  closed: ClosedPlug[];
}

/** One item's part of the plan. The `freeing` phase never exceeds starting energy, even when a move spends released energy. */
interface ItemPlan {
  freeing: PlannedPlug[];
  using: PlannedPlug[];
  inPlace: PlugRequest[];
  overEnergy?: boolean;
  kept?: PlannedPlug[];
  closed?: ClosedPlug[];
}

type Cost = (hash: number | undefined) => number;

const planned = (
  kind: ItemTarget["kind"],
  itemInstanceId: string,
  socketIndex: number,
  plugItemHash: number,
  current: number | undefined,
  clear: boolean,
): PlannedPlug => ({
  kind,
  itemInstanceId,
  socketIndex,
  plugItemHash,
  ...(current !== undefined ? { current } : {}),
  ...(clear ? { clear: true as const } : {}),
});

/** What the client's copy shows, as if Bungie had returned it (no energy: not known). */
function snapshotItem(target: ItemTarget): LiveItem {
  const sockets: LiveSocket[] = [];
  if (target.kind === "subclass") {
    for (const g of target.groups) {
      for (const [i, plugHash] of Object.entries(g.current ?? {})) sockets[Number(i)] = { plugHash };
    }
  } else {
    for (const s of target.sockets) if (s.current !== undefined) sockets[s.index] = { plugHash: s.current };
  }
  return { sockets };
}

function planArmor(target: ArmorTarget, item: LiveItem, cost: Cost, verify: boolean): ItemPlan {
  const id = target.itemInstanceId;
  const states = target.sockets.map((s) => {
    const current = item.sockets[s.index]?.plugHash || undefined;
    const desired = s.plug ?? (clearsLeftover(current, s.empty, cost) ? s.empty : current);
    const unavailable = verify && (item.sockets[s.index]?.isVisible === false || (!current && desired === s.current));
    return { index: s.index, empty: s.empty, current, desired, assigned: s.plug !== undefined, unavailable };
  });
  const changes = diffArmorSockets(states.filter(s => !s.unavailable), cost);
  const send = (c: SocketChange): PlannedPlug => ({
    ...planned("armor", id, c.index, c.desired, c.current, !!c.clear),
    ...(c.refill !== undefined ? { refill: c.refill } : {}),
  });
  let overEnergy = false;
  if (item.energy) {
    const base = baselineEnergy(item.energy, states.map((s) => s.current), cost);
    overEnergy = states.reduce((n, s) => n + cost(s.desired), base) > item.energy.capacity;
  }
  return {
    freeing: changes.freeing.map(send),
    using: changes.using.map(send),
    inPlace: changes.inPlace.map((c) => ({ itemInstanceId: id, socketIndex: c.index, plugItemHash: c.desired })),
    overEnergy,
  };
}

/**
 * Fashion: each socket gets its plug unless it already has it, or holds a plug that
 * couldn't be put back: one Bungie protects (`isProtected`) or the target's `protect`.
 * On a piece the character no longer wears, every socket is planned `notWorn`: nothing
 * there counts as in place, since it isn't what the player has on.
 */
function planCosmetic(
  target: CosmeticTarget,
  item: LiveItem,
  isProtected: (hash: number) => boolean,
): ItemPlan {
  const id = target.itemInstanceId;
  const out: Required<Omit<ItemPlan, "overEnergy" | "closed">> = { freeing: [], using: [], inPlace: [], kept: [] };
  for (const s of target.sockets) {
    const current = item.sockets[s.index]?.plugHash || undefined;
    if (item.worn === false) {
      out.using.push({ ...planned("cosmetic", id, s.index, s.plug, current, false), notWorn: true });
      continue;
    }
    if (current === s.plug) {
      out.inPlace.push({ itemInstanceId: id, socketIndex: s.index, plugItemHash: s.plug });
      continue;
    }
    const plug = planned("cosmetic", id, s.index, s.plug, current, false);
    const keep = current !== undefined && (current === s.protect || isProtected(current));
    (keep ? out.kept : out.using).push(plug);
  }
  return out;
}

function planSubclass(target: SubclassTarget, item: LiveItem): ItemPlan {
  const id = target.itemInstanceId;
  const groups = target.groups.map((g) => {
    const current: Record<number, number> = {};
    for (let i = g.start; i < g.start + g.count; i++) {
      const plug = visiblePlug(item.sockets[i]);
      if (plug) current[i] = plug;
    }
    const unavailable = Array.from({ length: g.count }, (_, i) => g.start + i)
      .filter(i => socketInactive(item.sockets[i]));
    return { ...g, current, unavailable };
  });
  const empties = new Set(groups.flatMap((g) => (g.emptyHash !== undefined ? [g.emptyHash] : [])));
  const currentAt = (i: number) => visiblePlug(item.sockets[i]);
  // Labels are the client's job; the server only needs the sockets.
  const sc = planSubclassGroups({ instanceId: id, groups }, () => undefined);
  const seated = new Set([...sc.plugs, ...sc.inPlace].map((p) => p.plugItemHash));
  // Without aspects of its own, the loadout doesn't decide which sockets are open: what
  // sits in a closed one isn't its business.
  const opensSockets = groups.some((g) => g.kind === "aspect");
  const closed = groups.flatMap((g): ClosedPlug[] => {
    const held = (i: number) => item.sockets[i]?.plugHash;
    const waiting = [...new Set(g.desired)].filter((hash) => !seated.has(hash));
    const spare = g.unavailable.filter((i) => !waiting.includes(held(i) ?? 0));
    // Picks past the group's own size have no socket here at all: the client reported those.
    const picks = waiting.flatMap((plugItemHash) => {
      const socketIndex = g.unavailable.find((i) => held(i) === plugItemHash) ?? spare.shift();
      return socketIndex === undefined ? [] : [{ itemInstanceId: id, socketIndex, plugItemHash }];
    });
    const empty = opensSockets && g.clearUnused ? g.emptyHash : undefined;
    const unwanted = empty === undefined ? [] : spare.filter((i) => held(i) && held(i) !== empty);
    return [...picks, ...unwanted.map((socketIndex) =>
      ({ itemInstanceId: id, socketIndex, plugItemHash: empty!, current: held(socketIndex), clear: true as const }))];
  });
  return {
    freeing: [],
    // In the group order the planner chose: abilities and aspects before fragments.
    using: sc.plugs.map((p) =>
      planned("subclass", id, p.socketIndex, p.plugItemHash, currentAt(p.socketIndex), empties.has(p.plugItemHash)),
    ),
    inPlace: sc.inPlace.map(({ socketIndex, plugItemHash }) => ({ itemInstanceId: id, socketIndex, plugItemHash })),
    closed,
  };
}

function planArtifact(target: ArtifactTarget, item: LiveItem): ItemPlan {
  const id = target.itemInstanceId;
  const sockets: ArtifactPerkSocket[] = target.sockets.map((s) => ({ index: s.index, options: [], emptyHash: s.empty }));
  const want: Record<number, number> = {};
  // Any perk counts, whatever its visibility: the client's rule (`artifactsForCharacter`).
  const current: Record<number, number> = {};
  for (const s of target.sockets) {
    if (s.plug !== undefined) want[s.index] = s.plug;
    const now = item.sockets[s.index]?.plugHash;
    if (now && now !== s.empty) current[s.index] = now;
  }
  const { steps, inPlace } = planArtifactPlugs(sockets, want, current);
  return {
    freeing: [],
    // Frees first, then inserts, as planArtifactPlugs ordered them.
    using: steps.map((s) => planned("artifact", id, s.socketIndex, s.plugItemHash, current[s.socketIndex], !!s.clear)),
    inPlace: inPlace.map(({ socketIndex, plugItemHash }) => ({ itemInstanceId: id, socketIndex, plugItemHash })),
  };
}

/**
 * The inserts that bring every target item to its target, from each item's live sockets
 * (`live` returns undefined for an item Bungie didn't return: it is planned from the
 * client's copy instead). Each piece first releases energy and completes moves funded
 * by those releases, then runs the rest in item order (armor, subclass, artifact, fashion): the order the
 * client planner used.
 */
export function planFromLive(
  targets: ApplyTargets,
  live: (itemInstanceId: string) => LiveItem | undefined,
  /** Plugs Bungie won't let a free insert replace (destiny2CoreSettings); fashion keeps them. */
  protectedPlugs: ReadonlySet<number>,
  policy = SINGLE_APPLY,
): LivePlan {
  const cost: Cost = (h) => (h === undefined ? 0 : (targets.costs[h] ?? 0));
  const out: LivePlan & { using: PlannedPlug[] } = {
    plugs: [],
    using: [],
    inPlace: [],
    fromSnapshot: [],
    overEnergy: [],
    kept: [],
    closed: [],
  };
  for (const target of targets.items) {
    const read = live(target.itemInstanceId);
    const item = read ?? snapshotItem(target);
    const plan =
      target.kind === "armor"
        ? planArmor(target, item, cost, policy.verify)
        : target.kind === "subclass"
          ? planSubclass(target, item)
          : target.kind === "cosmetic"
            ? planCosmetic(target, item, (h) => protectedPlugs.has(h))
            : planArtifact(target, item);
    out.plugs.push(...plan.freeing);
    out.using.push(...plan.using);
    out.kept.push(...(plan.kept ?? []));
    out.closed.push(...(plan.closed ?? []));
    if (plan.overEnergy) out.overEnergy.push(target.itemInstanceId);
    if (read) out.inPlace.push(...plan.inPlace);
    else {
      // A piece can have an armor and a cosmetic target; it was read (or not) once.
      if (!out.fromSnapshot.includes(target.itemInstanceId)) out.fromSnapshot.push(target.itemInstanceId);
      if (!policy.verify || target.kind !== "armor") {
        out.using.push(...plan.inPlace.map((p) => ({ ...p, kind: target.kind })));
      }
    }
  }
  const { using, ...plan } = out;
  return { ...plan, plugs: [...plan.plugs, ...using] };
}

/**
 * The armor half of the targets, from the client planner's result: each managed socket
 * gets the loadout mod the plan assigned it, or nothing (unfilled).
 */
export function armorTargets(pieces: readonly PlanPiece[], plan: Pick<ApplyPlan, "assigned">): ArmorTarget[] {
  return pieces
    .filter((p) => p.sockets.length > 0)
    .map((p) => ({
      kind: "armor",
      itemInstanceId: p.instanceId,
      sockets: p.sockets.map((s) => {
        const plug = plan.assigned[p.instanceId]?.[s.index];
        return {
          index: s.index,
          ...(plug !== undefined ? { plug } : {}),
          ...(s.empty !== undefined ? { empty: s.empty } : {}),
          ...(s.current !== undefined ? { current: s.current } : {}),
        };
      }),
    }));
}

/**
 * Energy costs for `ApplyTargets.costs`: every plug with a cost that the pieces' managed
 * sockets hold now, are given, or accept — so a mod the client's copy doesn't show is
 * still priced when the server meets it on the live piece.
 */
export function plugCosts(
  pieces: readonly PlanPiece[],
  targets: readonly ArmorTarget[],
  plugInfo: (hash: number) => Pick<PlugInfo, "cost"> | undefined,
): Record<number, number> {
  const out: Record<number, number> = {};
  const add = (h: number | undefined) => {
    if (h === undefined || h in out) return;
    const c = plugInfo(h)?.cost ?? 0;
    if (c > 0) out[h] = c;
  };
  for (const p of pieces) {
    for (const s of p.sockets) {
      add(s.current);
      for (const h of s.accepts ?? []) add(h);
    }
  }
  for (const t of targets) for (const s of t.sockets) add(s.plug);
  return out;
}

/** The artifact target, from the client's artifact plan (none when it can't be planned). */
export function artifactTarget(plan: ArtifactApplyPlan | undefined): ArtifactTarget | undefined {
  if (!plan?.item || !plan.sockets || !plan.target) return undefined;
  const { item, target } = plan;
  return {
    kind: "artifact",
    itemInstanceId: item.instanceId,
    sockets: plan.sockets.map((s) => ({
      index: s.index,
      empty: s.emptyHash,
      ...(target[s.index] !== undefined ? { plug: target[s.index] } : {}),
      ...(item.perks[s.index] !== undefined ? { current: item.perks[s.index] } : {}),
    })),
  };
}

/** Verify stored contents. A pre-existing armor mod may match without granting its effect. */
export function verificationProblem(
  targets: ApplyTargets, live: (id: string) => LiveItem | undefined, plan: LivePlan,
  armorWrites: ReadonlySet<string>,
): Problem {
  if (plan.fromSnapshot.length) return "Couldn't read all items from Bungie";
  if (plan.overEnergy.length) return "Armor exceeds its energy capacity";
  if (plan.kept.length) return "A protected shader would be lost";
  if (plan.plugs.length) return "Bungie still shows a different plug";
  if (plan.closed.length) return "Couldn't confirm the subclass sockets";
  for (const target of targets.items) {
    const item = live(target.itemInstanceId);
    if (!item) return "Missing item response";
    if (target.kind === "subclass") {
      // The plan compared the picks. A set also has to see every socket it saves as empty.
      const unseen = target.groups.find(g => g.clearUnused &&
        Array.from({ length: g.count }, (_, i) => item.sockets[g.start + i]).some(s => !visiblePlug(s)));
      if (unseen) return `Couldn't confirm the subclass ${unseen.kind} sockets`;
      continue;
    }
    if (target.kind === "armor" && !item.energy) return "Couldn't confirm armor energy";
    for (const s of target.sockets) {
      if (target.kind === "artifact" && s.plug === undefined) continue;
      const socket = item.sockets[s.index];
      if (!socket?.plugHash) return "An equipment socket is unreadable";
      if (s.plug && socketInactive(socket)) {
        const acceptedInactive = target.kind === "armor" && socket.plugHash === s.plug &&
          !armorWrites.has(`${target.itemInstanceId}:${s.index}`);
        if (!acceptedInactive) {
          return target.kind === "armor" && socket.isVisible === false ? HIDDEN_ARMOR : "An equipment socket is disabled";
        }
      }
      if (target.kind === "armor" && !s.plug && targets.costs[socket.plugHash]) return "A leftover mod still uses energy";
    }
  }
}
