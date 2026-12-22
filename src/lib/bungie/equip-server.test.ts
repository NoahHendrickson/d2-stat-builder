import { setSlotPolicy } from "../loadouts/apply-policy";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { HttpClient } from "bungie-api-ts/http";
import { BungieHttpError } from "./http";

const transferItem = vi.fn();
const equipItems = vi.fn();
const getCharacter = vi.fn();
const pullFromPostmaster = vi.fn();
const insertSocketPlugFree = vi.fn();
const getItem = vi.fn();
vi.mock("bungie-api-ts/destiny2", () => ({
  getItem: (...args: unknown[]) => getItem(...args),
  transferItem: (...args: unknown[]) => transferItem(...args),
  pullFromPostmaster: (...args: unknown[]) => pullFromPostmaster(...args),
  equipItems: (...args: unknown[]) => equipItems(...args),
  getCharacter: (...args: unknown[]) => getCharacter(...args),
  insertSocketPlugFree: (...args: unknown[]) => insertSocketPlugFree(...args),
}));

const {
  ACTION_SPACING_MS,
  ApplyCancelledError,
  PLUG_REST_MS,
  PLUG_SPACING_MS,
  PLUG_THROTTLED_REST_MS,
  insertPlugs,
  plugInserter,
  stageAndEquip,
} = await import("./equip-server");

const http = (() => Promise.resolve({})) as unknown as HttpClient;
const TARGET = "char-A";
const noRoom = () => new BungieHttpError(200, "Bungie POST …: DestinyNoRoomInDestination — no slots", 1642);

const helm = { itemInstanceId: "helm", itemHash: 9, location: "vault" as const };
const spares = {
  helm: [
    { itemInstanceId: "spare-1", itemHash: 1, location: "inventory" as const, characterId: TARGET },
    { itemInstanceId: "spare-2", itemHash: 1, location: "inventory" as const, characterId: TARGET },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
  transferItem.mockReset();
  equipItems.mockReset();
  getCharacter.mockReset();
  pullFromPostmaster.mockReset();
  insertSocketPlugFree.mockReset();
  getItem.mockReset();
  getItem.mockRejectedValue(new BungieHttpError(200, "raw", 1623));
  insertSocketPlugFree.mockResolvedValue({});
  pullFromPostmaster.mockResolvedValue({});
  getCharacter.mockResolvedValue({ Response: { inventory: { data: { items: [] } } } });
  equipItems.mockImplementation((_http: unknown, body: { itemIds: string[] }) =>
    Promise.resolve({ Response: { equipResults: body.itemIds.map((id) => ({ itemInstanceId: id, equipStatus: 1 })) } }),
  );
});

async function run(args: Parameters<typeof stageAndEquip>[0]) {
  const p = stageAndEquip(args);
  await vi.runAllTimersAsync();
  return p;
}

const moved = () =>
  transferItem.mock.calls.map((call) => {
    const body = call[1] as { itemId: string; transferToVault: boolean };
    return [body.itemId, body.transferToVault];
  });

describe("stageAndEquip finds an item that moved since the page loaded", () => {
  const notFound = () => new BungieHttpError(200, "raw", 1623);
  const at = (where: "vault" | "char-B" | "char-B worn" | typeof TARGET) => ({ Response: {
    ...(where === "vault" ? {} : { characterId: where.split(" ")[0] }),
    item: { data: { location: where === "vault" ? 2 : 1 } },
    instance: { data: { isEquipped: where.endsWith("worn") } },
  } });
  const equipped = () => equipItems.mock.calls.map((c) => (c[1] as { itemIds: string[] }).itemIds);

  test("goes the rest of the way from another character", async () => {
    transferItem.mockRejectedValueOnce(notFound()).mockResolvedValue({});
    getItem.mockResolvedValueOnce(at("char-B"));
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm] });
    expect(moved()).toEqual([["helm", false], ["helm", true], ["helm", false]]);
    expect(transferItem.mock.calls[1][1]).toMatchObject({ characterId: "char-B" });
    expect(results).toEqual([{ itemInstanceId: "helm", ok: true }]);
  });

  test("equips it where it is when it's on the character already", async () => {
    transferItem.mockRejectedValueOnce(notFound());
    getItem.mockResolvedValueOnce(at(TARGET));
    const events: string[] = [];
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm],
      onProgress: (e) => events.push(e.type) });
    expect(moved()).toEqual([["helm", false]]);
    expect(equipped()).toEqual([["helm"]]);
    expect(events).toEqual(["item-start", "item-staged", "item-start", "item"]);
    expect(results).toEqual([{ itemInstanceId: "helm", ok: true }]);
  });

  test("says so when another character wears it now, and when Bungie can't say", async () => {
    transferItem.mockRejectedValue(notFound());
    getItem.mockResolvedValueOnce(at("char-B worn"));
    expect(await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm] }))
      .toEqual([{ itemInstanceId: "helm", ok: false, message: "Equipped on another character — equip something else on them first" }]);
    expect(await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm] }))
      .toMatchObject([{ itemInstanceId: "helm", ok: false, code: 1623 }]);
    expect(getItem).toHaveBeenCalledTimes(2);
  });

  test("fetches one the character no longer has, then equips it", async () => {
    const carried = { ...helm, location: "inventory" as const, characterId: TARGET };
    equipItems
      .mockResolvedValueOnce({ Response: { equipResults: [{ itemInstanceId: "helm", equipStatus: 1623 }] } });
    transferItem.mockResolvedValue({});
    getItem.mockResolvedValueOnce(at("vault"));
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [carried] });
    expect(moved()).toEqual([["helm", false]]);
    expect(equipped()).toEqual([["helm"], ["helm"]]);
    expect(results).toEqual([{ itemInstanceId: "helm", ok: true }]);
  });

  test("one Bungie can't find on the character, and can't say where it went, isn't reported as staged there", async () => {
    const carried = { ...helm, location: "inventory" as const, characterId: TARGET };
    equipItems.mockResolvedValueOnce({ Response: { equipResults: [{ itemInstanceId: "helm", equipStatus: 1623 }] } });
    const [result] = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [carried] });
    expect(getItem).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ itemInstanceId: "helm", ok: false, code: 1623 });
    expect(result.staged).toBeUndefined();
  });

  test("a misplaced legendary goes on before the exotic it makes room for", async () => {
    const carried = (itemInstanceId: string, isExotic: boolean) => ({ itemInstanceId, itemHash: 1, isExotic,
      location: "inventory" as const, characterId: TARGET });
    equipItems.mockResolvedValueOnce({ Response: { equipResults: [{ itemInstanceId: "leg", equipStatus: 1623 }] } });
    transferItem.mockResolvedValue({});
    getItem.mockResolvedValueOnce(at("vault"));
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET,
      items: [carried("leg", false), carried("exo", true)] });
    expect(equipped()).toEqual([["leg"], ["leg"], ["exo"]]);
    expect(results.every((r) => r.ok)).toBe(true);
  });

  test("a set's slot doesn't look: its gear was staged from a fresh read", async () => {
    transferItem.mockRejectedValue(notFound());
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm],
      policy: setSlotPolicy(["helm"]) });
    expect(getItem).not.toHaveBeenCalled();
    expect(results).toMatchObject([{ itemInstanceId: "helm", ok: false, code: 1623 }]);
  });
});

