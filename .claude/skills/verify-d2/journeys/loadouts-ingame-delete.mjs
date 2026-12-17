// Use a different character from the most recently played Hunter.
export { meta } from "./loadouts.mjs";

export default async function ({ page, app, stub, step, shot, expect }) {
  await step("lo-ingame-delete-all: select all on the current character and confirm once", async () => {
    await app.open("/loadouts");
    await page.click({ role: "tab", name: "In-game" });
    await page.click({ role: "tab", name: /^Titan, Power/i });
    await page.waitFor({ role: "radio", name: "Slot 2, Dungeon" });
    const open = { role: "button", name: "Delete loadouts" };
    const dialog = { role: "dialog", name: "Delete in-game loadouts" };
    const all = { role: "checkbox", name: "Select all" };
    const review = { role: "button", name: "Delete 2 loadouts" };
    const deletes = () => stub.requests.filter((r) => r.method === "DELETE");
    await shot("in-game");
    await page.click(open);
    await page.waitFor(all);
    await page.click(all);
    await page.waitFor(review);
    await shot("select-all");
    await page.click(review);
    await page.waitForText(/Delete 2 in-game loadouts from your Titan\? This can't be undone/i, { within: dialog });
    await page.click({ role: "button", name: "Back" }, { within: dialog });
    await page.click(all);
    expect((await page.attr({ role: "button", name: "Delete loadout" }, "disabled")) !== null, "unchecking clears the picks");
    await page.click(all);
    await page.click(review);
    await shot("confirm");
    expect(deletes().length === 0, "nothing deleted before explicit confirmation");
    await page.click({ role: "button", name: "Delete 2 in-game loadouts" });
    await page.waitFor(dialog, { gone: true });
    await app.toast(/Deleted 2 in-game loadouts/);
    const sent = deletes();
    expect(sent.length === 2 && sent.every((r, i) =>
      r.path === "/api/bungie/ingame-loadouts" && r.body.characterId === "c2" && r.body.loadoutIndex === i + 1
    ), "only the Titan's two filled slots were targeted");
    expect(Date.parse(sent[1].t) - Date.parse(sent[0].t) >= 1000, "writes were at least a second apart");
    await page.waitFor({ role: "radio", name: "Slot 3, Empty" });
    expect((await page.attr(open, "disabled")) !== null, "the empty grid disables Delete loadouts");
  });
}
