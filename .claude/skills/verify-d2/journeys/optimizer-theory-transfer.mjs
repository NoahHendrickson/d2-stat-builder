// "Use in Builds" (opt-theory-transfer): a Theoretical card with all five pieces owned has
// the button; clicking it copies the Theoretical selections into Builds and opens it.
// Cards with a piece left to farm, and close builds, have none. It also ends a loadout link
// and turns Power matters off. See features/optimizer.md.
const ARMOR_BUCKETS = new Set([3448274439, 3551918588, 14239492, 20886954, 1585787867]);
const H = { weapons: 2996146975, health: 392767087, class: 1943323491, grenade: 1735777505, super: 144602215, melee: 4244567218 };

export const meta = {
  fixture: "full",
  // Fixture rolls never match a masterworked Tier 5 roll exactly (their off stats are 10/5/5),
  // so nothing is seated on Theoretical. Give the Hunter's five equipped legendaries the
  // Brawler roll Melee 30 / Health 25 / Weapons 20 (masterwork lifts the rest to 5); their
  // fixture tuning plug already tunes Weapons.
  profile: (profile) => {
    const r = profile.Response ?? profile;
    const [hunter] = Object.entries(r.characters.data).find(([, c]) => c.classType === 1);
    for (const item of r.characterEquipment.data[hunter].items) {
      if (!ARMOR_BUCKETS.has(item.bucketHash)) continue;
      const v = { melee: 30, health: 25, weapons: 20, class: 0, grenade: 0, super: 0 };
      r.itemComponents.stats.data[item.itemInstanceId] = {
        stats: Object.fromEntries(Object.entries(v).map(([k, value]) => [H[k], { statHash: H[k], value }])),
      };
    }
    return profile;
  },
  // A saved Hunter loadout to Optimize, so Builds starts linked to it.
  seed: (profile) => {
    const hunter = Object.values(profile.characters.data).find((c) => c.classType === 1).characterId;
    const armor = profile.characterEquipment.data[hunter].items.filter((i) => ARMOR_BUCKETS.has(i.bucketHash));
    return {
      loadouts: [{
        id: "11111111-1111-4111-8111-111111111111", createdAt: 1760000000000, updatedAt: 1760000000000, version: 1,
        loadout: {
          id: "dim-11111111", name: "Raid build", classType: 1,
          equipped: armor.map((i) => ({ hash: i.itemHash, id: i.itemInstanceId })),
          unequipped: [],
          parameters: { mods: [], assumeArmorMasterwork: 3, statConstraints: [] },
        },
      }],
    };
  },
};

const THEORY_TAB = { role: "tab", name: "Theoretical Builds" };
const BUILDS_TAB = { role: "tab", name: "Builds" };
const USE = { role: "button", name: "Use in Builds" };
const LINKED = { role: "note", name: /^Linked loadout/ };
const POWER = { role: "checkbox", name: /^Power matters/ };
const target = (stat) => ({ role: "spinbutton", name: `${stat} target value` });

