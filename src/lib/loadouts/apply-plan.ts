// Plan the socket-plug half of applying a loadout: which mod / tuning / artifice /
// fragment plug goes into which socket of which item. Pure and unit-tested; the
// caller feeds it live piece data (sockets, energy, current plugs) and manifest-derived
// plug facts, and hands the resulting actions to the server route.
//
// Works from the dim-api flat `parameters.mods` list (the loadout's source of truth)
// plus the user's optional socket-by-socket `modPlacement`: explicit placements are
// honored first, everything left is auto-placed. So it applies equally to loadouts
// saved from the builder, edited in the mod picker, and imported.
//
// The loadout is applied exactly: an energy-costing leftover in a socket the loadout
// doesn't fill is reset to its empty plug (see `clearsLeftover`), so it neither stays on
// the armor nor holds the energy the loadout's own mods need — even when some of the
// loadout's mods can't be placed. The one carve-out: 0-cost plugs (tuning, artifice)
// stay when the loadout doesn't list them, since they carry stats, not energy. The plan
// decides each socket's final plug first; the actions are the diff from what's socketed.
// Runtime imports are relative so the module runs under vitest.
import type { ArmorSocketKind } from "../armory/stats";
import { baselineEnergy, clearsLeftover } from "./energy";

export interface PlanSocket {
  index: number;
  kind: ArmorSocketKind;
  plugSetHash?: number;
  /** Auto-placement can only keep an inactive mod. Preserve explicit pins for slot comparison and verification. */
  disabled?: boolean;
  /** Currently socketed plug. */
  current?: number;
  /**
   * The socket's initial plug from its definition ("Empty Mod Socket" for mod sockets).
   * Undefined when the definition doesn't name one, so the socket is never cleared.
   */
  empty?: number;
  /** Plug hashes this socket accepts (its plug set). Undefined = judge by kind only. */
  accepts?: ReadonlySet<number>;
}

export interface PlanPiece {
  instanceId: string;
  name: string;
  sockets: PlanSocket[];
  energy?: { capacity: number; used: number };
  /** Rolled tuned stat (directional +5 target); undefined when not tunable. */
  tunedStat?: number;
  /** Exotic Tier-5 pieces expose a directional for every stat. */
  flexibleTuning?: boolean;
}

export type PlugKind = "general" | "tuning" | "artifice" | "other";

export interface PlugInfo {
  kind: PlugKind;
  name: string;
  /** Armor energy the plug costs (0 for tuning / artifice). */
  cost: number;
  /** Directional tuning: the +5 stat index. Undefined for Balanced Tuning. */
  tunedPlus?: number;
}

export interface PlugAction {
  itemInstanceId: string;
  socketIndex: number;
  plugItemHash: number;
  /** "Minor Grenade Mod → Helmet name" — for progress + error messages. */
  label: string;
}

export interface ApplyPlan {
  plugs: PlugAction[];
  /** Plugs that are already socketed exactly where they'd go. */
  inPlace: PlugAction[];
  /** Everything that couldn't be placed (armor mods and subclass plugs), as "Name: reason" lines. */
  skipped: string[];
  /**
   * The `modHashes` entries that couldn't be placed (multiset, loadout order), each with
   * its reason. Editors that rebuild `parameters.mods` from `assigned` must append these
   * so a mod that merely doesn't fit the player's CURRENT armor isn't silently dropped.
   */
  unplaced: UnplacedMod[];
  /** Final plug per (piece, socket) the plan arrives at — for previews. Empty plugs are left out. */
  placement: Record<string, Record<number, number>>;
  /** Only the sockets this plan assigned a loadout mod to (new or already correct). */
  assigned: Record<string, Record<number, number>>;
}

export interface UnplacedMod {
  hash: number;
  reason: string;
}

export interface SubclassPlan {
  instanceId: string;
  /** Abilities (Super first), then aspects, then fragments. */
  groups: SubclassPlugGroup[];
}

export interface SubclassPlugGroup {
  kind: "super" | "ability" | "aspect" | "fragment";
  start: number;
  count: number;
  current: Record<number, number>;
  desired: number[];
  emptyHash?: number;
  clearUnused?: boolean;
  unavailable?: number[];
}

