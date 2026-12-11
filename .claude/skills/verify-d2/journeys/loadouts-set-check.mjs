// Loadouts > In-game tab: Check against the game re-reads the profile and slots and lists
// what differs per slot, writing nothing. See features/loadouts.md (lo-set-check).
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
  await step("lo-set-check: Check re-reads the game and says what differs per slot", async () => {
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
    const checkBtn = { role: "button", name: "Check against the game" };
    await page.waitFor(checkBtn);
    await shot("footer");
    const before = stub.requests.filter((r) => r.method === "GET" && r.path.startsWith("/api/bungie/ingame-loadouts")).length;
    const profBefore = stub.requests.filter((r) => r.method === "GET" && r.path.startsWith("/api/bungie/profile")).length;
    await page.click(checkBtn);
    const dialog = { role: "dialog", name: "Check Raid against the game" };
    await page.waitFor(dialog);
    await page.waitForText(/Checked against the game just now|older copy|sign in|Couldn/, { within: dialog });
    const after = stub.requests.filter((r) => r.method === "GET" && r.path.startsWith("/api/bungie/ingame-loadouts")).length;
    const profAfter = stub.requests.filter((r) => r.method === "GET" && r.path.startsWith("/api/bungie/profile")).length;
    expect(after > before, "Check re-read the in-game slots");
    expect(profAfter > profBefore, "Check re-read the profile");
    log(await page.text(dialog));
    await shot("check-dialog", { within: dialog });
    expect(stub.writes().filter((r) => r.path.startsWith("/api/bungie")).length === 0, "Check wrote nothing to the game");
    await page.click({ role: "button", name: "Check again" }, { within: dialog });
    await page.waitForText(/Checked against the game just now/, { within: dialog });
    await page.press("Escape");
    await page.waitFor(dialog, { gone: true });
    await page.waitFor(async () => (await page.count({ role: "button", name: "Apply in-game" })) === 1);
    await page.click({ role: "button", name: "Apply in-game" });
    const confirm = { role: "dialog", name: /^Apply .* to the game\?$/ };
    await page.waitFor(confirm);
    await shot("apply-dialog-before-check", { within: confirm });
  });
}
