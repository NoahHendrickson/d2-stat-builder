// Loadouts > In-game tab: "Move gear to Hunter" on an in-game loadout and on an activity set.
// Every Hunter slot in the fixture is full, so each move has to make room first. See
// features/loadouts.md (lo-move-gear).
const KINETIC = 1498876634;
const HELMET = 3448274439;
const ARMOR = [HELMET, 3551918588, 14239492, 20886954, 1585787867];
/** Far more gear than a real loadout, for a card as tall as a big set's. Filled by `seed`. */
let longSlot;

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
    const armor = ARMOR.flatMap((bucket) => at(profile.characterEquipment.data[hunter], bucket));
    const slot = (index, nameHash, items) => ({ index, nameHash, iconHash: 202, colorHash: 302, empty: false, items });
    const empty = (index) => ({ index, nameHash: 101, iconHash: 201, colorHash: 301, items: [], empty: true });
    const filled = {
      // One to move, one already there, one on the wrong Guardian's back, one dismantled.
      1: slot(1, 102, [ref(titanCarried[0]), ref(carried[0]), ref(worn), ref(titanWorn), { itemInstanceId: "gone1" }]),
      2: slot(2, 103, [ref(titanCarried[1]), ref(carried[0])]),
    };
    longSlot = slot(1, 102, profile.profileInventory.data.items.filter((i) => i.itemInstanceId).map(ref));
    const now = Date.now();
    return {
      ingameSlots: Array.from({ length: 10 }, (_, i) => filled[i] ?? empty(i)),
      loadouts: [{
        id: "11111111-1111-4111-8111-111111111111", createdAt: now, updatedAt: now, version: 1,
        loadout: { id: "dim-raid", name: "Raid build", classType: 1, equipped: armor.map((i) => ({ hash: i.itemHash, id: i.itemInstanceId })), unequipped: [], parameters: { mods: [], assumeArmorMasterwork: 3 } },
      }],
    };
  },
};

export default async function ({ page, app, stub, step, shot, expect }) {
  const moves = () => stub.requests.filter((r) => r.method === "POST" && r.path === "/api/bungie/move").map((r) => r.body);
  const move = { role: "button", name: "Move gear to Hunter" };
  const ready = () => page.waitFor(async () => (await page.attr(move, "disabled")) === null, { timeout: 30000 });
  const slots = stub.store.ingameSlots;
  const [incoming, carried, , titanWorn] = slots[1].items;
  const second = slots[2].items[0];

  await step("lo-move-gear: moving a slot swaps a weapon only on its original character", async () => {
    await app.open("/loadouts");
    await page.click({ role: "tab", name: "In-game" });
    await page.click({ role: "radio", name: "Slot 2, Dungeon" });
    await page.waitFor({ role: "article", name: "Slot 2, Dungeon" });
    await ready();
    await shot("slot");
    await page.click(move);
    await page.waitForText(/Partially moved Dungeon gear/, { timeout: 30000 });
    const sent = moves();
    expect(sent.length === 5 && sent[0].to.kind === "vault", `a spare made room first (${JSON.stringify(sent.map((m) => m.to))})`);
    expect(sent[0].itemId !== carried.itemInstanceId, "the spare isn't part of the loadout");
    expect(sent[1].itemId === incoming.itemInstanceId && sent[1].to.characterId === "c1", "then the missing weapon moved");
    const swaps = sent.filter(m => m.to.equip);
    expect(swaps.length === 1 && swaps[0].to.characterId === sent[1].from.characterId, "only the Titan equipped a spare");
    expect(sent[3].to.kind === "vault" && sent[3].itemId !== carried.itemInstanceId, "a second spare made room");
    expect(sent[4].itemId === titanWorn.itemInstanceId && sent[4].to.characterId === "c1", "the worn weapon followed");
    await page.waitForText(/Your Titan equipped .* in place of/);
    await page.waitForText(/1 item — No longer in your inventory/);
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
    await page.waitForText(/Trials gear moved/, { timeout: 30000 });
    const sent = moves().slice(before);
    expect(sent.filter((m) => m.to.kind === "character").map((m) => m.itemId).join() === second.itemInstanceId, "only the weapon not there yet moved");
    const own = new Set(slots.flatMap((s) => s.items.map((i) => i.itemInstanceId)));
    expect(sent.filter((m) => m.to.kind === "vault").every((m) => !own.has(m.itemId)), "the set's own gear stayed put");
    expect(!stub.writes().some((w) => w.path.startsWith("/api/bungie/") && w.path !== "/api/bungie/move"), "no equip, mod or slot writes");
    await shot("set-moved");
  });

  await step("lo-move-gear: a long move keeps its card on screen, locks Equip, and stops once dismissed", async () => {
    stub.store.ingameSlots[1] = longSlot;
    await app.open("/loadouts");
    await page.click({ role: "tab", name: "In-game" });
    await page.waitFor({ role: "radio", name: "Slot 2, Dungeon" }, { timeout: 30000 });
    await page.click({ role: "radio", name: "Slot 2, Dungeon" });
    await page.waitFor({ role: "article", name: "Slot 2, Dungeon" });
    await ready();
    await page.evalJs(`(() => {
      const real = window.fetch;
      window.fetch = async (...a) => {
        if (String(a[0]).includes("/api/bungie/move")) await new Promise((r) => setTimeout(r, 800));
        return real(...a);
      };
    })()`);
    const before = moves().length;
    await page.click(move);
    await page.waitForText(/Moving Dungeon gear/, { timeout: 30000 });
    await shot("long-move");
    const card = JSON.parse(await page.evalJs(`(() => {
      const top = document.querySelector('[aria-label="Dismiss"]').getBoundingClientRect().top;
      return JSON.stringify({ top, cells: document.querySelectorAll('[role=status] [role=listitem]').length });
    })()`));
    expect(card.cells > 30 && card.top > 0, `Dismiss is on screen above ${card.cells} items (${card.top}px)`);
    await page.click({ role: "button", name: "Dismiss" });
    await page.click({ role: "tab", name: "Conflux" });
    await page.waitFor({ role: "article", name: "Raid build" });
    expect((await page.attr({ role: "button", name: "Equip" }, "disabled")) !== null, "Equip waits for the move");
    await page.click({ role: "tab", name: "In-game" });
    await page.click({ role: "button", name: "Stop moving gear" });
    await app.toast(/Moved \d+ of \d+ Dungeon items/);
    expect(moves().length - before < card.cells, "the rest never moved");
  });
}
