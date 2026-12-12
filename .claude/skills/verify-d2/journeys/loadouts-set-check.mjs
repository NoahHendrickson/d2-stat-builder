// Loadouts > In-game tab: Apply in-game opens its dialog by re-reading the profile and
// slots and lists what differs per slot, writing nothing until confirmed. See features/loadouts.md (lo-set-check).
import { meta as loadoutsMeta } from "./loadouts.mjs";
const EMPTY_MOD = 4055462131; // Empty Mod Socket
export const meta = {
  ...loadoutsMeta,
  // The stripped fixture lacks mod sockets. Give the Hunter one per piece and
  // record them in Dungeon. Crucible leaves its sockets unrecorded.
  profile: (profile) => {
    for (const item of loadoutsMeta.seed(profile).ingameSlots[1].items) {
      profile.itemComponents.sockets.data[item.itemInstanceId].sockets = [
        { plugHash: EMPTY_MOD, isVisible: true, isEnabled: true },
      ];
    }
    return profile;
  },
  seed: (profile) => {
    const seed = loadoutsMeta.seed(profile);
    for (const item of seed.ingameSlots[1].items) item.plugs = { 0: EMPTY_MOD };
    return seed;
  },
};
export default async function checkActivitySet({ page, app, stub, step, shot, expect }) {
  const originalSlots = stub.store.ingameSlots;
  const conflictingSlots = originalSlots.map(s => s.index === 1 ? { ...s, iconHash: 201 } : s);
  stub.store.profileAgeMs = 25_000;
  stub.store.ingameSlotsAgeMs = 25_000;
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
    expect(reads("/api/bungie/ingame-loadouts") === slotsBefore + 1, "25-second-old slots need no retry");
    expect(reads("/api/bungie/profile") === profileBefore + 1, "25-second-old inventory needs no retry");
    const text = await page.text(dialog);
    expect(/Matches/.test(text) && /The slot is empty/.test(text), "each slot shows its match and what differs");
    await shot("apply-dialog", { within: dialog });
    expect(stub.writes().filter((r) => r.path.startsWith("/api/bungie")).length === 0, "checking wrote nothing to the game");
    expect(!(await page.exists({ role: "button", name: /check/i }, { within: dialog })), "no Check again while the read was fresh");
    await page.press("Escape");
    await page.waitFor(dialog, { gone: true });
    // An older response than the accepted slots gets one retry.
    await page.waitFor(async () => (await page.count(apply)) === 1);
    stub.store.ingameSlotsAgeMs = 0;
    stub.store.nextIngameSlotsAgeMs = 60_000;
    const slotsMid = reads("/api/bungie/ingame-loadouts");
    const profileMid = reads("/api/bungie/profile");
    await page.click(apply);
    await page.waitForText(/Checked against the game just now/, { within: dialog });
    expect(reads("/api/bungie/ingame-loadouts") === slotsMid + 2, "a stale slots response retries once");
    expect(reads("/api/bungie/profile") === profileMid + 1, "the current inventory is not requested twice");
    expect((await page.text(dialog)).includes("Matches"), "the retry finds the matching slot without a click");
    await page.press("Escape");
    await page.waitFor(dialog, { gone: true });
  });

  await step("lo-set-check-again: an older copy of the slots offers Check again, which re-checks in place", async () => {
    const dialog = { role: "dialog", name: "Apply Raid to the game?" };
    const apply = { role: "button", name: "Apply in-game" };
    const again = { role: "button", name: "Check again" };
    const slotReads = () => stub.requests.filter((r) => r.method === "GET" && r.path.startsWith("/api/bungie/ingame-loadouts")).length;
    const stale = /Couldn’t verify your latest slots/;
    // Both requests lag behind the page, but all assigned slots still agree.
    stub.store.ingameSlotsAgeMs = 60_000;
    await page.waitFor(async () => (await page.count(apply)) === 1);
    await page.click(apply);
    await page.waitForText(/Checked against the game just now/, { within: dialog });
    expect((await page.text(dialog)).includes("Matches"), "older identical replies keep the verified match");
    await page.press("Escape");
    await page.waitFor(dialog, { gone: true });

    // An actual conflict with the newer page read stays Unsure.
    stub.store.ingameSlots = conflictingSlots;
    await page.click(apply);
    await page.waitForText(stale, { within: dialog });
    await page.waitFor(again, { within: dialog });
    let text = await page.text(dialog);
    expect(!/Matches|Update\b|Skipped/.test(text) && text.match(/Unsure/g)?.length === 3, "a stale read shows only Unsure");
    expect((await page.attr(apply, "disabled", { within: dialog })) === null, "stale slots allow Apply");
    expect(/Apply will update all available slots/.test(text), "the dialog explains how unsure slots will be saved");
    expect(!/Close this/.test(text), "the notice points at Check again, not at closing");
    await shot("stale", { within: dialog });

    // Still stale after the automatic retry. Manual retry remains available.
    const before = slotReads();
    await page.click(again);
    await page.waitFor(() => slotReads() > before);
    await page.waitForText(stale, { within: dialog });
    await page.waitFor(async () => (await page.attr(again, "disabled", { within: dialog })) === null);
    expect(slotReads() === before + 2, "Check again stops after one automatic retry");
    text = await page.text(dialog);
    expect(text.match(/Unsure/g)?.length === 3, "still stale: every slot stays Unsure");

    // Fresh slots cannot compensate for a missing inventory.
    stub.store.ingameSlots = originalSlots;
    stub.store.ingameSlotsAgeMs = 0;
    stub.store.profileAgeMs = 0;
    stub.store.incompleteProfile = true;
    await page.click(again);
    await page.waitForText(/Couldn’t verify your current inventory/, { within: dialog });
    expect((await page.text(dialog)).match(/Unsure/g)?.length === 3, "an incomplete profile hides all verdicts");
    expect((await page.attr(apply, "disabled", { within: dialog })) === null, "incomplete inventory allows Apply to retry");
    // A failed request is a single dialog error, with no per-slot verdicts.
    stub.store.ingameSlots = null;
    await page.click(again);
    await page.waitForText(/Couldn't load your in-game loadouts/, { within: dialog });
    expect(!/Unsure|Matches|Update\b/.test(await page.text(dialog)), "a failed request has no slot badges");
    expect((await page.attr(apply, "disabled", { within: dialog })) !== null, "a failed request disables Apply");
    stub.store.ingameSlots = originalSlots;
    // Bungie catches up; hold the next answer so the checking state can be seen.
    stub.store.incompleteProfile = false;
    stub.hold("/api/bungie/ingame-loadouts");
    await page.click(again);
    await page.waitForText(/Checking with Bungie/, { within: dialog });
    expect((await page.attr(again, "disabled", { within: dialog })) !== null, "Check again is disabled while it runs");
    expect((await page.attr(apply, "disabled", { within: dialog })) !== null, "Apply in-game can't start while checking");
    await shot("checking-again", { within: dialog });
    stub.release("/api/bungie/ingame-loadouts");
    await page.waitForText(/Checked against the game just now/, { within: dialog });
    await page.waitFor(again, { gone: true, within: dialog });
    text = await page.text(dialog);
    expect(/Matches/.test(text) && /The slot is empty/.test(text), "fresh: each slot shows its match and what differs");
    expect((await page.attr(apply, "disabled", { within: dialog })) === null, "Apply in-game is enabled again");
    await shot("checked-again");
    expect(stub.writes().filter((r) => r.path.startsWith("/api/bungie")).length === 0, "checking wrote nothing to the game");
  });

  await step("lo-set-apply-unsure: confirm an update while Bungie still serves old slots", async () => {
    const dialog = { role: "dialog", name: "Apply Raid to the game?" };
    const apply = { role: "button", name: "Apply in-game" };
    await page.press("Escape");
    await page.waitFor(dialog, { gone: true });
    stub.store.ingameSlotsAgeMs = 60_000;
    stub.store.ingameSlots = conflictingSlots;
    await page.waitFor(async () => (await page.count(apply)) === 1);
    await page.click(apply);
    await page.waitForText(/Apply will update all available slots/, { within: dialog });
    await page.click(apply, { within: dialog });
    const saves = () => stub.writes().filter(r => r.path === "/api/bungie/apply-loadout").map(r => r.body.snapshot?.loadoutIndex);
    await page.waitFor(() => saves().length >= 3, { timeout: 15000 });
    expect(saves().sort().join(",") === "0,1,2", "each unsure slot requested a save, including the previously matching slot");
  });
}