describe("stageAndEquip make-room", () => {
  test("vaults a spare and retries when the character's slot is full", async () => {
    transferItem
      .mockRejectedValueOnce(noRoom()) // helm → character: full
      .mockResolvedValueOnce({}) // spare-1 → vault
      .mockResolvedValueOnce({}); // helm → character
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm], spares, mode: "move" });
    expect(moved()).toEqual([["helm", false], ["spare-1", true], ["helm", false]]);
    expect(results).toEqual([{ itemInstanceId: "helm", ok: true, vaulted: ["spare-1"] }]);
  });

  test("keeps vaulting spares until the transfer lands, then reports every one", async () => {
    transferItem
      .mockRejectedValueOnce(noRoom())
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(noRoom())
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({});
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm], spares });
    expect(moved()).toEqual([["helm", false], ["spare-1", true], ["helm", false], ["spare-2", true], ["helm", false]]);
    expect(results[0]).toEqual({ itemInstanceId: "helm", ok: true, vaulted: ["spare-1", "spare-2"] });
  });

  test("gives a friendly message when the slot is full and no spares were offered", async () => {
    transferItem.mockRejectedValueOnce(noRoom());
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm] });
    expect(transferItem).toHaveBeenCalledTimes(1);
    expect(results).toEqual([
      { itemInstanceId: "helm", ok: false, code: 1642, message: "No room on that character — free up inventory space" },
    ]);
  });

  test("a full vault stops the attempt with its own message", async () => {
    transferItem.mockRejectedValueOnce(noRoom()).mockRejectedValueOnce(noRoom());
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm], spares });
    expect(moved()).toEqual([["helm", false], ["spare-1", true]]);
    expect(results).toEqual([{ itemInstanceId: "helm", ok: false, code: 1642, message: "Vault is full — free up vault space" }]);
  });

  test("a spare Bungie won't move is skipped for the next one", async () => {
    transferItem
      .mockRejectedValueOnce(noRoom()) // helm → character: full
      .mockRejectedValueOnce(new BungieHttpError(200, "raw", 1660)) // spare-1: not transferable
      .mockResolvedValueOnce({}) // spare-2 → vault
      .mockResolvedValueOnce({}); // helm → character
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm], spares, mode: "move" });
    expect(moved()).toEqual([["helm", false], ["spare-1", true], ["spare-2", true], ["helm", false]]);
    expect(results).toEqual([{ itemInstanceId: "helm", ok: true, vaulted: ["spare-2"] }]);
  });

  test("spares that were vaulted are reported even when the piece still fails", async () => {
    transferItem
      .mockRejectedValueOnce(noRoom())
      .mockResolvedValueOnce({}) // spare-1 → vault
      .mockRejectedValueOnce(noRoom())
      .mockResolvedValueOnce({}) // spare-2 → vault
      .mockRejectedValueOnce(noRoom()); // still full, spares exhausted
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm], spares });
    expect(results).toEqual([
      {
        itemInstanceId: "helm",
        ok: false, code: 1642,
        message: "No room on that character — free up inventory space",
        vaulted: ["spare-1", "spare-2"],
      },
    ]);
  });

  test("other transfer errors are translated and never trigger a spare", async () => {
    transferItem.mockRejectedValueOnce(new BungieHttpError(200, "raw", 1671));
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm], spares });
    expect(transferItem).toHaveBeenCalledTimes(1);
    expect(results[0].message).toBe("Can't move items during an activity — go to orbit or a social space");
  });
});

