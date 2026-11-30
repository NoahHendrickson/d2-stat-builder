// The Fashion tab (/loadouts?view=fashion) and Choose outfit. See features/loadouts.md
// (lo-outfits, lo-choose-outfit). Like loadouts-fashion.mjs, the Hunter's equipped armor
// gets its cosmetic sockets and the profile a few unlocks. The seed holds one regular
// loadout and one Hunter outfit (a loadout with only fashion).
const ARMOR = [3448274439, 3551918588, 14239492, 20886954, 1585787867];
const HELMET_BUCKET = 3448274439;
const DEFAULT_ORNAMENT = 702981643;
const SHADER_SET = 236342179;
const HUNTER_HEAD_SET = 667102694;
const GLASS = 1545278261; // Glass Keepsake: worn now
const IRON_BANNER = 3387636833; // Iron Banner Keepsake
const HOLLOW_HEART = 984977179; // Hollow Heart Mask

const hunterArmor = (profile) => {
  const hunter = Object.values(profile.characters.data).find((c) => c.classType === 1).characterId;
  return profile.characterEquipment.data[hunter].items.filter((i) => ARMOR.includes(i.bucketHash));
};

export const meta = {
  fixture: "full",
  profile: (profile) => {
    for (const item of hunterArmor(profile)) {
      const sockets = Array.from({ length: 11 }, () => ({ plugHash: 0, isEnabled: true, isVisible: true }));
      sockets[4] = { plugHash: GLASS, isEnabled: true, isVisible: true };
      sockets[10] = { plugHash: DEFAULT_ORNAMENT, isEnabled: true, isVisible: true };
      profile.itemComponents.sockets.data[item.itemInstanceId] = { sockets };
    }
    const plug = (plugItemHash) => ({ plugItemHash, canInsert: true, enabled: true });
    profile.profilePlugSets = {
      data: { plugs: { [SHADER_SET]: [plug(GLASS), plug(IRON_BANNER)], [HUNTER_HEAD_SET]: [plug(HOLLOW_HEART)] } },
    };
    return profile;
  },
  seed: (profile) => {
    const armor = hunterArmor(profile);
    const t = 1760000000000;
    const row = (id, loadout) => ({ id, createdAt: t, updatedAt: t, version: 1, loadout });
    return {
      loadouts: [
        row("11111111-1111-4111-8111-111111111111", {
          id: "dim-1111", name: "Raid build", classType: 1,
          equipped: armor.map((i) => ({ hash: i.itemHash, id: i.itemInstanceId })), unequipped: [],
          parameters: { mods: [], assumeArmorMasterwork: 3 },
        }),
        row("33333333-3333-4333-8333-333333333333", {
          id: "dim-3333", name: "Gold look", classType: 1, equipped: [], unequipped: [],
          parameters: { mods: [], assumeArmorMasterwork: 3, modsByBucket: { [HELMET_BUCKET]: [HOLLOW_HEART, IRON_BANNER] } },
        }),
      ],
    };
  },
};