export interface PlanInput {
  pieces: PlanPiece[];
  /** dim-api `parameters.mods` — every armor mod the loadout wants socketed. */
  modHashes: number[];
  plugInfo: (hash: number) => PlugInfo | undefined;
  /** Explicit socket choices (itemInstanceId → socketIndex → plug hash). */
  placements?: Record<string, Record<number, number>>;
  subclass?: SubclassPlan;
}

interface PieceState {
  piece: PlanPiece;
  /**
   * socket index → plug the plan leaves there: the loadout's mod where one is assigned,
   * otherwise the empty plug for a leftover that gets cleared, otherwise what's there now.
   */
  plugs: Map<number, number | undefined>;
  /** Sockets given a loadout mod by this plan (new or already correct) → its action label. */
  taken: Map<number, string>;
  /** Energy consumed by sockets we don't manage (baseline). */
  baseUsed: number;
}

/** A loadout mod still to place. */
interface Entry {
  hash: number;
  info: PlugInfo;
}

/** A socket a mod could go into. */
interface Seat {
  st: PieceState;
  socket: PlanSocket;
}

const GROUP_LABEL: Record<SubclassPlugGroup["kind"], string> = {
  super: "Super", ability: "Ability", aspect: "Aspect", fragment: "Fragment",
};

/**
 * Plan `input.modHashes` with the `first` mods placed before the rest, as if the user had
 * picked their sockets; the others share the energy left over. Update loadout passes the
 * build's own mods, so the stat mods that reach its targets win over the saved
 * loadout's other mods (which auto-placement would otherwise seat first: fewer
 * candidate sockets).
 */
export function planWithPriority(input: PlanInput, first: number[]): ApplyPlan {
  const own = planLoadoutPlugs({ ...input, modHashes: first });
  // Per piece, so a pinned socket doesn't drop the priority mods seated beside it.
  const placements = { ...own.assigned };
  for (const [instanceId, sockets] of Object.entries(input.placements ?? {})) {
    placements[instanceId] = { ...placements[instanceId], ...sockets };
  }
  return planLoadoutPlugs({ ...input, placements });
}

function seatMod({ st, socket }: Seat, { hash, info }: Entry) {
  st.taken.set(socket.index, `${info.name} → ${st.piece.name}`);
  st.plugs.set(socket.index, hash);
}

type PieceStates = Map<string, PieceState>;

function copySeats(states: PieceStates): PieceStates {
  return new Map([...states].map(([id, st]) => [id, { ...st, plugs: new Map(st.plugs), taken: new Map(st.taken) }]));
}

/** Search on private copies. An infeasible or exhausted search leaves the greedy result intact. */
function reseatMods(
  pinned: PieceStates, movable: Entry[],
  candidatesFor: (states: PieceStates, entry: Entry) => Seat[],
  freeEnergy: (st: PieceState) => number,
  unfilled: (socket: PlanSocket) => number | undefined,
) {
  const states = copySeats(pinned);
  let budget = 4096;
  const solve = (pending: Entry[]): boolean => {
    if (!pending.length) return true;
    if (--budget < 0) return false;
    const choices = pending.map(entry => ({ entry, seats: candidatesFor(states, entry) }));
    const { entry, seats } = choices.sort((a, b) =>
      a.seats.length - b.seats.length || b.entry.info.cost - a.entry.info.cost)[0];
    const rest = pending.filter(m => m !== entry);
    const rank = ({ socket }: Seat) => socket.current === entry.hash ? 0 : unfilled(socket) !== socket.current ? 1 : 2;
    const seen = new Set<string>();
    for (const seat of seats.sort((a, b) => rank(a) - rank(b) || freeEnergy(b.st) - freeEnergy(a.st))) {
      const { st, socket } = seat;
      const key = [st.piece.instanceId, socket.current, socket.disabled, ...rest.map(m => socket.accepts?.has(m.hash) ?? true)].join("/");
      if (seen.has(key)) continue;
      seen.add(key);
      seatMod(seat, entry);
      if (solve(rest)) return true;
      st.taken.delete(socket.index);
      st.plugs.set(socket.index, unfilled(socket));
    }
    return false;
  };
  return solve(movable) ? states : undefined;
}