describe("stageAndEquip make-room from the live inventory", () => {
  const HELMET_BUCKET = 3448274439;
  const slottedHelm = { ...helm, slot: "helmet" as const };
  const live = (id: string, extra: { bucketHash?: number; state?: number; transferStatus?: number } = {}) => ({
    itemHash: 1,
    itemInstanceId: id,
    bucketHash: HELMET_BUCKET,
    state: 0,
    transferStatus: 0,
    ...extra,
  });
  const liveInventory = (...items: ReturnType<typeof live>[]) =>
    getCharacter.mockResolvedValue({ Response: { inventory: { data: { items } } } });

  test("vaults a piece the client didn't know about when no spares were offered", async () => {
    liveInventory(live("arms", { bucketHash: 3551918588 }), live("new-drop"));
    transferItem
      .mockRejectedValueOnce(noRoom()) // helm → character: full
      .mockResolvedValueOnce({}) // new-drop → vault
      .mockResolvedValueOnce({}); // helm → character
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [slottedHelm], mode: "move" });
    expect(getCharacter.mock.calls[0][1]).toMatchObject({ destinyMembershipId: "m", characterId: TARGET, components: [201] });
    expect(moved()).toEqual([["helm", false], ["new-drop", true], ["helm", false]]);
    expect(results).toEqual([{ itemInstanceId: "helm", ok: true, vaulted: ["new-drop"] }]);
  });

  test("falls back after the client's spares, skipping ones already tried", async () => {
    liveInventory(live("spare-1"), live("spare-2"), live("new-drop"));
    transferItem
      .mockRejectedValueOnce(noRoom())
      .mockRejectedValueOnce(new BungieHttpError(200, "raw", 1623)) // spare-1: gone
      .mockRejectedValueOnce(new BungieHttpError(200, "raw", 1623)) // spare-2: gone
      .mockResolvedValueOnce({}) // new-drop → vault
      .mockResolvedValueOnce({}); // helm → character
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [slottedHelm], spares, mode: "move" });
    expect(moved()).toEqual([["helm", false], ["spare-1", true], ["spare-2", true], ["new-drop", true], ["helm", false]]);
    expect(results).toEqual([{ itemInstanceId: "helm", ok: true, vaulted: ["new-drop"] }]);
  });

  test("vaults locked pieces only when nothing unlocked is left", async () => {
    liveInventory(live("locked", { state: 1 }), live("untransferable", { transferStatus: 2 }), live("unlocked"));
    transferItem
      .mockRejectedValueOnce(noRoom())
      .mockResolvedValueOnce({}) // unlocked → vault
      .mockRejectedValueOnce(noRoom()) // still full
      .mockResolvedValueOnce({}) // locked → vault
      .mockResolvedValueOnce({}); // helm → character
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [slottedHelm], mode: "move" });
    expect(moved()).toEqual([["helm", false], ["unlocked", true], ["helm", false], ["locked", true], ["helm", false]]);
    expect(results[0]).toEqual({ itemInstanceId: "helm", ok: true, vaulted: ["unlocked", "locked"] });
  });

  test("items without a slot and full vaults never read the live inventory", async () => {
    transferItem.mockRejectedValueOnce(noRoom());
    await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm] });
    transferItem.mockReset();
    transferItem.mockRejectedValueOnce(noRoom()).mockRejectedValueOnce(noRoom()); // spare-1 → vault: full
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [slottedHelm], spares: { helm: [spares.helm[0]] } });
    expect(getCharacter).not.toHaveBeenCalled();
    expect(results[0].message).toBe("Vault is full — free up vault space");
  });

  test("a failed live read keeps the friendly full-character message", async () => {
    getCharacter.mockRejectedValue(new BungieHttpError(500, "boom"));
    transferItem.mockRejectedValueOnce(noRoom());
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [slottedHelm] });
    expect(results).toEqual([
      { itemInstanceId: "helm", ok: false, code: 1642, message: "No room on that character — free up inventory space" },
    ]);
  });

  test("a failed live read isn't kept — the next slot reads again", async () => {
    const legs = { itemInstanceId: "legs", itemHash: 8, location: "vault" as const, slot: "legs" as const };
    getCharacter
      .mockRejectedValueOnce(new BungieHttpError(500, "boom"))
      .mockResolvedValueOnce({ Response: { inventory: { data: { items: [live("new-legs", { bucketHash: 20886954 })] } } } });
    transferItem
      .mockRejectedValueOnce(noRoom()) // helm → character: full, live read fails
      .mockRejectedValueOnce(noRoom()) // legs → character: full, live read succeeds
      .mockResolvedValueOnce({}) // new-legs → vault
      .mockResolvedValueOnce({}); // legs → character
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [slottedHelm, legs], mode: "move" });
    expect(getCharacter).toHaveBeenCalledTimes(2);
    expect(moved()).toEqual([["helm", false], ["legs", false], ["new-legs", true], ["legs", false]]);
    expect(results).toEqual([
      { itemInstanceId: "legs", ok: true, vaulted: ["new-legs"] },
      { itemInstanceId: "helm", ok: false, code: 1642, message: "No room on that character — free up inventory space" },
    ]);
  });

  test("one live read serves every slot", async () => {
    const legs = { itemInstanceId: "legs", itemHash: 8, location: "vault" as const, slot: "legs" as const };
    liveInventory(live("new-helm"), live("new-legs", { bucketHash: 20886954 }));
    transferItem
      .mockRejectedValueOnce(noRoom())
      .mockResolvedValueOnce({}) // new-helm → vault
      .mockResolvedValueOnce({}) // helm → character
      .mockRejectedValueOnce(noRoom())
      .mockResolvedValueOnce({}) // new-legs → vault
      .mockResolvedValueOnce({}); // legs → character
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [slottedHelm, legs], mode: "move" });
    expect(getCharacter).toHaveBeenCalledTimes(1);
    expect(moved()).toEqual([
      ["helm", false], ["new-helm", true], ["helm", false],
      ["legs", false], ["new-legs", true], ["legs", false],
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
  });

  test("spares that can't be moved don't use up the live inventory", async () => {
    const stale = [1, 2, 3].map((n) => ({
      itemInstanceId: `stale-${n}`,
      itemHash: 1,
      location: "inventory" as const,
      characterId: TARGET,
    }));
    getCharacter.mockResolvedValue({
      Response: {
        inventory: {
          data: { items: [{ itemHash: 2, itemInstanceId: "live", bucketHash: 3448274439, state: 0, transferStatus: 0 }] },
        },
      },
    });
    let room = false;
    transferItem.mockImplementation((_http: unknown, body: { itemId: string; transferToVault: boolean }) => {
      if (body.itemId.startsWith("stale")) throw new BungieHttpError(200, "Bungie POST …: not found", 1623);
      if (body.itemId === "live") room = true;
      else if (!room) throw noRoom();
      return Promise.resolve({});
    });
    const results = await run({
      http,
      membershipType: 3,
      membershipId: "m",
      characterId: TARGET,
      items: [{ ...helm, slot: "helmet" }],
      spares: { helm: stale },
    });
    expect(results[0]).toMatchObject({ ok: true, vaulted: ["live"] });
  });

  test("the per-item cap spans the client's spares and the live ones", async () => {
    liveInventory(live("live-1"), live("live-2"));
    const refused = () => new BungieHttpError(200, "raw", 1663);
    transferItem
      .mockRejectedValueOnce(noRoom())
      .mockRejectedValueOnce(refused()) // spare-1
      .mockRejectedValueOnce(refused()) // spare-2
      .mockRejectedValueOnce(refused()); // live-1 — the third try; live-2 is never attempted
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [slottedHelm], spares });
    expect(moved()).toEqual([["helm", false], ["spare-1", true], ["spare-2", true], ["live-1", true]]);
    expect(results[0]).toMatchObject({ itemInstanceId: "helm", ok: false, code: 1663 });
  });

  test("a spare that turns out untransferable doesn't use up a try", async () => {
    liveInventory(live("live-1"), live("live-2"), live("live-3"), live("live-4"));
    const cantMove = () => new BungieHttpError(200, "raw", 1660);
    transferItem.mockRejectedValueOnce(noRoom());
    for (let n = 0; n < 5; n++) transferItem.mockRejectedValueOnce(cantMove()); // both spares, live-1 to live-3
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [slottedHelm], spares });
    expect(moved().slice(-2)).toEqual([["live-4", true], ["helm", false]]);
    expect(results[0]).toEqual({ itemInstanceId: "helm", ok: true, vaulted: ["live-4"] });
  });
});