export default async function ({ page, app, step, shot, expect, log }) {
  const setTarget = async (stat, v) => {
    await page.fill(target(stat), String(v));
    await page.press("Enter");
    await page.waitFor(async () => (await page.value(target(stat))) === String(v));
  };

  await step("opt-theory-transfer: Builds has its own picks first", async () => {
    await app.open("/loadouts");
    await page.click({ role: "button", name: "Actions for Raid build" });
    await page.click({ role: "menuitem", name: "Optimize" });
    await page.waitFor(LINKED, { timeout: 60000 });
    await setTarget("Grenade", 50);
    expect((await page.value(target("Grenade"))) === "50", "Builds starts with Grenade 50");
    await page.click(POWER);
    await page.waitFor(async () => (await page.attr(POWER, "aria-checked")) === "true");
    expect(await page.exists(LINKED), "Builds is linked to Raid build, with Power matters on");
  });

  await step("opt-theory-transfer: only fully owned cards offer it", async () => {
    await page.click(THEORY_TAB);
    await page.waitFor(async () => (await page.attr(THEORY_TAB, "aria-selected")) === "true");
    expect((await page.value(target("Grenade"))) === "0", "Theoretical has its own targets (Grenade 0)");
    await setTarget("Health", 100);
    await setTarget("Melee", 100);
    await page.waitFor(USE, { timeout: 60000 });
    log(`  ${await page.count(USE)} card(s) with Use in Builds`);
    const text = await page.evalJs(`(() => {
      const btn = [...document.querySelectorAll("button")].find((b) => /use in builds/i.test(b.innerText));
      let card = btn; for (let i = 0; i < 8 && card; i++) { card = card.parentElement; if (/Nothing to farm/i.test(card?.innerText ?? "")) break; }
      return card?.innerText ?? "";
    })()`);
    expect(/Nothing to farm/i.test(text), "the card with the button has nothing to farm");
    expect(/5 owned/i.test(text), "and says 5 owned");
    const plainCards = await page.evalJs(`[...document.body.innerText.matchAll(/Farm all 5|Farm \\d:/gi)].length`);
    log(`  cards with something to farm: ${plainCards}`);
    // The first card carrying the button, scrolled into view.
    await page.evalJs(`[...document.querySelectorAll("button")].find((b) => /use in builds/i.test(b.innerText)).scrollIntoView({ block: "center" })`);
    await shot("theory-card-with-button");
  });

  await step("opt-theory-transfer: Use in Builds copies the selections and opens Builds", async () => {
    await page.click({ ...USE, nth: 0 });
    await page.waitFor(async () => (await page.attr(BUILDS_TAB, "aria-selected")) === "true");
    expect((await page.value(target("Health"))) === "100", "Builds now has Health 100");
    expect((await page.value(target("Melee"))) === "100", "and Melee 100");
    expect((await page.value(target("Grenade"))) === "0", "and Builds' own Grenade 50 is replaced");
    expect(!(await page.exists(LINKED)), "the link to Raid build is gone");
    expect((await page.attr(POWER, "aria-checked")) === "false", "Power matters is off");
    await page.waitFor({ role: "progressbar", name: "Search progress" }, { gone: true, timeout: 60000 });
    await page.waitFor(async () => (await page.count({ role: "button", name: /Health \d+ Melee \d+/ })) > 0, { timeout: 60000 });
    const cards = await page.findAll({ role: "button", name: /Health \d+ Melee \d+/ });
    const names = await Promise.all(cards.map((c) => page.name(c)));
    log(`  ${names.length} build cards; first: ${names[0]}`);
    const ok = names.every((n) => {
      const h = Number(/Health (\d+)/.exec(n)?.[1]);
      const m = Number(/Melee (\d+)/.exec(n)?.[1]);
      return h >= 100 && m >= 100;
    });
    expect(ok, "every Builds card reaches Health 100 and Melee 100");
    // Builds opens at its top, not where the Theoretical card sat.
    const top = await page.evalJs(`(() => { let n = document.querySelector("[aria-label=\\"Which builds to show\\"]"); while (n && !/(auto|scroll)/.test(getComputedStyle(n).overflowY)) n = n.parentElement; return n ? n.scrollTop : -1; })()`);
    expect(top === 0, `the builds list is scrolled to the top (${top})`);
    await shot("builds-after-transfer");
  });

  await step("opt-theory-transfer: Theoretical keeps its selections", async () => {
    await page.click(THEORY_TAB);
    await page.waitFor(async () => (await page.attr(THEORY_TAB, "aria-selected")) === "true");
    expect((await page.value(target("Health"))) === "100", "Theoretical still has Health 100");
  });

  await step("opt-theory-transfer: no button while a piece is left to farm", async () => {
    // Grenade 150: the owned Brawlers make 25 and mods 50 more, so every card farms.
    await setTarget("Grenade", 150);
    await page.waitFor(async () => !(await page.exists(USE)), { timeout: 60000 });
    expect(!(await page.exists(USE)), "no Use in Builds once no card is fully owned");
    await shot("theory-no-button");
  });
}