export function planLoadoutPlugs(input: PlanInput): ApplyPlan {
  const { plugInfo } = input;
  const plugs: PlugAction[] = [];
  const inPlace: PlugAction[] = [];
  const skipped: string[] = [];
  const unplaced: UnplacedMod[] = [];
  const cost = (h: number | undefined) => (h === undefined ? 0 : (plugInfo(h)?.cost ?? 0));

  // Every socket starts at the plug it ends with if the loadout doesn't fill it.
  const unfilled = (s: PlanSocket) => (clearsLeftover(s.current, s.empty, cost) ? s.empty : s.current);
  let states = new Map<string, PieceState>();
  for (const piece of input.pieces) {
    states.set(piece.instanceId, {
      piece,
      plugs: new Map(piece.sockets.map((s) => [s.index, unfilled(s)])),
      taken: new Map(),
      baseUsed: baselineEnergy(piece.energy, piece.sockets.map((s) => s.current), cost),
    });
  }

  const energyUsed = (st: PieceState) => {
    let used = st.baseUsed;
    for (const h of st.plugs.values()) used += cost(h);
    return used;
  };
  const capacity = (st: PieceState) => st.piece.energy?.capacity ?? Number.POSITIVE_INFINITY;
  const freeEnergy = (st: PieceState) => capacity(st) - energyUsed(st);

  /** Can `hash` go into this socket now (kind, plug set, tuning roll, energy)? */
  const fits = (st: PieceState, socket: PlanSocket, hash: number, info: PlugInfo) => {
    if (st.taken.has(socket.index)) return false;
    if (socket.disabled && socket.current !== hash &&
        input.placements?.[st.piece.instanceId]?.[socket.index] !== hash) return false;
    if (socket.kind !== info.kind) return false;
    if (socket.accepts && !socket.accepts.has(hash)) return false;
    if (info.kind === "tuning" && info.tunedPlus !== undefined) {
      if (!(st.piece.tunedStat === info.tunedPlus || st.piece.flexibleTuning)) return false;
    }
    const after = energyUsed(st) - cost(st.plugs.get(socket.index)) + info.cost;
    return after <= capacity(st);
  };

  // Mods still to place (multiset, in loadout order).
  const remaining: Entry[] = [];
  for (const hash of input.modHashes) {
    const info = plugInfo(hash);
    if (!info) {
      skipped.push(`Unknown mod #${hash}`);
      unplaced.push({ hash, reason: "unknown mod" });
    } else remaining.push({ hash, info });
  }
  const takeRemaining = (hash: number) => {
    const i = remaining.findIndex((r) => r.hash === hash);
    if (i >= 0) remaining.splice(i, 1);
  };
  /** Seat a mod still to place: it leaves the list and the socket is spoken for. */
  const claim = (seat: Seat, entry: Entry) => {
    takeRemaining(entry.hash);
    seatMod(seat, entry);
  };

  // --- Pass 1: explicit placements — the user's picks in the mod picker, and a build's
  // own tuning seats when it is saved (see `buildTuningPlacement`).
  for (const [instanceId, sockets] of Object.entries(input.placements ?? {})) {
    const st = states.get(instanceId);
    if (!st) continue;
    for (const [idx, hash] of Object.entries(sockets)) {
      const socket = st.piece.sockets.find((s) => s.index === Number(idx));
      if (!socket) continue;
      const entry = remaining.find((r) => r.hash === hash);
      if (!entry) continue; // placement for a mod the loadout no longer lists
      if (fits(st, socket, hash, entry.info)) claim({ st, socket }, entry);
      // Otherwise leave it for auto-placement (which reports a reason if nothing fits).
    }
  }

  const skipReason = (info: PlugInfo) => {
    switch (info.kind) {
      case "general":
        return "no free mod socket with enough energy — remove other mods first";
      case "tuning":
        return info.tunedPlus === undefined ? "no tunable piece left" : "no piece tuned for that stat";
      case "artifice":
        return "no artifice piece left";
      default:
        return "no socket on this armor takes it (or not enough energy)";
    }
  };
  /** Give up on a mod no socket can take: report it and keep it for the editor. */
  const skip = (entry: Entry) => {
    takeRemaining(entry.hash);
    const reason = skipReason(entry.info);
    skipped.push(`${entry.info.name}: ${reason}`);
    unplaced.push({ hash: entry.hash, reason });
  };

  // --- Pass 2: tuning, seated as a whole. A piece has one tuning socket and a directional
  // only fits its own roll (or a flexible exotic), so placing them one at a time can
  // strand a mod: an exotic that keeps a directional a fixed-roll piece needed leaves
  // that piece empty and another directional with nowhere to go. So a (seat, mod) pair
  // is only committed while the rest can still fill as many seats as the armor allows.
  // Pairs are tried in order of preference: a mod already socketed stays where it is,
  // then directionals on their exact roll, then on flexible pieces, then Balanced.
  const seats: Seat[] = [];
  for (const st of states.values()) {
    for (const socket of st.piece.sockets) {
      if (socket.kind === "tuning" && !st.taken.has(socket.index)) seats.push({ st, socket });
    }
  }
  const tunings = remaining.filter((r) => r.info.kind === "tuning");
  // Tuning costs no energy and each seat is its own socket, so one pair never changes
  // whether another fits: the table is fixed for the whole pass.
  const takes = seats.map(({ st, socket }) => tunings.map((m) => fits(st, socket, m.hash, m.info)));
  const seatFree = seats.map(() => true);
  const modFree = tunings.map(() => true);
  /** How many of the free seats can hold a free mod at once (augmenting paths). */
  const mostSeated = (): number => {
    const holder = tunings.map(() => -1);
    const augment = (s: number, seen: boolean[]): boolean => {
      for (let m = 0; m < tunings.length; m++) {
        if (!modFree[m] || !takes[s][m] || seen[m]) continue;
        seen[m] = true;
        if (holder[m] < 0 || augment(holder[m], seen)) {
          holder[m] = s;
          return true;
        }
      }
      return false;
    };
    let count = 0;
    for (let s = 0; s < seats.length; s++) {
      if (seatFree[s] && augment(s, tunings.map(() => false))) count++;
    }
    return count;
  };
  const preference = (s: number, m: number) => {
    if (seats[s].socket.current === tunings[m].hash) return 0;
    if (tunings[m].info.tunedPlus === undefined) return 3;
    return seats[s].st.piece.flexibleTuning ? 2 : 1;
  };
  const pairs: { s: number; m: number; rank: number }[] = [];
  seats.forEach((_, s) =>
    tunings.forEach((_, m) => {
      if (takes[s][m]) pairs.push({ s, m, rank: preference(s, m) });
    }),
  );
  pairs.sort((a, b) => a.rank - b.rank);
  let toSeat = mostSeated();
  for (const { s, m } of pairs) {
    if (!seatFree[s] || !modFree[m]) continue;
    seatFree[s] = modFree[m] = false;
    if (mostSeated() < toSeat - 1) {
      seatFree[s] = modFree[m] = true; // this pair would cost another mod its seat
      continue;
    }
    toSeat--;
    claim(seats[s], tunings[m]);
  }
  for (const m of tunings.keys()) if (modFree[m]) skip(tunings[m]);

  const movable = [...remaining];
  const pinned = copySeats(states);
  const before = { skipped: skipped.length, unplaced: unplaced.length };
  // --- Pass 3: lock in mods already sitting in a matching socket, while they still fit
  // (explicit placements may have spent the energy); the rest fall through to pass 4.
  for (const entry of [...remaining]) {
    for (const st of states.values()) {
      const socket = st.piece.sockets.find(
        (s) => s.current === entry.hash && fits(st, s, entry.hash, entry.info),
      );
      if (socket) {
        claim({ st, socket }, entry);
        break;
      }
    }
  }

  // --- Pass 4: auto-place the rest, most-constrained first (fewest candidate
  // sockets), then costliest; each onto the piece with the most free energy.
  const candidatesFor = (states: PieceStates, { hash, info }: Entry) => {
    const out: Seat[] = [];
    for (const st of states.values()) {
      for (const socket of st.piece.sockets) {
        if (fits(st, socket, hash, info)) out.push({ st, socket });
      }
    }
    return out;
  };
  while (remaining.length > 0) {
    const ranked = remaining
      .map((entry) => ({ entry, candidates: candidatesFor(states, entry) }))
      .sort((a, b) => a.candidates.length - b.candidates.length || b.entry.info.cost - a.entry.info.cost);
    const { entry, candidates } = ranked[0];
    if (candidates.length === 0) {
      skip(entry);
      continue;
    }
    candidates.sort((a, b) => freeEnergy(b.st) - freeEnergy(a.st));
    claim(candidates[0], entry);
  }

  // A cheap in-place assignment can strand a slot-specific mod. Only on a miss,
  // reconsider every movable seat together, keeping pins and tuning fixed. Bound
  // the work for infeasible imports (the editor also runs this on every change).
  if (unplaced.length > before.unplaced) {
    const solution = reseatMods(pinned, movable, candidatesFor, freeEnergy, unfilled);
    if (solution) {
      states = solution;
      skipped.length = before.skipped;
      unplaced.length = before.unplaced;
    }
  }

  // Pass 5: only replace an outgoing mod once we know its socket stays unused.
  // Swapping earlier can force a later mod to spend an extra write freeing energy.
  for (const [id, st] of states) {
    for (const socket of st.piece.sockets) {
      const { index, plugSetHash, empty } = socket;
      if (!plugSetHash || !empty || socket.current !== empty || pinned.get(id)?.taken.has(index)) continue;
      const hash = st.plugs.get(index);
      const label = st.taken.get(index);
      if (!label || !hash || !cost(hash)) continue;
      const outgoing = st.piece.sockets.find(s => s.plugSetHash === plugSetHash && s.kind === socket.kind &&
        s.empty === empty && !s.disabled && !st.taken.has(s.index) && unfilled(s) !== s.current);
      if (!outgoing) continue;
      st.taken.set(outgoing.index, label);
      st.taken.delete(index);
      st.plugs.set(outgoing.index, hash);
      st.plugs.set(index, empty);
    }
  }

  // --- Armor actions: diff each socket's current plug against the plan's.
  const freeing: PlugAction[] = [];
  const using: PlugAction[] = [];
  const assigned: Record<string, Record<number, number>> = {};
  const placement: Record<string, Record<number, number>> = {};
  for (const st of states.values()) {
    const { instanceId, name } = st.piece;
    const row: Record<number, number> = (placement[instanceId] = {});
    const changes = diffArmorSockets(
      st.piece.sockets.map((socket) => {
        const desired = st.plugs.get(socket.index);
        const assignedHere = st.taken.has(socket.index);
        if (desired !== undefined && desired !== socket.empty) row[socket.index] = desired;
        if (assignedHere && desired !== undefined) (assigned[instanceId] ??= {})[socket.index] = desired;
        return { index: socket.index, current: socket.current, empty: socket.empty, desired, assigned: assignedHere };
      }),
      cost,
    );
    const action = (c: SocketChange): PlugAction => ({
      itemInstanceId: instanceId,
      socketIndex: c.index,
      plugItemHash: c.desired,
      label:
        (c.clear ? undefined : st.taken.get(c.index)) ??
        `Remove ${plugInfo(c.current!)?.name ?? `mod #${c.current}`} → ${name}`,
    });
    freeing.push(...changes.freeing.map(action));
    using.push(...changes.using.map(action));
    inPlace.push(...changes.inPlace.map(action));
  }
  plugs.push(...freeing, ...using);

  if (input.subclass) {
    const sc = planSubclassGroups(input.subclass, plugInfo);
    plugs.push(...sc.plugs);
    inPlace.push(...sc.inPlace);
    skipped.push(...sc.skipped);
  }

  return { plugs, inPlace, skipped, unplaced, placement, assigned };
}

