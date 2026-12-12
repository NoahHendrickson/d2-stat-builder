// Loadouts > In-game tab: an open activity set counts the different armor pieces and weapons
// its loadouts use, per slot. See features/loadouts.md (lo-set-gear-counts).
import { meta as loadoutsMeta } from "./loadouts.mjs";

const HELMET = 3448274439;
const KINETIC = 1498876634;
const ENERGY = 2465295065;

export const meta = {
  ...loadoutsMeta,
  // Dungeon build swaps in another helmet and carries the Hunter's kinetic and energy weapons.
  seed: (profile) => {
    const seed = loadoutsMeta.seed(profile);
    const hunter = Object.values(profile.characters.data).find((c) => c.classType === 1).characterId;
    const helmet = profile.characterInventories.data[hunter].items.find((i) => i.bucketHash === HELMET);
    const weapons = profile.characterEquipment.data[hunter].items.filter((i) => i.bucketHash === KINETIC || i.bucketHash === ENERGY);
    const ref = (i) => ({ hash: i.itemHash, id: i.itemInstanceId });
    const dungeon = seed.loadouts[1].loadout;
    const raidHelmetHash = profile.characterEquipment.data[hunter].items.find((i) => i.bucketHash === HELMET).itemHash;
    dungeon.equipped = [ref(helmet), ...dungeon.equipped.filter((i) => i.hash !== raidHelmetHash), ...weapons.map(ref)];
    return seed;
  },
};

export default async function ({ page, app, step, shot, expect }) {
  await step("lo-set-gear-counts: an open set counts the different pieces it uses per slot", async () => {
    await app.open("/loadouts");
    await page.click({ role: "tab", name: "In-game" });
    await page.waitFor({ role: "radio", name: "Slot 2, Dungeon" });
    await page.click({ role: "button", name: "New activity set" });
    await page.fill({ role: "textbox", name: "Set name" }, "Raid");
    const assign = async (slot, loadout) => {
      await page.click({ role: "radio", name: `Slot ${slot}, Empty: not assigned` });
      await page.click({ role: "button", name: /^Assign a loadout from Conflux/ });
      await page.click({ role: "option", name: loadout });
      await page.waitFor({ role: "radio", name: new RegExp(`^Slot ${slot}, Empty: ${loadout}`, "i") });
    };
    await assign(1, "Raid build");
    const armorList = { role: "list", name: "Armor this set uses" };
    const weaponList = { role: "list", name: "Weapons this set uses" };
    // Each count as words, one per slot, compared whole (the visible digit sits beside them).
    const counts = (label) =>
      page.evalJs(`[...document.querySelectorAll('ul[aria-label="${label}"] li .sr-only')].map((e) => e.textContent).join(", ")`);
    await page.waitFor(armorList);
    let armor = await counts(armorList.name);
    expect(armor === "1 helmet, 1 pair of arms, 1 chest piece, 1 pair of legs, 1 class item", `one loadout: one of each armor piece (${armor})`);
    expect(!(await page.exists(weaponList)), "no weapon counts while no loadout has a weapon");

    // A second loadout shares four pieces, brings its own helmet and two weapons.
    await assign(4, "Dungeon build");
    // A third slot reusing Raid build adds nothing.
    await assign(5, "Raid build");
    await page.waitFor(weaponList);
    armor = await counts(armorList.name);
    expect(armor === "2 helmets, 1 pair of arms, 1 chest piece, 1 pair of legs, 1 class item", `two helmets, shared pieces once (${armor})`);
    const weapons = await counts(weaponList.name);
    expect(weapons === "1 kinetic weapon, 1 energy weapon, 0 power weapons", `weapons per slot (${weapons})`);
    await page.click({ role: "button", name: "Save set" });
    await app.toast(/Raid saved/);
    await page.waitFor({ role: "button", name: "Apply in-game" });
    await shot("set-counts", { within: { role: "navigation", name: "Current slots and activity sets" } });
    await shot("set-counts-page");
  });
}
