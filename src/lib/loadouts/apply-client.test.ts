// Applying an outfit: it dresses what the character wears now, read from Bungie at
// click time, not the page's copy (which can be minutes old).
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { Armory } from "../armory/fetch";
import type { RefreshResult } from "../armory/use-armory";
import type { Manifest } from "../manifest/load";
import { DEFAULT_ORNAMENT_HASH, DEFAULT_SHADER_HASH } from "../armory/cosmetics";
import { SLOT_BUCKETS } from "../armory/stats";
import type { SavedLoadoutData } from "./types";

vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/auth/sign-out", () => ({ signOutForReauth: vi.fn(), handleSessionExpired: vi.fn() }));

const { applyOutfit, applySavedLoadout } = await import("./apply-client");

const SHADER = 21;
const SHADER_SET = 2;
const ORNAMENT_SET = 1;
const manifest = {
  def: (table: string, hash: number | null | undefined) => {
    if (hash == null) return undefined;
    if (table === "DestinyPlugSetDefinition") {
      const sets: Record<number, number[]> = {
        [ORNAMENT_SET]: [DEFAULT_ORNAMENT_HASH],
        [SHADER_SET]: [DEFAULT_SHADER_HASH, SHADER],
      };
      return sets[hash] && { reusablePlugItems: sets[hash].map((plugItemHash) => ({ plugItemHash })) };
    }
    if (hash === SHADER) return { displayProperties: { name: "Shader" }, plug: { plugCategoryIdentifier: "shader" } };
    return undefined;
  },
} as unknown as Manifest;

const CHAR = "2305843009200000001";
const helmet = (instanceId: string, location: string) => ({
  instanceId,
  itemHash: 500,
  name: `Helm ${instanceId}`,
  slot: "helmet",
  location,
  characterId: CHAR,
  cosmeticSockets: {
    shader: { index: 4, plugHash: DEFAULT_SHADER_HASH, plugSetHash: SHADER_SET, emptyPlugHash: DEFAULT_SHADER_HASH },
    ornament: { index: 10, plugHash: DEFAULT_ORNAMENT_HASH, plugSetHash: ORNAMENT_SET, emptyPlugHash: DEFAULT_ORNAMENT_HASH },
  },
});
const armory = (worn: string, off: string) =>
  ({
    characters: [{ id: CHAR, classType: 1, subclassItems: [] }],
    pieces: [helmet(off, "inventory"), helmet(worn, "equipped")],
    weapons: [],
    fashionUnlocks: new Set([SHADER]),
  }) as unknown as Armory;
/** The page loaded with helmet 1001 on; the player then swapped to 1002 in-game. */
const page = armory("1001", "1002");
const live = armory("1002", "1001");

const outfit = {
  loadout: { name: "Look", parameters: { modsByBucket: { [SLOT_BUCKETS.helmet]: [SHADER] } } },
} as unknown as SavedLoadoutData;

const sentBodies: { targets: { items: { itemInstanceId: string }[] } }[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  sentBodies.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      sentBodies.push(JSON.parse(init.body));
      // The stream's content doesn't matter here: what was asked for does.
      return new Response(JSON.stringify({ error: "stop" }), { status: 500 });
    }),
  );
});

describe("applyOutfit", () => {
  const run = async (refreshArmory: () => Promise<RefreshResult>) => {
    const done = applyOutfit({ outfit, characterId: CHAR, armory: page, refreshArmory, manifest, queryClient: {} as QueryClient });
    await vi.runAllTimersAsync();
    await done;
    return sentBodies.map((b) => b.targets.items.map((t) => t.itemInstanceId));
  };

  test("dresses the piece Bungie says is worn now, not the page's copy", async () => {
    const refreshArmory = vi.fn(async (): Promise<RefreshResult> => ({ data: live, mintedAt: Date.now(), isSuccess: true, error: null }));
    expect(await run(refreshArmory)).toEqual([["1002"]]);
    expect(refreshArmory).toHaveBeenCalledTimes(1);
  });

  test("falls back to the page's copy when Bungie can't be read (the server checks what's worn)", async () => {
    const refreshArmory = vi.fn(async (): Promise<RefreshResult> => {
      throw new Error("503");
    });
    expect(await run(refreshArmory)).toEqual([["1001"]]);
  });
});

test("a loadout with armor missing is never saved to an in-game slot", async () => {
  const outcome = await applySavedLoadout({
    saved: outfit as never,
    resolved: { actionable: false, equippable: true, armor: [], weapons: [], missing: true },
    character: page.characters[0],
    armory: page.pieces,
    manifest,
    queryClient: {} as QueryClient,
    snapshot: { loadoutIndex: 0, nameHash: 1, iconHash: 1, colorHash: 1 },
  });
  expect(outcome).toBeNull();
  expect(sentBodies).toEqual([]);
});

test("a direct slot save sends the requested look and stops before equipping if it is locked", async () => {
  const piece = page.pieces[1];
  const ref = { hash: piece.itemHash, id: piece.instanceId };
  const request: Parameters<typeof applySavedLoadout>[0] = {
    saved: {
      ...outfit, id: "slot", createdAt: 0, updatedAt: 0,
      loadout: { ...outfit.loadout, equipped: [ref], parameters: { ...outfit.loadout.parameters, mods: [] } },
    },
    resolved: {
      actionable: true, equippable: true, missing: false, weapons: [],
      armor: [{ piece, ref, name: piece.name, slot: piece.slot, missing: false }],
    },
    character: page.characters[0], armory: page.pieces, manifest, queryClient: {} as QueryClient,
    snapshot: { loadoutIndex: 0, nameHash: 1, iconHash: 1, colorHash: 1 },
  };
  const blocked = await applySavedLoadout({ ...request, fashionUnlocks: new Set() });
  expect(blocked?.verificationError).toMatch(/isn't unlocked/);
  expect(sentBodies).toEqual([]);

  await applySavedLoadout({ ...request, fashionUnlocks: page.fashionUnlocks });
  expect(sentBodies[0]).toMatchObject({
    snapshot: request.snapshot,
    targets: { items: [{ kind: "cosmetic", itemInstanceId: piece.instanceId, sockets: [{ index: 4, plug: SHADER }] }] },
  });
});
