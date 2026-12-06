// Loadouts > In-game tab: "Move gear to Hunter" on an in-game loadout and on an activity set.
// Every Hunter slot in the fixture is full, so each move has to make room first. See
// features/loadouts.md (lo-move-gear).
const KINETIC = 1498876634;
const HELMET = 3448274439;

export const meta = {
  fixture: "full",
  seed: (profile) => {
    const idOf = (classType) => Object.values(profile.characters.data).find((c) => c.classType === classType).characterId;
    const [hunter, titan] = [idOf(1), idOf(0)];
    const at = (list, bucket) => list.items.filter((i) => i.bucketHash === bucket);
    const ref = (i) => ({ itemInstanceId: i.itemInstanceId, itemHash: i.itemHash });
    const carried = at(profile.characterInventories.data[hunter], KINETIC);
    const titanWorn = at(profile.characterEquipment.data[titan], KINETIC)[0];
    const titanCarried = at(profile.characterInventories.data[titan], KINETIC);
    const worn = at(profile.characterEquipment.data[hunter], HELMET)[0];
    const slot = (index, nameHash, items) => ({ index, nameHash, iconHash: 202, colorHash: 302, empty: false, items });
    const empty = (index) => ({ index, nameHash: 101, iconHash: 201, colorHash: 301, items: [], empty: true });
    const filled = {
      // One to move, one already there, one on the wrong Guardian's back, one dismantled.
      1: slot(1, 102, [ref(titanCarried[0]), ref(carried[0]), ref(worn), ref(titanWorn), { itemInstanceId: "gone1" }]),
      2: slot(2, 103, [ref(titanCarried[1]), ref(carried[0])]),
    };
    return { ingameSlots: Array.from({ length: 10 }, (_, i) => filled[i] ?? empty(i)) };
  },
};

export default async function ({ page, app, stub, step, shot, expect }) {
  const moves = () => stub.requests.filter((r) => r.method === "POST" && r.path === "/api/bungie/move").map((r) => r.body);
  const move = { role: "button", name: "Move gear to Hunter" };
  const ready = () => page.waitFor(async () => (await page.attr(move, "disabled")) === null, { timeout: 30000 });
  const slots = stub.store.ingameSlots;
  const [incoming, carried, , titanWorn] = slots[1].items;
  const second = slots[2].items[0];

  await step("lo-move-gear: an in-game loadout's gear moves without equipping", async () => {
    await app.open("/loadouts");
    await page.click({ role: "tab", name: "In-game" });
    await page.click({ role: "radio", name: "Slot 2, Dungeon" });
    await page.waitFor({ role: "article", name: "Slot 2, Dungeon" });
    await ready();
    await shot("slot");
    await page.click(move);
    await page.waitForText(/Partially moved Dungeon gear/, { timeout: 30000 });
    const sent = moves();
    expect(sent.length === 2 && sent[0].to.kind === "vault", `a spare made room first (${JSON.stringify(sent.map((m) => m.to))})`);
    expect(sent[0].itemId !== carried.itemInstanceId, "the spare isn't part of the loadout");
    expect(sent[1].itemId === incoming.itemInstanceId && sent[1].to.characterId === "c1", "then the missing weapon moved");
    expect(sent.every((m) => !m.to.equip), "nothing was equipped");
    expect(!sent.some((m) => m.itemId === titanWorn.itemInstanceId), "what the Titan wears stayed");
    await page.waitForText(/Equipped on your Titan: /);
    await page.waitForText(/No longer in your inventory: 1 item/);
    await page.waitForText(/Sent to the vault to make room: /);
    await shot("slot-moved");
    await ready();
    await page.click({ role: "button", name: "Dismiss" });
  });

  await step("lo-move-gear: an activity set moves every loadout's gear", async () => {
    await page.click({ role: "button", name: "Save as set" });
    await page.fill({ role: "textbox", name: "Set name" }, "Trials");
    expect(!(await page.exists(move)), "an unsaved set has no Move gear");
    await page.click({ role: "button", name: "Save set" });
    await app.toast(/Trials saved/);
    await page.waitFor(move);
    await ready();
    await shot("set");
    const before = moves().length;
    await page.click(move);
    await page.waitForText(/Partially moved Trials gear/, { timeout: 30000 });
    const sent = moves().slice(before);
    expect(sent.filter((m) => m.to.kind === "character").map((m) => m.itemId).join() === second.itemInstanceId, "only the weapon not there yet moved");
    const own = new Set(slots.flatMap((s) => s.items.map((i) => i.itemInstanceId)));
    expect(sent.filter((m) => m.to.kind === "vault").every((m) => !own.has(m.itemId)), "the set's own gear stayed put");
    expect(!stub.writes().some((w) => w.path.startsWith("/api/bungie/") && w.path !== "/api/bungie/move"), "no equip, mod or slot writes");
    await shot("set-moved");
  });
}
