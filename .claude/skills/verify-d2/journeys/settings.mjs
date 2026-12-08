// Settings (/settings) and synced preferences: theme (this device only), clearing
// usage history, and sidebar links that sync to the
// account and can be reordered. See features/settings.md.
export const meta = { fixture: "small" };

export default async function ({ page, app, stub, step, shot, expect, log }) {
  const theme = () => page.evalJs("document.documentElement.dataset.appTheme ?? null");

  await step("open settings", async () => {
    await app.open("/settings");
    log(`  theme on load: ${await theme()}`);
    await shot("settings");
  });

  await step("set-theme: the Theme radios switch the app theme and persist", async () => {
    const group = { role: "radiogroup", name: "Theme" };
    for (const [radio, attr] of [["Normal", "normal"], ["Scene", null], ["Slate", "slate"]]) {
      await page.click({ role: "radio", name: radio }, { within: group });
      await page.waitFor(async () => (await theme()) === attr);
      expect((await page.attr({ role: "radio", name: radio }, "aria-checked", { within: group })) === "true", `${radio} checked, <html data-app-theme> = ${attr}`);
    }
    await page.click({ role: "radio", name: "Normal" }, { within: group });
    await page.waitFor(async () => (await theme()) === "normal");
    await app.open("/settings");
    expect((await theme()) === "normal", "Normal survives a reload");
    await shot("theme-normal");
  });

  await step("set-usage: the usage history section stays hidden while usage is paused", async () => {
    // BUILD_USAGE_PAUSED (src/lib/build-usage/paused.ts) hides the section.
    expect(!(await page.exists({ role: "button", name: "Clear history" })), "no Clear history button");
    expect(!(await page.exists({ role: "switch", name: "Record searches on this device" })), "no Record searches switch");
  });

  await step("set-sync: a sidebar link is pushed to /api/settings/links", async () => {
    await page.click({ role: "button", name: "Add a link" });
    const dialog = { role: "dialog", name: "Add a link" };
    await page.waitFor(dialog);
    await page.fill({ role: "textbox", name: "URL" }, "https://example.com/verify-d2", { within: dialog });
    await page.fill({ role: "textbox", name: "Name" }, "verify-d2 link", { within: dialog });
    await shot("link-form", { within: dialog });
    await page.click({ role: "button", name: "Add link" }, { within: dialog });
    await page.waitFor(dialog, { gone: true });
    const put = await page.waitFor(() => stub.requests.find((r) => r.method === "PUT" && r.path === "/api/settings/links"), { timeout: 10000 });
    log(`  PUT body: ${JSON.stringify(put.body)}`);
    expect(JSON.stringify(put.body).includes("example.com/verify-d2"), "the pushed links include the new URL");
    expect(stub.store.settings.links?.value?.length === 1, "the stored setting holds one link");
    await page.waitFor({ role: "link", name: /verify-d2/ }, { within: { role: "region", name: "Links" } });
    await shot("link-added");
  });

  await step("set-links-order: links reorder by mouse, keyboard and touch, and a click still opens one", async () => {
    const links = ["Alpha", "Bravo", "Charlie", ...Array.from({ length: 12 }, (_, i) => `Extra ${i + 1}`)]
      .map((name, i) => ({ id: `l${i}`, name, url: `https://example.com/${i}` }));
    stub.store.settings.links = { value: links, updatedAt: Date.now() + 60_000 };
    await app.open("/settings");
    const region = { role: "region", name: "Links" };
    const row = (name) => ({ role: "link", name: new RegExp(`^${name} `) });
    const order = (n = 3) => page.evalJs(`[...document.querySelectorAll('section[aria-label="Links"] li a')].slice(0, ${n}).map((a) => a.textContent.split(" ")[0]).join()`);
    await page.waitFor(async () => (await order()) === "Alpha,Bravo,Charlie");
    // Links open in a new tab; count them instead of leaving the page.
    const countOpens = () => page.evalJs(`(() => { window.opened = []; document.addEventListener("click", (e) => { const a = e.target.closest?.('a[target="_blank"]'); if (a && !e.defaultPrevented) { window.opened.push(a.getAttribute("href")); e.preventDefault(); } }); })()`);
    const opened = () => page.evalJs("window.opened.join()");
    await countOpens();

    await page.drag(row("Alpha"), row("Charlie"), { within: region, during: () => shot("link-dragging") });
    expect((await order()) === "Bravo,Charlie,Alpha", "a dropped link moves there and the others shift");
    await page.drag(row("Alpha"), row("Bravo"), { within: region, during: () => page.press("Escape") });
    expect((await order()) === "Bravo,Charlie,Alpha", "Escape cancels a drag");
    expect((await opened()) === "", "letting go of a drag opens nothing");
    await page.click(row("Alpha"), { within: region });
    expect((await opened()) === "https://example.com/0", "a click still opens the link");
    await page.waitFor(() => stub.last("PUT", "/api/settings/links")?.body?.value?.slice(0, 3).map((l) => l.name).join() === "Bravo,Charlie,Alpha");

    const grip = (name) => `[...document.querySelectorAll("[data-link-grip]")].find((b) => b.ariaLabel.startsWith("Reorder ${name}:"))`;
    await page.evalJs(`${grip("Alpha")}.focus()`);
    for (const key of ["ArrowUp", "ArrowUp", "ArrowUp"]) await page.press(key);
    expect((await order()) === "Alpha,Bravo,Charlie", "the grip's arrow keys move it, and stop at the top");
    expect(await page.evalJs(`document.activeElement === ${grip("Alpha")}`), "the grip keeps focus");
    await shot("link-grip-focused");
    for (let i = 0; i < 14; i++) await page.press("ArrowDown");
    expect(await page.evalJs(`(() => { const r = ${grip("Alpha")}.getBoundingClientRect(), u = ${grip("Alpha")}.closest("ul").getBoundingClientRect(); return r.top >= u.top && r.bottom <= u.bottom && !${grip("Alpha")}.closest("li").nextSibling; })()`), "at the end of a long list it stays in view");
    for (let i = 0; i < 14; i++) await page.press("ArrowUp");

    await page.click({ role: "button", name: "Collapse sidebar" });
    await page.drag({ role: "link", name: /^Alpha / }, { role: "link", name: /^Bravo / }, { within: region, during: () => shot("link-dragging-rail") });
    await page.click({ role: "button", name: "Expand sidebar" });
    await page.waitFor(row("Alpha"), { within: region });
    expect((await order()) === "Bravo,Alpha,Charlie", "the collapsed rail drags too");

    // A phone: the grip drags, scrolling the list at its edge; the rest of the row doesn't.
    await page.emulatePointer("coarse");
    await page.s("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await app.open("/settings");
    await page.click({ role: "button", name: "Open menu" });
    await page.waitFor(row("Bravo"), { within: region });
    await page.evalJs("Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))).then(() => true)");
    await countOpens();
    const touch = (type, x, y) => page.s("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    const box = (expr) => page.evalJs(`(() => { const r = ${expr}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, bottom: r.bottom }; })()`);
    const swipe = async (from, to, during) => {
      await touch("touchStart", from.x, from.y);
      for (const t of [0.2, 0.6, 1]) await touch("touchMove", from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
      await during?.();
      await touch("touchEnd");
    };
    const [bravo, charlie] = [await box(grip("Bravo")), await box(grip("Charlie"))];
    // Sideways as well, which would otherwise swipe the menu shut.
    await swipe(bravo, { x: bravo.x - 120, y: charlie.y }, () => shot("link-dragging-touch"));
    await page.waitFor(async () => (await order()) === "Alpha,Charlie,Bravo");
    expect(await page.exists(row("Bravo"), { within: region }), "dragging a grip leaves the menu open");
    const list = await box(`${grip("Alpha")}.closest("ul")`);
    const alpha = await box(grip("Alpha"));
    await swipe(alpha, { x: alpha.x, y: list.bottom + 10 }, () =>
      page.waitFor(() => page.evalJs(`(() => { const u = ${grip("Alpha")}.closest("ul"); return u.scrollTop > 0 && u.scrollTop + u.clientHeight >= u.scrollHeight - 1; })()`)));
    await page.waitFor(() => page.evalJs(`!${grip("Alpha")}.closest("li").nextSibling`));
    expect((await order(2)) === "Charlie,Bravo", "holding it at the edge scrolls a long list to its end");
    const before = await order(15);
    const name = await box(`${grip("Alpha")}.closest("li").querySelector("a")`);
    await swipe(name, { x: name.x, y: name.y + 60 });
    expect((await order(15)) === before, "a finger on the rest of the row only scrolls");
    expect((await opened()) === "", "none of it opened a link");
  });
}