describe("stageAndEquip postmaster", () => {
  const HELMET_BUCKET = 3448274439;
  const mail = (characterId: string) => ({
    itemInstanceId: "mail",
    itemHash: 9,
    location: "inventory" as const,
    characterId,
    slot: "helmet" as const,
    postmaster: true,
  });
  const pulled = () =>
    pullFromPostmaster.mock.calls.map((call) => (call[1] as { characterId: string }).characterId);

  test("pulls a piece from the target's postmaster, then equips it", async () => {
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [mail(TARGET)] });
    expect(pullFromPostmaster.mock.calls[0][1]).toMatchObject({ itemId: "mail", itemReferenceHash: 9, stackSize: 1, characterId: TARGET });
    expect(transferItem).not.toHaveBeenCalled();
    expect(equipItems.mock.calls[0][1]).toMatchObject({ itemIds: ["mail"], characterId: TARGET });
    expect(results).toEqual([{ itemInstanceId: "mail", ok: true }]);
  });

  test("pulls onto the owning character, then hops through the vault", async () => {
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [mail("char-B")] });
    expect(pulled()).toEqual(["char-B"]);
    expect(transferItem.mock.calls.map((c) => [(c[1] as { transferToVault: boolean }).transferToVault, (c[1] as { characterId: string }).characterId])).toEqual([
      [true, "char-B"],
      [false, TARGET],
    ]);
    expect(results).toEqual([{ itemInstanceId: "mail", ok: true }]);
  });

  test("a full slot on the target uses the client's spares, then pulls again", async () => {
    pullFromPostmaster.mockRejectedValueOnce(noRoom()).mockResolvedValueOnce({});
    const results = await run({
      http,
      membershipType: 3,
      membershipId: "m",
      characterId: TARGET,
      items: [mail(TARGET)],
      spares: { mail: spares.helm },
    });
    expect(pulled()).toEqual([TARGET, TARGET]);
    expect(moved()).toEqual([["spare-1", true]]);
    expect(results).toEqual([{ itemInstanceId: "mail", ok: true, vaulted: ["spare-1"] }]);
  });

  test("a full slot on another character makes room from that character's live inventory", async () => {
    getCharacter.mockResolvedValue({
      Response: { inventory: { data: { items: [{ itemHash: 1, itemInstanceId: "b-helm", bucketHash: HELMET_BUCKET, state: 0, transferStatus: 0 }] } } },
    });
    pullFromPostmaster.mockRejectedValueOnce(noRoom()).mockResolvedValueOnce({});
    const results = await run({
      http,
      membershipType: 3,
      membershipId: "m",
      characterId: TARGET,
      items: [mail("char-B")],
      // Target-side spares are for the hop onto the target, never the pull onto char-B.
      spares: { mail: spares.helm },
      mode: "move",
    });
    expect(getCharacter.mock.calls[0][1]).toMatchObject({ characterId: "char-B" });
    expect(transferItem.mock.calls[0][1]).toMatchObject({ itemId: "b-helm", transferToVault: true, characterId: "char-B" });
    expect(pulled()).toEqual(["char-B", "char-B"]);
    expect(results).toEqual([{ itemInstanceId: "mail", ok: true, vaulted: ["b-helm"] }]);
  });

  test("says the piece is stuck in the postmaster when nothing can make room", async () => {
    pullFromPostmaster.mockRejectedValue(noRoom());
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [mail(TARGET)] });
    expect(equipItems).not.toHaveBeenCalled();
    expect(results).toEqual([
      { itemInstanceId: "mail", ok: false, code: 1642, message: "Stuck in the postmaster — no room on that character to pull it" },
    ]);
  });
});

