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

const toastError = vi.fn();
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: (...args: unknown[]) => toastError(...args), info: vi.fn() },
}));
vi.mock("@/lib/auth/sign-out", () => ({ signOutForReauth: vi.fn(), handleSessionExpired: vi.fn() }));

const { applyOutfit } = await import("./apply-client");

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
/** Bungie's answer at click time: the player swapped helmets in-game after the page loaded. */
const live = {
  characters: [{ id: CHAR, classType: 1 }],
  pieces: [helmet("1001", "inventory"), helmet("1002", "equipped")],
  weapons: [],
  fashionUnlocks: new Set([SHADER]),
} as unknown as Armory;

const outfit = {
  loadout: { name: "Look", parameters: { modsByBucket: { [SLOT_BUCKETS.helmet]: [SHADER] } } },
} as unknown as SavedLoadoutData;

const sentBodies: { targets: { items: { itemInstanceId: string }[] } }[] = [];

beforeEach(() => {
  toastError.mockReset();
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
  test("dresses the piece Bungie says is worn now", async () => {
    const refreshArmory = vi.fn(async (): Promise<RefreshResult> => ({ data: live, isSuccess: true, error: null }));
    await applyOutfit({ outfit, characterId: CHAR, refreshArmory, manifest, queryClient: {} as QueryClient });
    expect(refreshArmory).toHaveBeenCalledTimes(1);
    expect(sentBodies.map((b) => b.targets.items.map((t) => t.itemInstanceId))).toEqual([["1002"]]);
  });

  test("sends nothing when Bungie can't be read", async () => {
    const refreshArmory = vi.fn(
      async (): Promise<RefreshResult> => ({ data: live, isSuccess: false, error: new Error("503") }),
    );
    const out = await applyOutfit({ outfit, characterId: CHAR, refreshArmory, manifest, queryClient: {} as QueryClient });
    expect(out).toBeNull();
    expect(sentBodies).toEqual([]);
    expect(toastError).toHaveBeenCalledWith("Couldn't read your gear from Bungie", expect.any(String));
  });
});