export default async function ({ page, app, stub, step, shot, expect, log }) {
  const outfits = { role: "navigation", name: "Outfits" };

  await step("lo-outfits: outfits stay off the Conflux tab and list on Fashion", async () => {
    await app.open("/loadouts");
    await page.waitFor({ role: "article", name: "Raid build" });
    expect(!(await page.exists({ role: "article", name: "Gold look" })), "the outfit isn't a Conflux card");
    await page.click({ role: "tab", name: "Fashion" });
    // The character tabs (as on In-game) pick the class whose outfits show.
    await page.click({ role: "tab", name: /^Hunter, Power/ });
    await page.waitFor({ role: "group", name: "Gold look" }, { within: outfits });
    expect(/view=fashion/.test(await page.evalJs("location.search")), "the tab is in the URL");
    expect(!(await page.exists({ role: "article", name: "Gold look" })), "nothing is open until Edit");
    await shot("fashion-tab");
  });

  await step("lo-outfits: Apply puts the outfit on what's worn, moving nothing", async () => {
    // Each card has Apply along its bottom, and Edit in its menu.
    await page.click({ role: "button", name: "Apply Gold look" });
    await page.waitFor(() => stub.last("POST", "/api/bungie/apply-loadout"), { timeout: 15000 });
    const body = stub.last("POST", "/api/bungie/apply-loadout").body;
    log(`  targets: ${JSON.stringify(body.targets.items)}`);
    expect(body.items.length === 0, "no item is equipped or moved");
    expect(
      body.targets.items.length === 1 &&
        body.targets.items[0].kind === "cosmetic" &&
        body.targets.items[0].itemInstanceId === "inst31" &&
        JSON.stringify(body.targets.items[0].sockets.map((s) => s.plug)) === JSON.stringify([HOLLOW_HEART, IRON_BANNER]),
      "one cosmetic target on the worn helmet, ornament then shader",
    );
    await page.waitFor({ role: "status", name: /applied/i }, { timeout: 15000 });
    await shot("applied");
    await page.click({ role: "button", name: /^Dismiss/ });
  });

  await step("lo-outfits: Edit (in the card menu) opens the outfit in the drawer", async () => {
    await page.click({ role: "button", name: "Actions for Gold look" });
    await page.click({ role: "menuitem", name: "Edit" });
    await page.waitFor({ role: "article", name: "Gold look" });
    const shader = await page.name({ role: "button", name: /^Shader on Hunter Helmet: .*, in this loadout$/i });
    expect(/Iron Banner Keepsake/i.test(shader), `the open outfit shows its shader (${shader})`);
    await shot("edit-drawer");
    await page.click({ role: "button", name: "Cancel" });
    await page.waitFor({ role: "article", name: "Gold look" }, { gone: true });
  });

  await step("lo-outfits: New outfit starts from an exotic, then Copy from equipped, Save", async () => {
    await page.click({ role: "button", name: "New outfit" });
    const hunterExotics = { role: "region", name: "Hunter exotics" };
    await page.waitFor(hunterExotics);
    await shot("exotic-picker");
    const exoticName = await page.name({ role: "button", name: /./, nth: 0 }, { within: hunterExotics });
    // The list is searchable.
    await page.fill({ role: "searchbox", name: "Search exotics" }, exoticName.slice(0, 6));
    await page.waitFor(async () => (await page.count({ role: "button", name: /./ }, { within: hunterExotics })) >= 1);
    const matches = await page.findAll({ role: "button", name: /./ }, { within: hunterExotics });
    expect(matches.length < 10, `searching narrows the list (${matches.length} left)`);
    await page.click({ role: "button", name: exoticName }, { within: hunterExotics });
    await page.waitFor({ role: "article", name: `${exoticName} look` });
    expect(
      await page.exists({ role: "button", name: `Built around ${exoticName}. Change exotic` }),
      `the outfit is built around ${exoticName}`,
    );
    await page.click({ role: "button", name: "Copy from equipped" });
    await page.waitFor({ role: "button", name: /^Shader on Hunter Helmet: Glass Keepsake, in this loadout$/i });
    await page.fill({ role: "textbox", name: "Outfit name" }, "Worn look");
    await page.click({ role: "button", name: "Save" });
    await app.toast(/Outfit saved/);
    const post = stub.last("POST", "/api/loadouts");
    const loadout = post?.body?.loadout;
    log(`  saved: ${JSON.stringify(loadout?.parameters?.modsByBucket)}`);
    expect(post?.status === 201 || post?.status === 200, `POST /api/loadouts answered ${post?.status}`);
    expect(loadout?.equipped?.length === 0 && loadout?.parameters?.mods?.length === 0, "an outfit has no items and no mods");
    expect(Number.isInteger(loadout?.parameters?.exoticArmorHash), "it stores the exotic it's built around");
    expect(JSON.stringify(loadout?.parameters?.modsByBucket?.[HELMET_BUCKET]) === JSON.stringify([DEFAULT_ORNAMENT, GLASS]), "the helmet's worn look was copied");
    // Saved, the drawer closes and the outfit has its card.
    await page.waitFor({ role: "group", name: "Worn look" }, { within: outfits });
    await page.waitFor({ role: "article", name: "Worn look" }, { gone: true });
    expect(
      await page.exists({ role: "image", name: exoticName }, { within: { role: "group", name: "Worn look" } }),
      "its card shows the exotic it's built around",
    );
    await shot("saved-outfit");
  });

  await step("lo-choose-outfit: Choose outfit copies an outfit into a loadout", async () => {
    await page.click({ role: "tab", name: "Conflux" });
    await page.waitFor({ role: "article", name: "Raid build" });
    await page.click({ role: "button", name: "Actions for Raid build" });
    await page.click({ role: "menuitem", name: "Edit" });
    const drawer = { role: "dialog", name: "Edit loadout" };
    await page.waitFor(drawer);
    const choose = { role: "button", name: "Choose outfit" };
    const option = { role: "option", name: /^Gold look/ };
    // The drawer slides up as it opens; a click mid-slide can land beside the button.
    for (let i = 0; i < 3 && !(await page.exists(option)); i++) {
      await page.click(choose);
      await page.waitFor(option, { timeout: 1500 }).catch(() => {});
    }
    await shot("choose-outfit");
    await page.click(option);
    await app.toast(/Copied Gold look/);
    await page.waitFor({ role: "button", name: /^Shader on Lightkin Mask: Iron Banner Keepsake, in this loadout$/i });
    await page.click({ role: "button", name: "Save changes" }, { within: drawer });
    await app.toast(/Loadout updated/);
    const stored = stub.last("PUT", "/api/loadouts/11111111")?.body?.loadout?.parameters?.modsByBucket;
    expect(JSON.stringify(stored) === JSON.stringify({ [HELMET_BUCKET]: [HOLLOW_HEART, IRON_BANNER] }), `the loadout stores the outfit's picks (${JSON.stringify(stored)})`);
  });

  await step("lo-outfits: a shared outfit opens on the Fashion tab, unsaved", async () => {
    const shared = {
      version: 1,
      loadout: {
        id: "dim-share", name: "Shared look", classType: 1, equipped: [], unequipped: [],
        parameters: { mods: [], assumeArmorMasterwork: 3, modsByBucket: { [HELMET_BUCKET]: [IRON_BANNER] } },
      },
    };
    const origin = await page.evalJs("location.origin");
    const posts = stub.requests.filter((r) => r.method === "POST" && r.path === "/api/loadouts").length;
    await page.goto("about:blank");
    await page.goto(`${origin}/loadouts#${new URLSearchParams({ import: JSON.stringify(shared) })}`);
    await page.waitFor({ role: "article", name: "Shared look" }, { timeout: 20000 });
    expect(/view=fashion/.test(await page.evalJs("location.search")), "the page moved to the Fashion tab");
    expect(!(await page.exists({ role: "dialog", name: "Import shared loadout" })), "no Conflux import drawer");
    expect(await page.exists({ role: "button", name: "Save" }), "it waits unsaved, with Save");
    expect(stub.requests.filter((r) => r.method === "POST" && r.path === "/api/loadouts").length === posts, "nothing saved yet");
    await shot("shared-outfit");
  });

  await step("lo-outfits: a shader picked with Apply to all slots goes on every slot", async () => {
    const arms = { role: "button", name: /^Shader on Hunter Arms: / };
    await page.click(arms);
    await page.click({ role: "checkbox", name: "Apply to all slots" });
    await page.click({ role: "button", name: "Glass Keepsake" });
    const glass = { role: "button", name: /^Shader on Hunter .*: Glass Keepsake, in this loadout$/ };
    await page.waitFor(async () => (await page.count(glass)) === 5);
    expect((await page.count(glass)) === 5, "all five slots wear the shader");
    // It stays checked for the next pick.
    await page.click(arms);
    expect((await page.attr({ role: "checkbox", name: "Apply to all slots" }, "aria-checked")) === "true", "the box stays checked");
    await page.press("Escape");
    await shot("shader-to-all");
  });

  await step("lo-outfits: shaders can be searched by color", async () => {
    await page.click({ role: "button", name: /^Shader on Hunter Helmet: / });
    const search = { role: "searchbox", name: /^Search shaders for/ };
    // Glass Keepsake's icon is blue and black; Iron Banner Keepsake's is orange.
    await page.fill(search, "blue");
    await page.waitFor({ role: "button", name: "Iron Banner Keepsake" }, { gone: true });
    expect(await page.exists({ role: "button", name: "Glass Keepsake" }), "\"blue\" finds Glass Keepsake");
    // A color still being typed already matches.
    await page.fill(search, "oran");
    await page.waitFor({ role: "button", name: "Glass Keepsake" }, { gone: true });
    expect(await page.exists({ role: "button", name: "Iron Banner Keepsake" }), "\"oran\" already finds Iron Banner Keepsake");
    await page.fill(search, "blu");
    await page.waitFor({ role: "button", name: "Iron Banner Keepsake" }, { gone: true });
    expect(await page.exists({ role: "button", name: "Glass Keepsake" }), "\"blu\" already finds Glass Keepsake");
    await page.fill(search, "orange");
    await page.waitFor({ role: "button", name: "Glass Keepsake" }, { gone: true });
    expect(await page.exists({ role: "button", name: "Iron Banner Keepsake" }), "\"orange\" finds Iron Banner Keepsake");
    await shot("shader-color-search");
    await page.press("Escape");
  });
}