describe("cancel checkpoints", () => {
  test("stageAndEquip stops before the next item and never equips", async () => {
    transferItem.mockResolvedValue({});
    const chest = { itemInstanceId: "chest", itemHash: 8, location: "vault" as const };
    let checks = 0;
    const p = stageAndEquip({
      http,
      membershipType: 3,
      membershipId: "m",
      characterId: TARGET,
      items: [helm, chest],
      shouldStop: async () => ++checks > 1,
    }).catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    expect(await p).toBeInstanceOf(ApplyCancelledError);
    expect(moved()).toEqual([["helm", false]]);
    expect(equipItems).not.toHaveBeenCalled();
  });

  test("insertPlugs stops before the next insert", async () => {
    const plugs = [1, 2, 3].map((i) => ({ itemInstanceId: "helm", socketIndex: i, plugItemHash: i }));
    const done: number[] = [];
    let checks = 0;
    const p = insertPlugs({
      http,
      membershipType: 3,
      characterId: TARGET,
      plugs,
      shouldStop: async () => ++checks > 2,
      onProgress: (e) => {
        if (e.phase === "result") done.push(e.result.socketIndex);
      },
    }).catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    expect(await p).toBeInstanceOf(ApplyCancelledError);
    expect(done).toEqual([1, 2]);
  });
});

describe("insertPlugs spacing", () => {
  const plugsOf = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ itemInstanceId: "helm", socketIndex: i, plugItemHash: i }));
  /** Each insert attempt answers per `answers` (ms, or a throw after 100 ms), then 100 ms ok. */
  async function run(n: number, answers: (number | Error)[] = [], deadline?: number) {
    const starts: number[] = [];
    const t0 = Date.now();
    insertSocketPlugFree.mockImplementation(() => {
      starts.push(Date.now() - t0);
      const answer = answers.shift() ?? 100;
      return new Promise((resolve, reject) =>
        answer instanceof Error ? setTimeout(() => reject(answer), 100) : setTimeout(() => resolve({}), answer),
      );
    });
    const p = insertPlugs({ http, membershipType: 3, characterId: TARGET, plugs: plugsOf(n), deadline });
    await vi.runAllTimersAsync();
    return { starts, results: await p };
  }

  test("fast answers still wait the spacing between inserts", async () => {
    const { starts } = await run(3);
    expect(starts).toEqual([0, PLUG_SPACING_MS, 2 * PLUG_SPACING_MS]);
  });

  test("a slow answer counts toward the spacing, with adaptive rest only after throttling", async () => {
    const { starts } = await run(3, [2000, 2000, 2000]);
    expect(starts).toEqual([0, 2000 + PLUG_REST_MS, 2 * (2000 + PLUG_REST_MS)]);

    const throttled = new BungieHttpError(200, "raw", 1672);
    const afterThrottle = await run(2, [throttled, 2000, 2000]);
    // 100 ms throttle + 1 s backoff → retry starts at 1100, ends at 3100 → next waits PLUG_THROTTLED_REST_MS.
    expect(afterThrottle.starts).toEqual([0, 1100, 3100 + PLUG_THROTTLED_REST_MS]);
  });

  test("spacing restarts from a throttle retry", async () => {
    const throttled = new BungieHttpError(200, "raw", 1672);
    const { starts, results } = await run(2, [throttled]);
    // 100 ms throttle answer + 1 s backoff → retry at 1100, answered at 1200.
    expect(starts).toEqual([0, 1100, 1100 + PLUG_SPACING_MS]);
    expect(results.every((r) => r.ok)).toBe(true);
  });

  test("a throttle that exhausts the deadline is a known refusal", async () => {
    insertSocketPlugFree.mockRejectedValue(new BungieHttpError(200, "raw", 1672));
    const insert = plugInserter({ http, membershipType: 3, characterId: TARGET, deadline: Date.now() + 500 });
    const pending = insert(plugsOf(1)[0]);
    await vi.runAllTimersAsync();
    expect(await pending).toEqual({ ok: false, message: expect.stringMatching(/ran out of time/) });
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(1);
  });

  test("past the deadline the rest are reported, not attempted", async () => {
    const { starts, results } = await run(4, [], Date.now() + 1000);
    expect(starts).toEqual([0, PLUG_SPACING_MS]);
    expect(results.map((r) => r.ok)).toEqual([true, true, false, false]);
    expect(results[2].message).toMatch(/ran out of time/);
  });
});