/** One armor socket: the plug in it now and the plug the apply leaves there. */
export interface SocketState {
  index: number;
  empty?: number;
  current?: number;
  /** Undefined = leave the socket alone. */
  desired?: number;
  /** The loadout put one of its own mods here (so an unchanged socket counts as "in place"). */
  assigned: boolean;
}

export interface SocketChange {
  index: number;
  current?: number;
  desired: number;
  clear?: true;
  /** A split write first clears this socket, then refills it with this hash. */
  refill?: number;
}

/** Compare final placements only. Scheduling never changes the requested contents. */
export function diffArmorSockets(sockets: readonly SocketState[], cost: (hash: number | undefined) => number) {
  const inPlace: SocketChange[] = [];
  const changes: SocketChange[] = [];
  for (const { index, current, desired, assigned } of sockets) {
    if (desired === undefined) continue;
    const change = { index, current, desired };
    if (desired !== current) changes.push(assigned ? change : { ...change, clear: true });
    else if (assigned) inPlace.push(change);
  }
  return { inPlace, ...orderArmorWrites(changes, new Map(sockets.map(s => [s.index, s.empty])), cost) };
}

/** Release outgoing copies first. Keep the original plug for previews and track write-time cost separately. */
function orderArmorWrites(changes: SocketChange[], empty: Map<number, number | undefined>, cost: (hash?: number) => number) {
  const pending = changes.map(change => ({ change, at: change.current }));
  const freeing: SocketChange[] = [];
  const using: SocketChange[] = [];
  type Move = (typeof pending)[number];
  const delta = ({ change, at }: Move) => cost(change.desired) - cost(at);
  const ready = ({ change }: Move) => change.desired === empty.get(change.index) ||
    !pending.some(other => other.at === change.desired);
  const blocks = ({ at }: Move) => pending.some(other => other.change.desired === at);
  let spare = 0;
  while (pending.length) {
    const releasing = pending.filter(m => delta(m) <= 0);
    const next = releasing.find(ready) ?? (releasing.length
      ? pending.find(m => ready(m) && blocks(m) && delta(m) <= spare)
      : pending.find(ready));
    if (next) {
      spare -= delta(next);
      (releasing.length ? freeing : using).push(next.change);
      pending.splice(pending.indexOf(next), 1);
      continue;
    }

    // Break a cycle or free a copy needed by a cheaper replacement.
    const sources = pending.filter(m => blocks(m) && empty.get(m.change.index) !== undefined && m.at !== empty.get(m.change.index));
    const source = sources.find(m => releasing.some(n => n.change.desired === m.at)) ?? sources[0];
    if (!source) {
      // No known empty plug on a moving socket. Preserve best-effort energy order.
      for (const m of pending) (delta(m) <= 0 ? freeing : using).push(m.change);
      break;
    }
    const reset = empty.get(source.change.index)!;
    freeing.push({ ...source.change, desired: reset, clear: true, refill: source.change.desired });
    spare += cost(source.at) - cost(reset);
    source.at = reset;
  }
  return { freeing, using };
}

