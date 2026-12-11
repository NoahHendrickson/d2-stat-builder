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
    expect(!(await page.exists({ role: "button", name: /check/i }, { within: dialog })), "no Check again while the read was fresh");
    await page.press("Escape");
    await page.waitFor(dialog, { gone: true });
    // Reopening checks again.
    await page.waitFor(async () => (await page.count(apply)) === 1);
    const slotsMid = reads("/api/bungie/ingame-loadouts");
    await page.click(apply);
    await page.waitFor(() => reads("/api/bungie/ingame-loadouts") > slotsMid);
    await page.waitForText(/Checked against the game just now/, { within: dialog });
    await page.press("Escape");
    await page.waitFor(dialog, { gone: true });
  });

  await step("lo-set-check-again: an older copy of the slots offers Check again, which re-checks in place", async () => {
    const dialog = { role: "dialog", name: "Apply Raid to the game?" };
    const apply = { role: "button", name: "Apply in-game" };
    const again = { role: "button", name: "Check again" };
    const slotReads = () => stub.requests.filter((r) => r.method === "GET" && r.path.startsWith("/api/bungie/ingame-loadouts")).length;
    const stale = /Bungie sent an older copy of your slots/;
    // Bungie answers with a copy minted a minute ago.
    stub.store.ingameSlotsAgeMs = 60_000;
    await page.waitFor(async () => (await page.count(apply)) === 1);
    await page.click(apply);
    await page.waitForText(stale, { within: dialog });
    await page.waitFor(again, { within: dialog });
    let text = await page.text(dialog);
    expect(!/Matches/.test(text) && /Update/.test(text), "a stale read compares nothing: every slot shows Update");
    expect(!/Close this/.test(text), "the notice points at Check again, not at closing");
    await shot("stale", { within: dialog });

    // Still stale: Check again reads once more and keeps the notice and the button.
    const before = slotReads();
    await page.click(again);
    await page.waitFor(() => slotReads() > before);
    await page.waitForText(stale, { within: dialog });
    await page.waitFor(async () => (await page.attr(again, "disabled", { within: dialog })) === null);
    expect(slotReads() === before + 1, "Check again re-read the slots once");
    text = await page.text(dialog);
    expect(/Update/.test(text) && !/Matches/.test(text), "still stale: every slot still shows Update");

    // Bungie catches up; hold the next answer so the checking state can be seen.
    stub.store.ingameSlotsAgeMs = 0;
    await page.evalJs(`(() => {
      const real = window.fetch;
      let held = true;
      window.__releaseSlots = () => { held = false; };
      window.fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (url.includes("/api/bungie/ingame-loadouts")) {
          while (held) await new Promise((r) => setTimeout(r, 25));
          window.fetch = real;
        }
        return real(input, init);
      };
    })()`);
    await page.click(again);
    await page.waitForText(/Checking with Bungie/, { within: dialog });
    expect((await page.attr(again, "disabled", { within: dialog })) !== null, "Check again is disabled while it runs");
    expect((await page.attr(apply, "disabled", { within: dialog })) !== null, "Apply in-game can't start while checking");
    await shot("checking-again", { within: dialog });
    await page.evalJs("window.__releaseSlots()");
    await page.waitForText(/Checked against the game just now/, { within: dialog });
    await page.waitFor(again, { gone: true, within: dialog });
    text = await page.text(dialog);
    expect(/Matches/.test(text) && /The slot is empty/.test(text), "fresh: each slot shows its match and what differs");
    expect((await page.attr(apply, "disabled", { within: dialog })) === null, "Apply in-game is enabled again");
    await shot("checked-again");
    expect(stub.writes().filter((r) => r.path.startsWith("/api/bungie")).length === 0, "checking wrote nothing to the game");
  });
}
