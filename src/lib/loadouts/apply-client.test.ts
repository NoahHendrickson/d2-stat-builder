// Applying an outfit: it dresses what the character wears now, read from Bungie at
// click time, not the page's copy (which can be minutes old).
import { beforeEach, describe, expect, test, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { ArmoryError, type Armory } from "../armory/fetch";
import type { RefreshResult } from "../armory/use-armory";
import type { Manifest } from "../manifest/load";
import { DEFAULT_ORNAMENT_HASH, DEFAULT_SHADER_HASH } from "../armory/cosmetics";
import { BUCKETS } from "../inventory/buckets";
import { applyMoves } from "../inventory/moves";
import type { ManagerInventory } from "../inventory/build";
import { planMove } from "../bungie/move-plan";
import { SLOT_BUCKETS } from "../armory/stats";
import type { SavedLoadoutData } from "./types";
import { setSlotPolicy } from "./apply-policy";
import { resolveLoadout } from "./resolve";

vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/auth/sign-out", () => ({ signOutForReauth: vi.fn(), handleSessionExpired: vi.fn() }));

const { applyOutfit, applySavedLoadout } = await import("./apply-client");
const { toast } = await import("@/lib/toast");
const { getApplyProgress } = await import("./apply-progress");

const SHADER = 21;
const GUN = 700;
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
    resolved: { actionable: false, saveable: false, equippable: true, armor: [], weapons: [], missing: true },
    character: page.characters[0],
    armory: page.pieces,
    manifest,
    queryClient: {} as QueryClient,
    snapshot: { loadoutIndex: 0, nameHash: 1, iconHash: 1, colorHash: 1 },
  });
  expect(outcome).toBeNull();
  expect(sentBodies).toEqual([]);
});

test("a loadout whose gun was dismantled isn't saved over a slot with whatever is worn", async () => {
  const piece = page.pieces[1];
  const loadout = { ...outfit.loadout, equipped: [{ hash: piece.itemHash, id: piece.instanceId }, { hash: GUN, id: "gone" }], parameters: { mods: [], assumeArmorMasterwork: 4 } };
  const defs = { ...manifest, def: (table: string, hash: number) => hash === GUN
    ? { displayProperties: { name: "Ace" }, inventory: { bucketTypeHash: BUCKETS.kinetic } } : manifest.def(table as never, hash) } as unknown as Manifest;
  const resolved = resolveLoadout(loadout, new Map([[piece.instanceId, piece]]), defs);
  expect(resolved).toMatchObject({ actionable: true, saveable: false });
  expect(await applySavedLoadout({
    saved: { ...outfit, loadout } as never, resolved, character: page.characters[0], armory: page.pieces, manifest: defs,
    queryClient: {} as QueryClient, snapshot: { loadoutIndex: 0, nameHash: 1, iconHash: 1, colorHash: 1 },
  })).toBeNull();
  expect(sentBodies).toEqual([]);
  expect(toast.warning).toHaveBeenCalledWith("Not saved in-game", "Ace isn't in your inventory");

  // In an activity set it fails its own slot; null would read as a lost connection and end the run.
  const slot = await applySavedLoadout({
    saved: { ...outfit, loadout } as never, resolved, character: page.characters[0], armory: page.pieces, manifest: defs,
    queryClient: {} as QueryClient, quiet: true, policy: setSlotPolicy(),
    snapshot: { loadoutIndex: 0, nameHash: 1, iconHash: 1, colorHash: 1 },
  });
  expect(slot?.verificationError).toBeTruthy();
  expect(sentBodies).toEqual([]);
});

test("the card follows a plan that changes while it runs", async () => {
  const worn = page.pieces[1].instanceId;
  const plug = (plugItemHash: number) => ({ itemInstanceId: worn, socketIndex: plugItemHash, plugItemHash });
  const planned = (hash: number) => ({ ...plug(hash), kind: "subclass" });
  const events = [
    { type: "plugs-planned", plugs: [planned(1), planned(2), planned(5)], inPlace: [plug(3)] },
    { type: "plug", result: { ...plug(1), ok: true } },
    { type: "plugs-planned", plugs: [planned(1), planned(4), planned(5)], inPlace: [plug(6)] },
    ...[4, 5].map((hash) => ({ type: "plug", result: { ...plug(hash), ok: true } })),
    { type: "done", equip: [], plugs: [1, 4, 5].map((hash) => ({ ...plug(hash), ok: true })) },
  ];
  vi.mocked(fetch).mockResolvedValue(new Response(events.map((e) => JSON.stringify(e)).join("\n"), {
    headers: { "content-type": "application/x-ndjson" } }));
  await applyOutfit({ outfit, characterId: CHAR, armory: page, manifest, queryClient: {} as QueryClient,
    refreshArmory: async () => ({ data: page, mintedAt: Date.now(), isSuccess: true, error: null }) });
  const card = getApplyProgress();
  expect(card?.finished).toBe("ok");
  expect(card?.steps.map((s) => [Number(s.id.split(":").at(-1)), s.status])).toEqual([[6, "ok"], [1, "ok"], [4, "ok"], [5, "ok"]]);
});