/**
 * Subclass plugs, group by group: keep ones already socketed; put the rest into sockets
 * holding plugs the loadout doesn't want (or nothing), lowest index first. Shared by the
 * client planner and the apply route, which runs it on the subclass's live sockets.
 */
export function planSubclassGroups(
  sc: SubclassPlan,
  plugInfo: (hash: number) => { name: string } | undefined,
): { plugs: PlugAction[]; inPlace: PlugAction[]; skipped: string[] } {
  const plugs: PlugAction[] = [];
  const inPlace: PlugAction[] = [];
  const skipped: string[] = [];
  for (const group of sc.groups) {
    const desired = [...new Set(group.desired)];
    const indices = Array.from({ length: group.count }, (_, i) => group.start + i).filter(i => !group.unavailable?.includes(i));
    const present = new Set(indices.map((i) => group.current[i]).filter(Boolean));
    const free = indices.filter((i) => {
      const cur = group.current[i];
      return !cur || !desired.includes(cur) || indices.find(j => group.current[j] === cur) !== i;
    });
    for (const hash of desired) {
      const name = plugInfo(hash)?.name ?? `${GROUP_LABEL[group.kind]} #${hash}`;
      const label = `${name} → subclass`;
      if (present.has(hash)) {
        const socketIndex = indices.find((i) => group.current[i] === hash);
        if (socketIndex !== undefined) {
          inPlace.push({ itemInstanceId: sc.instanceId, socketIndex, plugItemHash: hash, label });
        }
        continue;
      }
      const socket = free.shift();
      if (socket === undefined) {
        skipped.push(`${name}: no ${group.kind} socket left`);
        continue;
      }
      plugs.push({ itemInstanceId: sc.instanceId, socketIndex: socket, plugItemHash: hash, label });
    }
    // Only clear known live sockets; invisible slots may be locked. Keep desired
    // plugs in their current positions to avoid duplicate-plug failures on swaps.
    if (group.clearUnused && group.emptyHash !== undefined) {
      for (const socketIndex of free) {
        const current = group.current[socketIndex];
        if (!current || current === group.emptyHash) continue;
        plugs.push({ itemInstanceId: sc.instanceId, socketIndex, plugItemHash: group.emptyHash, label: `Clear ${group.kind} → subclass` });
      }
    }
  }
  return { plugs, inPlace, skipped };
}