describe("plugInserter refusals", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const plug = (socketIndex: number) => ({ itemInstanceId: "helm", socketIndex, plugItemHash: 5 });
  const attempt = async (error: unknown, n = 1) => {
    insertSocketPlugFree.mockReset();
    insertSocketPlugFree.mockRejectedValue(error);
    const insert = plugInserter({ http, membershipType: 3, characterId: TARGET });
    const out = [];
    for (let i = 0; i < n; i++) {
      const pending = insert(plug(i));
      await vi.runAllTimersAsync();
      out.push(await pending);
    }
    return out;
  };

  test("already in place counts as done under HTTP 500", async () => {
    expect(await attempt(new BungieHttpError(500, "raw", 1679))).toEqual([{ ok: true, alreadyThere: true }]);
  });

  test.each([1634, 1671])("being in an activity (%i) sends one insert and fails the rest", async (code) => {
    const message = expect.stringMatching(/during an activity/);
    expect(await attempt(new BungieHttpError(500, "raw", code), 3)).toEqual([
      { ok: false, blocked: true, code, message }, { ok: false, blocked: true, message }, { ok: false, blocked: true, message },
    ]);
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(1);
  });

  test("a refusal has its code, and a lost answer stays unknown", async () => {
    expect(await attempt(new BungieHttpError(500, "raw", 1676))).toEqual([{ ok: false, code: 1676, message: expect.stringMatching(/can't go in that socket/) }]);
    expect(await attempt(new BungieHttpError(500, "raw", 1618))).toMatchObject([{ ok: false, code: 1618, unknown: true }]);
    expect(await attempt(new BungieHttpError(503, "raw"))).toEqual([{ ok: false, unknown: true, message: "raw" }]);
    expect(await attempt(new BungieHttpError(200, "raw", 1643))).toMatchObject([{ ok: false, code: 1643, unknown: true }]);
    expect(await attempt(new Error("timeout"))).toMatchObject([{ ok: false, unknown: true }]);
  });
});

describe("stageAndEquip spacing and alreadyWorn", () => {
  test("transfers pace start-to-start without sleeping after slow transfers or the last one", async () => {
    const starts: number[] = [];
    const t0 = Date.now();
    transferItem.mockImplementation(() => {
      starts.push(Date.now() - t0);
      return new Promise((resolve) => setTimeout(() => resolve({}), 300));
    });
    let equipAt = -1;
    equipItems.mockImplementation((_http: unknown, body: { itemIds: string[] }) => {
      equipAt = Date.now() - t0;
      return Promise.resolve({
        Response: { equipResults: body.itemIds.map((id) => ({ itemInstanceId: id, equipStatus: 1 })) },
      });
    });
    const chest = { itemInstanceId: "chest", itemHash: 8, location: "vault" as const };
    await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm, chest] });
    // 300 ms transfers exceed ACTION_SPACING_MS, so transfer 2 and EquipItems fire immediately.
    expect(starts).toEqual([0, 300]);
    expect(equipAt).toBe(600);
  });

  test("fast transfers still wait ACTION_SPACING_MS start-to-start, including before EquipItems", async () => {
    const starts: number[] = [];
    const t0 = Date.now();
    transferItem.mockImplementation(() => {
      starts.push(Date.now() - t0);
      return Promise.resolve({});
    });
    let equipAt = -1;
    equipItems.mockImplementation((_http: unknown, body: { itemIds: string[] }) => {
      equipAt = Date.now() - t0;
      return Promise.resolve({
        Response: { equipResults: body.itemIds.map((id) => ({ itemInstanceId: id, equipStatus: 1 })) },
      });
    });
    const chest = { itemInstanceId: "chest", itemHash: 8, location: "vault" as const };
    await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm, chest] });
    expect(starts).toEqual([0, ACTION_SPACING_MS]);
    expect(equipAt).toBe(2 * ACTION_SPACING_MS);
  });

  test("skips EquipItems for untransferred items confirmed worn live, avoiding a second exotic batch", async () => {
    const exotic = { itemInstanceId: "exo", itemHash: 2, location: "equipped" as const, characterId: TARGET, isExotic: true };
    const leg = { itemInstanceId: "leg", itemHash: 3, location: "inventory" as const, characterId: TARGET };
    const events: string[] = [];
    const results = await run({
      http,
      membershipType: 3,
      membershipId: "m",
      characterId: TARGET,
      items: [exotic, leg],
      alreadyWorn: { ids: new Set(["exo", "leg"]), read: async () => new Set(["exo"]) },
      onProgress: (e) => events.push(e.type === "item" ? `ok:${e.result.itemInstanceId}` : `${e.type}:${e.itemInstanceId}`),
    });
    expect(equipItems).toHaveBeenCalledTimes(1);
    expect(equipItems.mock.calls[0][1]).toMatchObject({ itemIds: ["leg"] });
    expect(results).toEqual([
      { itemInstanceId: "leg", ok: true },
      { itemInstanceId: "exo", ok: true },
    ]);
    expect(events).toContain("item-start:exo");
    expect(events).toContain("ok:exo");
  });

  test("a transferred item waits as staged, and starts again when it's equipped", async () => {
    transferItem.mockResolvedValue({});
    const chest = { itemInstanceId: "chest", itemHash: 8, location: "inventory" as const, characterId: "other" };
    const events: string[] = [];
    await run({
      http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm, chest],
      onProgress: (e) => events.push(e.type === "item" ? `ok:${e.result.itemInstanceId}` : `${e.type}:${e.itemInstanceId}`),
    });
    expect(events).toEqual([
      "item-start:helm", "item-staged:helm",
      "item-start:chest", "item-staged:chest",
      "item-start:helm", "item-start:chest", "ok:helm", "ok:chest",
    ]);
  });

  test.each([
    ["nothing could already be worn", "inventory" as const],
    // Weapons have no mods to set, so they're never read.
    ["the only worn item isn't one they cover", "equipped" as const],
  ])("never waits for the live reads when %s", async (_, location) => {
    const read = vi.fn(() => new Promise<ReadonlySet<string>>(() => {}));
    const weapon = { itemInstanceId: "weapon", itemHash: 3, location, characterId: TARGET };
    const exotic = { itemInstanceId: "exo", itemHash: 2, location: "inventory" as const, characterId: TARGET, isExotic: true };
    const results = await run({
      http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [exotic, weapon],
      alreadyWorn: { ids: new Set(["exo"]), read },
    });
    expect(results).toEqual([{ itemInstanceId: "weapon", ok: true }, { itemInstanceId: "exo", ok: true }]);
    expect(read).not.toHaveBeenCalled();
  });

  describe("with a legendary to equip, one the page thinks is worn, and an exotic", () => {
    const items = [
      { itemInstanceId: "exo", itemHash: 2, location: "inventory" as const, characterId: TARGET, isExotic: true },
      { itemInstanceId: "leg", itemHash: 3, location: "inventory" as const, characterId: TARGET },
      { itemInstanceId: "worn", itemHash: 4, location: "equipped" as const, characterId: TARGET },
    ];
    const calls = async (worn: string[], policy?: ReturnType<typeof setSlotPolicy>) => {
      const out: string[] = [];
      equipItems.mockImplementation(async (_http: unknown, body: { itemIds: string[] }) => {
        out.push(body.itemIds.join());
        return { Response: { equipResults: body.itemIds.map((id) => ({ itemInstanceId: id, equipStatus: 1 })) } };
      });
      const results = await run({
        http, membershipType: 3, membershipId: "m", characterId: TARGET, items, policy,
        alreadyWorn: {
          ids: new Set(["exo", "leg", "worn"]),
          read: () => new Promise((resolve) => setTimeout(() => { out.push("reads"); resolve(new Set(worn)); }, 3000)),
        },
      });
      expect(results.map((r) => [r.itemInstanceId, r.ok]).sort()).toEqual([["exo", true], ["leg", true], ["worn", true]]);
      return out;
    };

    test("the legendary goes on during the reads and the exotic still goes last", async () => {
      expect(await calls(["worn"])).toEqual(["leg", "reads", "exo"]);
    });

    test("a piece that turns out not to be worn goes on before the exotic", async () => {
      expect(await calls([])).toEqual(["leg", "reads", "worn", "exo"]);
    });

    test("an activity set still waits, so its legendaries stay in one batch", async () => {
      expect(await calls([], setSlotPolicy())).toEqual(["reads", "leg,worn", "exo"]);
    });
  });

  test.each([
    { early: [["leg"]], policy: undefined },
    { early: [], policy: setSlotPolicy() },
  ])("a cancel during the reads stops before the next equip (early: $early)", async ({ early, policy }) => {
    const worn = { itemInstanceId: "worn", itemHash: 4, location: "equipped" as const, characterId: TARGET };
    const leg = { itemInstanceId: "leg", itemHash: 3, location: "inventory" as const, characterId: TARGET };
    let cancelled = false;
    await expect(stageAndEquip({
      http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [worn, leg], policy,
      alreadyWorn: { ids: new Set(["worn", "leg"]), read: async () => { cancelled = true; return new Set(); } },
      confirmStop: async () => cancelled,
    })).rejects.toThrow("Apply cancelled");
    expect(equipItems.mock.calls.map((c) => c[1].itemIds)).toEqual(early);
  });

  test("never skips EquipItems for an item that had to be transferred or that client says is in inventory", async () => {
    transferItem.mockResolvedValue({});
    const inInventory = { itemInstanceId: "leg", itemHash: 3, location: "inventory" as const, characterId: TARGET };
    const results = await run({
      http,
      membershipType: 3,
      membershipId: "m",
      characterId: TARGET,
      items: [helm, inInventory],
      alreadyWorn: { ids: new Set(["helm", "leg"]), read: async () => new Set(["helm", "leg"]) },
    });
    expect(equipItems).toHaveBeenCalledTimes(1);
    expect(equipItems.mock.calls[0][1]).toMatchObject({ itemIds: ["helm", "leg"] });
    expect(results).toEqual([
      { itemInstanceId: "helm", ok: true },
      { itemInstanceId: "leg", ok: true },
    ]);
  });

  test("awaits confirmStop right before EquipItems even when shouldStop is false", async () => {
    const inInventory = { itemInstanceId: "leg", itemHash: 3, location: "inventory" as const, characterId: TARGET };
    const p = stageAndEquip({
      http,
      membershipType: 3,
      membershipId: "m",
      characterId: TARGET,
      items: [inInventory],
      shouldStop: async () => false,
      confirmStop: async () => true,
    });
    await expect(p).rejects.toThrow("Apply cancelled");
    expect(equipItems).not.toHaveBeenCalled();
  });
});

