// Shared synthetic item responses, energy rules and Bungie transport for plug tests.
import { vi } from "vitest";
import type { HttpClient } from "bungie-api-ts/http";
import type { PlanPiece, PlanSocket, PlugInfo } from "../loadouts/apply-plan";
import { BungieHttpError } from "./http";

const getItem = vi.fn();
const insertSocketPlugFree = vi.fn();
vi.mock("bungie-api-ts/destiny2", () => ({
  getItem: (...args: unknown[]) => getItem(...args),
  insertSocketPlugFree: (...args: unknown[]) => insertSocketPlugFree(...args),
  transferItem: vi.fn(),
  equipItems: vi.fn(),
  getCharacter: vi.fn(),
  pullFromPostmaster: vi.fn(),
}));

// Hashes are made up; names and costs are the real mods'.
export const E_GEN = 1, E_HEAD = 2, E_CLASS = 3;
export const MINOR_SUPER = 10, MAJOR_SUPER = 11, SUPER_FONT = 20, POWERFUL_ATTRACTION = 30, CLASS_FONT = 31;
const INFO: Record<number, PlugInfo> = {
  [MINOR_SUPER]: { kind: "general", name: "Minor Super Mod", cost: 1 },
  [MAJOR_SUPER]: { kind: "general", name: "Super Mod", cost: 3 },
  [SUPER_FONT]: { kind: "other", name: "Super Font", cost: 3 },
  [POWERFUL_ATTRACTION]: { kind: "other", name: "Powerful Attraction", cost: 2 },
  [CLASS_FONT]: { kind: "other", name: "Class Font", cost: 3 },
};
export const plugInfo = (h: number) => INFO[h];
const cost = (h: number | undefined) => (h === undefined ? 0 : (INFO[h]?.cost ?? 0));

export const HELMET = "101";
export const CLOAK = "105";
export const CHARACTER = "2305843009200000000";
/** Per piece: [general socket, three slot sockets] — the Armor 3.0 layout. */
export type Gear = Record<string, { capacity: number; sockets: number[] }>;
const SLOT: Record<string, { empty: number; accepts: number[] }> = {
  [HELMET]: { empty: E_HEAD, accepts: [SUPER_FONT] },
  [CLOAK]: { empty: E_CLASS, accepts: [POWERFUL_ATTRACTION, CLASS_FONT] },
};
const used = (sockets: number[]) => sockets.reduce((n, h) => n + cost(h), 0);
export const clone = (g: Gear): Gear => structuredClone(g);

/** What the client planner sees: the page's copy of the profile. */
export function planPieces(snapshot: Gear): PlanPiece[] {
  return Object.entries(snapshot).map(([id, p]) => {
    const slot = SLOT[id];
    const sockets: PlanSocket[] = p.sockets.map((current, index) =>
      index === 0
        ? { index, kind: "general", current, empty: E_GEN, accepts: new Set([E_GEN, MINOR_SUPER, MAJOR_SUPER]) }
        : { index, kind: "other", current, empty: slot.empty, accepts: new Set([slot.empty, ...slot.accepts]) },
    );
    return { instanceId: id, name: id, sockets, energy: { capacity: p.capacity, used: used(p.sockets) } };
  });
}

/** Worn by CHARACTER unless `worn` is false (taken off in-game, still on the character). */
export const itemResponse = (p: Gear[string], worn = true) => ({
  characterId: CHARACTER,
  sockets: { data: { sockets: p.sockets.map((plugHash) => ({ plugHash, isEnabled: true, isVisible: true })) } },
  instance: { data: { isEquipped: worn, energy: { energyCapacity: p.capacity, energyUsed: used(p.sockets) } } },
});

/**
 * Bungie, holding the real sockets. `drop` makes an insert answer success without the
 * plug going in (as many times as its count says); `bareResponses` leaves the item out
 * of insert answers, so only a re-read can tell what stuck. Pieces in `takenOff` are
 * on the character but not equipped. With `lagged`, GetItem answers from that copy
 * instead, as Bungie's does for a few seconds after an insert; insert answers stay live.
 */
export function fakeBungie(
  real: Gear,
  {
    drop = new Map<string, number>(),
    bareResponses = false,
    takenOff = new Set<string>(),
    lagged,
    copyLimits = new Map<number, number>(),
  }: { drop?: Map<string, number>; bareResponses?: boolean; takenOff?: Set<string>; lagged?: Gear; copyLimits?: Map<number, number> } = {},
) {
  getItem.mockImplementation(async (_http: HttpClient, req: { itemInstanceId: string }) => {
    const p = (lagged ?? real)[req.itemInstanceId];
    if (!p) throw new BungieHttpError(200, "DestinyItemNotFound", 1623);
    return { Response: itemResponse(p, !takenOff.has(req.itemInstanceId)), ErrorCode: 1 };
  });
  insertSocketPlugFree.mockImplementation(
    async (_http: HttpClient, req: { itemId: string; plug: { socketIndex: number; plugItemHash: number } }) => {
      const p = real[req.itemId];
      const { socketIndex: i, plugItemHash: h } = req.plug;
      if (p.sockets[i] === h) throw new BungieHttpError(200, "DestinySocketAlreadyHasPlug", 1679);
      // Synthetic per-piece limits, independent of whether a real mod stacks.
      const limit = copyLimits.get(h);
      if (limit !== undefined && p.sockets.filter(hash => hash === h).length >= limit) {
        throw new BungieHttpError(200, "DestinyFailedPlugInsertionRules", 1676);
      }
      if (used(p.sockets) - cost(p.sockets[i]) + cost(h) > p.capacity) {
        throw new BungieHttpError(200, "DestinyFailedPlugInsertionRules", 1676);
      }
      const key = `${req.itemId}:${i}:${h}`;
      const drops = drop.get(key) ?? 0;
      if (drops > 0) drop.set(key, drops - 1);
      else p.sockets[i] = h;
      return { Response: bareResponses ? {} : { item: itemResponse(p) }, ErrorCode: 1 };
    },
  );
}

export const http = (() => Promise.resolve({})) as unknown as HttpClient;
export { getItem, insertSocketPlugFree };