test("a direct slot save sends the requested look and stops before equipping if it is locked", async () => {
  const piece = page.pieces[1];
  const ref = { hash: piece.itemHash, id: piece.instanceId };
  const loadout = { ...outfit.loadout, equipped: [ref], parameters: { ...outfit.loadout.parameters, mods: [] } };
  const request = {
    saved: { ...outfit, id: "slot", createdAt: 0, updatedAt: 0, loadout },
    resolved: resolveLoadout(loadout, new Map([[piece.instanceId, piece]]), manifest),
    character: page.characters[0], armory: page.pieces, manifest, queryClient: new QueryClient(),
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

test.each(["worn", "stale", "full", "refused", "lands in vault", "unread", "signed out", "signed out mid-read", "locked", "bound", "no room", "bound, saving", "refused, saving"])("release a worn weapon before transfer and equip (%s)", async scenario => {
  const saving = scenario.endsWith("saving");
  const refused = scenario.startsWith("refused");
  const full = scenario === "full";
  const manager = await import("../inventory/use-inventory");
  const { moveOps } = await import("../inventory/move-queue");
  const { runGearJob } = await import("./gear-job");
  const gun = { instanceId: "11", itemHash: 700, name: "Exotic", typeName: "Rifle", isExotic: true,
    characterId: "2", location: scenario === "stale" ? "inventory" as const : "equipped" as const, slot: "kinetic" as const };
  const item = { ...gun, key: "11", classType: 3, tierType: 6, bucketHash: BUCKETS.kinetic, locked: false, transferStatus: scenario.startsWith("bound") ? 2 : 1 };
  const spare = { ...item, key: "12", instanceId: "12", name: "Spare", locked: scenario === "locked", tierType: 5, transferStatus: 0 };
  const helm = { ...spare, key: "1001", instanceId: "1001", bucketHash: BUCKETS.helmet, classType: 1 };
  const inventory = { characters: [
    { id: CHAR, classType: 1, equipped: saving ? { [BUCKETS.helmet]: helm } : {}, inventory: {}, postmaster: [] },
    { id: "2", classType: 0, equipped: { [BUCKETS.kinetic]: item }, postmaster: [],
      inventory: { [BUCKETS.kinetic]: [spare, { ...spare, key: "13", instanceId: "13", locked: false, tierType: 6 }] } },
  ], vault: full ? { [BUCKETS.helmet]: [{ ...spare, key: "1001", instanceId: "1001", bucketHash: BUCKETS.helmet }] } : {},
    vaultCapacity: scenario === "no room" ? 0 : 1, vaultCount: full ? 1 : 0, account: {} } as unknown as ManagerInventory;
  const armor = full ? [{ ...page.pieces[1], location: "vault" as const, characterId: undefined }] : saving ? [page.pieces[1]] : [];
  const peek = vi.spyOn(manager, "peekInventory").mockImplementation(() => ({ membershipId: "1", inventory: applyMoves(inventory, moveOps.get()) }));
  const queryClient = new QueryClient();
  if (scenario === "unread") vi.spyOn(queryClient, "refetchQueries").mockRejectedValue(Error("503"));
  if (scenario === "signed out") vi.spyOn(queryClient, "refetchQueries").mockRejectedValue(new ArmoryError(401, "Sign in"));
  if (scenario === "signed out mid-read") vi.spyOn(queryClient, "refetchQueries").mockImplementation(async () => {
    peek.mockReturnValue(undefined);
    throw Error("Cancelled");
  });
  vi.mocked(fetch).mockImplementation(async (url, init) => url === "/api/bungie/move"
    ? Response.json(refused ? { ok: false, error: "Go to orbit" }
      : scenario === "lands in vault" && JSON.parse(String(init?.body)).itemId === "11" ? { ok: false, error: "Full", landed: { kind: "vault" } } : { ok: true })
    : Response.json({ error: "stop" }, { status: 500 }));
  const loadout = { ...outfit.loadout, equipped: [...armor.map(p => ({ id: p.instanceId, hash: p.itemHash })), { id: "11", hash: 700 }], parameters: { mods: [], assumeArmorMasterwork: 4 } };
  try {
    const result = await runGearJob({ kind: "equip" }, () => applySavedLoadout({
      saved: { ...outfit, id: "slot", createdAt: 0, updatedAt: 0, loadout },
      resolved: resolveLoadout(loadout, new Map(armor.map(p => [p.instanceId, p])), manifest, new Map([["11", gun]])),
      character: page.characters[0], armory: armor, weapons: [gun], manifest, queryClient,
      ...(saving ? { snapshot: { loadoutIndex: 0, nameHash: 1, iconHash: 1, colorHash: 1 } } : {}),
    }));
    const sent = vi.mocked(fetch).mock.calls.map(([url, init]) => ({ url, body: JSON.parse(String(init?.body)) }));
    const calls = sent.flatMap(({ url, body }) => url === "/api/bungie/move"
      ? planMove(body).map(step => [step.kind, body.itemId, step.characterId].join("/")) : ["apply"]);
    const stuck = { bound: /Exotic.*Cannot transfer/, "no room": /Exotic.*Vault is full/, refused: /Spare.*Go to orbit/, unread: undefined };
    if (saving) {
      expect(calls).toEqual(refused ? ["equip/12/2"] : []);
      expect(result?.verificationError).toMatch(refused ? /Go to orbit/ : /Cannot transfer/);
    } else if (scenario.startsWith("signed out")) {
      expect(calls).toEqual([]);
    } else if (scenario in stuck) {
      // The rest of the loadout still goes on; the server refuses the worn gun by itself.
      const why = stuck[scenario as keyof typeof stuck];
      expect(calls).toEqual(refused ? ["equip/12/2", "apply"] : ["apply"]);
      expect(getApplyProgress()?.notes).toEqual(why ? [expect.stringMatching(why)] : []);
    } else if (scenario === "lands in vault") {
      expect(calls.at(-1)).toBe("apply");
      expect(sent.at(-1)?.body.items).toMatchObject([{ itemInstanceId: "11", location: "vault" }]);
      expect(getApplyProgress()?.notes).toEqual([expect.stringMatching(/Full/), "Your Titan equipped Spare in place of Exotic"]);
    } else {
      expect(getApplyProgress()?.notes).toEqual(["Your Titan equipped Spare in place of Exotic"]);
      expect(calls).toEqual([...(full ? [`fromVault/1001/${CHAR}`] : []), "equip/12/2", "toVault/11/2", `fromVault/11/${CHAR}`, "apply"]);
      expect(sent.at(-1)?.body).toMatchObject({ items: loadout.equipped.map(ref => ({
        itemInstanceId: ref.id, location: "inventory", characterId: CHAR,
      })) });
    }
  } finally {
    moveOps.set([]);
    peek.mockRestore();
    vi.clearAllTimers();
  }
});

test.each(["carried elsewhere", "my slot full", "no room anywhere", "roomy vault"])("Equip makes room in a full vault before the server moves the rest (%s)", async scenario => {
  const manager = await import("../inventory/use-inventory");
  const { moveOps } = await import("../inventory/move-queue");
  const { runGearJob } = await import("./gear-job");
  const elsewhere = scenario === "carried elsewhere";
  const gun = { instanceId: "11", itemHash: GUN, name: "Rifle", typeName: "Rifle", isExotic: false, slot: "kinetic" as const,
    location: elsewhere ? "inventory" as const : "vault" as const, characterId: elsewhere ? "2" : undefined };
  const item = (key: string, bucketHash: number = BUCKETS.kinetic) => ({ ...gun, key, instanceId: key, name: key,
    classType: 3, tierType: 5, bucketHash, locked: false, transferStatus: 0 });
  const carried = scenario === "carried elsewhere" ? [] : Array.from({ length: 9 }, (_, n) => item(`spare${n}`));
  const vault = [...(elsewhere ? [] : [item("11")]), item("filler", BUCKETS.helmet)];
  const inventory = { characters: [
    { id: CHAR, classType: 1, equipped: {}, inventory: { [BUCKETS.kinetic]: carried }, postmaster: [] },
    { id: "2", classType: 0, equipped: {}, postmaster: [], inventory: {
      ...(elsewhere ? { [BUCKETS.kinetic]: [item("11")] } : {}),
      ...(scenario === "no room anywhere" ? { [BUCKETS.helmet]: Array.from({ length: 9 }, (_, n) => item(`h${n}`, BUCKETS.helmet)) } : {}),
    } },
  ], vault: { [BUCKETS.kinetic]: vault.filter(i => i.bucketHash === BUCKETS.kinetic), [BUCKETS.helmet]: vault.filter(i => i.bucketHash === BUCKETS.helmet) },
    vaultCapacity: scenario === "roomy vault" ? 10 : vault.length, vaultCount: vault.length, account: {} } as unknown as ManagerInventory;
  const peek = vi.spyOn(manager, "peekInventory").mockImplementation(() => ({ membershipId: "1", inventory: applyMoves(inventory, moveOps.get()) }));
  const queryClient = new QueryClient();
  const refetch = vi.spyOn(queryClient, "refetchQueries");
  vi.mocked(fetch).mockImplementation(async url => url === "/api/bungie/move"
    ? Response.json({ ok: true }) : Response.json({ error: "stop" }, { status: 500 }));
  const loadout = { ...outfit.loadout, equipped: [{ id: "11", hash: GUN }], parameters: { mods: [], assumeArmorMasterwork: 4 } };
  try {
    await runGearJob({ kind: "equip" }, () => applySavedLoadout({
      saved: { ...outfit, id: "slot", createdAt: 0, updatedAt: 0, loadout },
      resolved: resolveLoadout(loadout, new Map(), manifest, new Map([["11", gun]])),
      character: page.characters[0], armory: [], weapons: [gun], manifest, queryClient,
    }));
    const sent = vi.mocked(fetch).mock.calls.map(([url, init]) => ({ url, body: JSON.parse(String(init?.body)) }));
    const calls = sent.flatMap(({ url, body }) => url === "/api/bungie/move"
      ? planMove(body).map(step => [step.kind, body.itemId, step.characterId].join("/")) : ["apply"]);
    if (scenario === "carried elsewhere") {
      expect(calls).toEqual(["fromVault/filler/2", "toVault/11/2", `fromVault/11/${CHAR}`, "apply"]);
      expect(getApplyProgress()?.notes).toEqual(["Moved to another character to make room: filler"]);
    } else if (scenario === "my slot full") {
      expect(calls).toEqual(["fromVault/filler/2", `toVault/spare0/${CHAR}`, `fromVault/11/${CHAR}`, "apply"]);
      expect(sent.at(-1)?.body.items).toMatchObject([{ itemInstanceId: "11", location: "inventory", characterId: CHAR }]);
    } else {
      // Nothing can leave the vault, or nothing has to: the server tries it all itself, without a re-read.
      expect(calls).toEqual(["apply"]);
      expect(refetch).not.toHaveBeenCalled();
      expect(sent.at(-1)?.body.items).toMatchObject([{ itemInstanceId: "11", location: "vault" }]);
    }
  } finally {
    moveOps.set([]);
    peek.mockRestore();
    vi.clearAllTimers();
  }
});

test("with a full vault, Equip keeps the plan's order: the gun with room comes out first", async () => {
  const manager = await import("../inventory/use-inventory");
  const { moveOps } = await import("../inventory/move-queue");
  const { runGearJob } = await import("./gear-job");
  const weapon = (instanceId: string, slot: "kinetic" | "energy") => ({ instanceId, itemHash: GUN, name: instanceId,
    typeName: "Rifle", isExotic: false, slot, location: "vault" as const, characterId: undefined });
  const guns = [weapon("k", "kinetic"), weapon("e", "energy")];
  const item = (key: string, bucketHash: number) => ({ ...guns[0], key, instanceId: key, name: key,
    classType: 3, tierType: 5, bucketHash, locked: false, transferStatus: 0 });
  const spares = Array.from({ length: 9 }, (_, n) => item(`spare${n}`, BUCKETS.kinetic));
  const inventory = { characters: [{ id: CHAR, classType: 1, equipped: {}, inventory: { [BUCKETS.kinetic]: spares }, postmaster: [] }],
    vault: { [BUCKETS.kinetic]: [item("k", BUCKETS.kinetic)], [BUCKETS.energy]: [item("e", BUCKETS.energy)] },
    vaultCapacity: 2, vaultCount: 2, account: {} } as unknown as ManagerInventory;
  const peek = vi.spyOn(manager, "peekInventory").mockImplementation(() => ({ membershipId: "1", inventory: applyMoves(inventory, moveOps.get()) }));
  vi.mocked(fetch).mockImplementation(async url => url === "/api/bungie/move"
    ? Response.json({ ok: true }) : Response.json({ error: "stop" }, { status: 500 }));
  const loadout = { ...outfit.loadout, equipped: guns.map(g => ({ id: g.instanceId, hash: GUN })), parameters: { mods: [], assumeArmorMasterwork: 4 } };
  try {
    await runGearJob({ kind: "equip" }, () => applySavedLoadout({
      saved: { ...outfit, id: "slot", createdAt: 0, updatedAt: 0, loadout },
      resolved: resolveLoadout(loadout, new Map(), manifest, new Map(guns.map(g => [g.instanceId, g]))),
      character: page.characters[0], armory: [], weapons: guns, manifest, queryClient: new QueryClient(),
    }));
    const moved = vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/bungie/move")
      .map(([, init]) => JSON.parse(String(init?.body)).itemId);
    expect(moved).toEqual(["e", "spare0", "k"]);
  } finally {
    moveOps.set([]);
    peek.mockRestore();
    vi.clearAllTimers();
  }
});

test("a save that can't bring every piece refuses before anything moves", async () => {
  const manager = await import("../inventory/use-inventory");
  const { moveOps } = await import("../inventory/move-queue");
  const { runGearJob } = await import("./gear-job");
  const weapon = (instanceId: string, slot: "kinetic" | "energy", characterId?: string) => ({ instanceId, itemHash: GUN,
    name: instanceId, typeName: "Rifle", isExotic: false, slot, location: characterId ? "inventory" as const : "vault" as const, characterId });
  // One gun waits on another character, which needs the client; the other can't leave the vault.
  const guns = [weapon("away", "kinetic", "2"), weapon("bound", "energy")];
  const item = (gun: (typeof guns)[number], bucketHash: number, transferStatus = 0) =>
    ({ ...gun, key: gun.instanceId, classType: 3, tierType: 5, bucketHash, locked: false, transferStatus });
  const helm = { ...page.pieces[1], key: "1001", classType: 1, tierType: 5, bucketHash: BUCKETS.helmet, locked: false, transferStatus: 0 };
  const inventory = { characters: [
    { id: CHAR, classType: 1, equipped: { [BUCKETS.helmet]: helm }, inventory: {}, postmaster: [] },
    { id: "2", classType: 0, equipped: {}, postmaster: [], inventory: { [BUCKETS.kinetic]: [item(guns[0], BUCKETS.kinetic)] } },
  ], vault: { [BUCKETS.energy]: [item(guns[1], BUCKETS.energy, 2)] }, vaultCapacity: 10, vaultCount: 1, account: {} } as unknown as ManagerInventory;
  const peek = vi.spyOn(manager, "peekInventory").mockImplementation(() => ({ membershipId: "1", inventory: applyMoves(inventory, moveOps.get()) }));
  vi.mocked(fetch).mockImplementation(async url => url === "/api/bungie/move"
    ? Response.json({ ok: true }) : Response.json({ error: "stop" }, { status: 500 }));
  const armor = [page.pieces[1]];
  const loadout = { ...outfit.loadout, equipped: [{ id: "1001", hash: 500 }, ...guns.map(g => ({ id: g.instanceId, hash: GUN }))],
    parameters: { mods: [], assumeArmorMasterwork: 4 } };
  try {
    const result = await runGearJob({ kind: "equip" }, () => applySavedLoadout({
      saved: { ...outfit, id: "slot", createdAt: 0, updatedAt: 0, loadout },
      resolved: resolveLoadout(loadout, new Map(armor.map(p => [p.instanceId, p])), manifest, new Map(guns.map(g => [g.instanceId, g]))),
      character: page.characters[0], armory: armor, weapons: guns, manifest, queryClient: new QueryClient(),
      snapshot: { loadoutIndex: 0, nameHash: 1, iconHash: 1, colorHash: 1 },
    }));
    // The server would equip the rest, then skip the snapshot: a save needs every equip.
    expect(fetch).not.toHaveBeenCalled();
    expect(result?.verificationError).toMatch(/bound — Cannot transfer/);
  } finally {
    moveOps.set([]);
    peek.mockRestore();
    vi.clearAllTimers();
  }
});