describe("stageAndEquip equip errors", () => {
  const throttled = () => new BungieHttpError(200, "raw", 1672);

  test("a throttled equip is retried before it fails", async () => {
    transferItem.mockResolvedValue({});
    equipItems.mockRejectedValueOnce(throttled());
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm] });
    expect(equipItems).toHaveBeenCalledTimes(2);
    expect(results).toEqual([{ itemInstanceId: "helm", ok: true }]);
  });

  test("a batch error fails each piece and still reports the spares vaulted for it", async () => {
    transferItem
      .mockRejectedValueOnce(noRoom()) // helm → character: full
      .mockResolvedValueOnce({}) // spare-1 → vault
      .mockResolvedValueOnce({}); // helm → character
    equipItems.mockRejectedValue(throttled());
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm], spares });
    expect(results).toEqual([
      {
        itemInstanceId: "helm",
        ok: false, code: 1672, blocked: true,
        message: "Moved, but Bungie is limiting equips — apply again in a moment",
        vaulted: ["spare-1"],
        staged: true,
      },
    ]);
  });

  test("a piece that reached the character but failed to equip says so", async () => {
    transferItem.mockResolvedValue({});
    equipItems.mockResolvedValue({ Response: { equipResults: [{ itemInstanceId: "helm", equipStatus: 1671 }] } });
    const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm] });
    expect(results[0]).toMatchObject({ ok: false, staged: true });
  });

  test("a 401 on the equip is still thrown", async () => {
    transferItem.mockResolvedValue({});
    equipItems.mockRejectedValue(new BungieHttpError(401, "unauthorized"));
    const p = stageAndEquip({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm] });
    const assertion = expect(p).rejects.toMatchObject({ status: 401 });
    await vi.runAllTimersAsync();
    await assertion;
  });
});

