// Loadouts > In-game tab: Apply in-game opens its dialog by re-reading the profile and
// slots and lists what differs per slot, writing nothing until confirmed. See features/loadouts.md (lo-set-check).
import { meta as loadoutsMeta } from "./loadouts.mjs";
export const meta = {
  ...loadoutsMeta,
  // The fixture's slots record no plugs; give the Dungeon slot's pieces an empty record so it can match.
  seed: (profile) => {
    const seed = loadoutsMeta.seed(profile);
    seed.ingameSlots[1] = { ...seed.ingameSlots[1], items: seed.ingameSlots[1].items.map((i) => ({ ...i, plugs: {} })) };
    return seed;
  },
};
export default async function ({ page, app, stub, step, shot, expect, log }) {
  await step("lo-set-check: Apply checks the game first and says what differs per slot", async () => {
    await app.open("/loadouts");
    await page.click({ role: "tab", name: "In-game" });
    await page.waitFor({ role: "radio", name: "Slot 2, Dungeon" });
    await page.click({ role: "button", name: "Save as set" });
    await page.waitFor({ role: "radio", name: /^Slot 3, Crucible: Crucible/i });
    await page.fill({ role: "textbox", name: "Set name" }, "Raid");
    await page.click({ role: "radio", name: /^Slot 1, Empty/i });
    await page.click({ role: "button", name: /^Assign a loadout from Conflux/ });
    await page.click({ role: "option", name: "Raid build" });
    await page.waitFor({ role: "radio", name: /^Slot 1, Empty: Raid build/i });
    await page.click({ role: "button", name: "Save set" });
    await app.toast(/Raid saved/);
    const apply = { role: "button", name: "Apply in-game" };
    await page.waitFor(apply);
    await shot("footer");
    const reads = (path) => stub.requests.filter((r) => r.method === "GET" && r.path.startsWith(path)).length;
    const slotsBefore = reads("/api/bungie/ingame-loadouts");
    const profileBefore = reads("/api/bungie/profile");
    await page.click(apply);
    const dialog = { role: "dialog", name: "Apply Raid to the game?" };
    await page.waitFor(dialog);
    await page.waitForText(/Checked against the game just now/, { within: dialog });
    expect(reads("/api/bungie/ingame-loadouts") > slotsBefore, "opening Apply re-read the in-game slots");
    expect(reads("/api/bungie/profile") > profileBefore, "opening Apply re-read the profile");
    const text = await page.text(dialog);
    expect(/Matches/.test(text) && /The slot is empty/.test(text), "each slot shows its match and what differs");
    await shot("apply-dialog", { within: dialog });
    expect(stub.writes().filter((r) => r.path.startsWith("/api/bungie")).length === 0, "checking wrote nothing to the game");
    expect(!(await page.exists({ role: "button", name: /check/i }, { within: dialog })), "no manual check button");
    await page.press("Escape");
    await page.waitFor(dialog, { gone: true });
    // Reopening checks again.
    await page.waitFor(async () => (await page.count(apply)) === 1);
    const slotsMid = reads("/api/bungie/ingame-loadouts");
    await page.click(apply);
    await page.waitFor(() => reads("/api/bungie/ingame-loadouts") > slotsMid);
    await page.waitForText(/Checked against the game just now/, { within: dialog });
  });
}
