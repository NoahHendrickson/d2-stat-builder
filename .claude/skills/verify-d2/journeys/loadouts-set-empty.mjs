// Loadouts > In-game tab: a set can keep slots empty, and applying it deletes what's in
// them. See features/loadouts.md (lo-set-empty). The set's one loadout already matches the
// game, since the stub can't simulate a save; activity-set-run.test.ts covers the order.
import { meta as setCheckMeta } from "./loadouts-set-check.mjs";

export const meta = {
  ...setCheckMeta,
  // A set only syncs with a numeric character id, as Bungie's are; the fixture's are "c1"….
  profile: (profile) =>
    JSON.parse(JSON.stringify(setCheckMeta.profile(profile)).replace(/"c(\d)"/g, '"230584300930000000$1"')),
};

export default async function keepSlotsEmpty({ page, app, stub, step, shot, expect }) {
  const lastSet = () => stub.last("PUT", "/api/settings/activitySets")?.body?.value?.[0];
  const deletes = () => stub.writes().filter((r) => r.method === "DELETE" && r.path === "/api/bungie/ingame-loadouts");
  const keep = { role: "button", name: /^Keep this slot empty/ };
  // Without a build time the profile can't be compared, and every slot stays Unsure.
  stub.store.profileAgeMs = 0;

  await step("lo-set-empty: slots can be kept empty, and that saves with the set", async () => {
    await app.open("/loadouts");
    await page.click({ role: "tab", name: "In-game" });
    await page.waitFor({ role: "radio", name: "Slot 2, Dungeon" });
    await page.click({ role: "button", name: "New activity set" });
    await page.fill({ role: "textbox", name: "Set name" }, "Raid");
    await page.click({ role: "radio", name: /^Slot 2, Dungeon: not assigned/i });
    await page.click({ role: "button", name: /^Copy what's in this slot/ });
    await page.waitFor({ role: "radio", name: /^Slot 2, Dungeon: Dungeon/i });

    await page.click({ role: "radio", name: /^Slot 3, Crucible: not assigned/i });
    await shot("not-in-set");
    await page.click(keep);
    await page.waitFor({ role: "radio", name: /^Slot 3, Crucible: kept empty/i });
    await page.waitForText(/applying it deletes Crucible from the game/);
    await shot("kept-empty");
    await page.click({ role: "button", name: /^Stop keeping this slot empty/ });
    await page.waitFor({ role: "radio", name: /^Slot 3, Crucible: not assigned/i });
    await page.click(keep);
    await page.click({ role: "radio", name: /^Slot 4, Empty: not assigned/i });
    await page.click(keep);
    await page.waitFor({ role: "radio", name: /^Slot 4, Empty: kept empty/i });

    await page.click({ role: "button", name: "Save set" });
    await app.toast(/Raid saved/);
    await page.waitFor(() => lastSet()?.emptySlots?.length === 2);
    expect(lastSet().emptySlots.join() === "2,3" && lastSet().slots.length === 1, "the synced set keeps slots 3 and 4 empty");
    expect(deletes().length === 0, "saving deletes nothing in-game");
  });

  await step("lo-set-empty: applying names what it deletes, then deletes only that", async () => {
    const apply = { role: "button", name: "Apply in-game" };
    const dialog = { role: "dialog", name: "Apply Raid to the game?" };
    await page.click(apply);
    await page.waitForText(/Checked against the game just now/, { within: dialog });
    const text = await page.text(dialog);
    expect(/Crucible\s+Delete/i.test(text), "the dialog names the loadout it deletes");
    expect(/Kept empty\s+Matches/i.test(text), "a slot that's already empty matches");
    await shot("apply-dialog", { within: dialog });
    await page.click(apply, { within: dialog });
    await page.waitFor(() => deletes().length > 0, { timeout: 40000 });
    await page.waitFor({ role: "radio", name: /^Slot 3, Empty: kept empty/i });
    await page.waitForText(/1 emptied/);
    await shot("applied");
    expect(deletes().length === 1 && deletes()[0].body.loadoutIndex === 2, "only slot 3 was deleted");
    expect(!stub.store.ingameSlots[1].empty, "the set's own slot keeps its loadout");
  });
}