test("a lost answer after a refusal doesn't keep the refusal's code", async () => {
  transferItem.mockRejectedValueOnce(noRoom()).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("socket hang up"));
  const results = await run({ http, membershipType: 3, membershipId: "m", characterId: TARGET, items: [helm], spares });
  expect(results).toEqual([{ itemInstanceId: "helm", ok: false, message: "socket hang up", vaulted: ["spare-1"] }]);
});

describe("required set gear", () => {
  const base = { http, membershipType: 3, membershipId: "m", characterId: TARGET, policy: setSlotPolicy() };
  test.each([0, 2])("requires exactly one receipt per item, got %i", async count => {
    equipItems.mockResolvedValue({ Response: { equipResults: Array(count).fill({ itemInstanceId: "helm", equipStatus: 1 }) } });
    const results = await run({ ...base, items: [helm] });
    expect(results).toMatchObject([{ itemInstanceId: "helm", ok: false, unknown: true }]);
  });

  test("stops before sending the incoming exotic if the old one could not be removed", async () => {
    equipItems.mockResolvedValue({ Response: { equipResults: [{ itemInstanceId: "helm", equipStatus: 1640 }] } });
    const results = await run({ ...base, items: [helm, { ...helm, itemInstanceId: "arms", isExotic: true }] });
    expect(results.map(r => r.ok)).toEqual([false, false]);
    expect(equipItems).toHaveBeenCalledTimes(1);
  });

  test("a failed final hop records the vault landing and never sends an equip", async () => {
    transferItem.mockResolvedValueOnce({}).mockRejectedValueOnce(noRoom());
    const results = await run({ ...base, items: [{ ...helm, location: "inventory", characterId: "other", postmaster: true }] });
    expect(results).toMatchObject([{ ok: false, landed: { location: "vault" } }]);
    expect(equipItems).not.toHaveBeenCalled();
  });

  test("withdraws from the vault first, then crosses characters", async () => {
    await run({ ...base, items: [{ ...helm, location: "inventory", characterId: "other" }, { ...helm, itemInstanceId: "legs" }] });
    expect(transferItem.mock.calls.map(([, body]) => body.itemId)).toEqual(["legs", "helm", "helm"]);
  });

  const refusal = (code: number) => new BungieHttpError(500, "raw", code);

  test("a clear refusal under HTTP 500 fails the piece and keeps its code", async () => {
    equipItems.mockRejectedValue(refusal(1640));
    expect(await run({ ...base, items: [helm] })).toMatchObject([{ ok: false, code: 1640, message: "That item can't be equipped right now" }]);
  });

  test("a no-room refusal under HTTP 500 still makes room", async () => {
    transferItem.mockRejectedValueOnce(refusal(1642));
    const results = await run({ ...base, items: [helm], spares });
    expect(results).toEqual([{ itemInstanceId: "helm", ok: true, vaulted: ["spare-1"] }]);
  });

  test.each([[base, { unknown: true }], [{ ...base, policy: undefined }, {}]])("a trouble code on one piece's receipt ends only a set", async (options, expected) => {
    equipItems.mockResolvedValue({ Response: { equipResults: [{ itemInstanceId: "helm", equipStatus: 1643 }] } });
    expect(await run({ ...options, items: [helm] })).toEqual([
      { itemInstanceId: "helm", ok: false, code: 1643, message: "Equip failed (code 1643)", staged: true, ...expected },
    ]);
  });

  test("the code matches the last spare's refusal", async () => {
    transferItem.mockRejectedValueOnce(refusal(1642)).mockRejectedValueOnce(refusal(1660)).mockRejectedValueOnce(refusal(1642));
    const results = await run({ ...base, items: [helm], spares });
    expect(results).toMatchObject([{ ok: false, code: 1642, message: "Vault is full — free up vault space" }]);
  });

  test.each([undefined, 1643, 1645, 9999])("a 5xx with code %s may have landed, so the set's apply ends", async (code) => {
    const error = new BungieHttpError(500, "raw", code);
    equipItems.mockRejectedValue(error);
    const ended = expect(stageAndEquip({ ...base, items: [helm] })).rejects.toBe(error);
    await vi.runAllTimersAsync();
    await ended;
  });
});
