// Fashion on saved loadouts (/loadouts): pick an ornament and a shader for a piece in the
// editor, see them on the card, and Equip sends them as cosmetic targets. See
// features/loadouts.md (lo-fashion). The fixture's armor has no sockets, so the Hunter's
// equipped pieces get their two cosmetic sockets (shader at 4, ornament at 10, from the
// real definitions) and the profile gets a few unlocked shaders and helmet ornaments.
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
      data: {
        plugs: {
          [SHADER_SET]: [plug(GLASS), plug(IRON_BANNER)],
          [HUNTER_HEAD_SET]: [plug(HOLLOW_HEART)],
        },
      },
    };
    return profile;
  },
  seed: (profile) => {
    const armor = hunterArmor(profile);
    const t = 1760000000000;
    return {
      loadouts: [
        {
          id: "11111111-1111-4111-8111-111111111111", createdAt: t, updatedAt: t, version: 1,
          loadout: { id: "dim-1111", name: "Raid build", classType: 1, equipped: armor.map((i) => ({ hash: i.itemHash, id: i.itemInstanceId })), unequipped: [], parameters: { mods: [], assumeArmorMasterwork: 3 } },
        },
      ],
    };
  },
};

export default async function ({ page, app, stub, step, shot, expect, log }) {
  const card = { role: "article", name: "Raid build" };
  const drawer = { role: "dialog", name: "Edit loadout" };
  const edit = async () => {
    await page.click({ role: "button", name: "Actions for Raid build" });
    await page.click({ role: "menuitem", name: "Edit" });
    await page.waitFor(drawer);
  };
  const cell = (kind, state) => ({ role: "button", name: new RegExp(`^${kind} on Lightkin Mask: .*, ${state}$`, "i") });

  await step("lo-fashion: an untouched piece shows what it wears now", async () => {
    await app.open("/loadouts");
    await page.waitFor(card);
    // Nothing saved: the card still shows the look each piece wears now (faded).
    expect(
      await page.exists({ role: "image", name: /^Glass Keepsake — Wearing now/, nth: 0 }, { within: card }),
      "the card shows the worn shader when nothing is saved",
    );
    await edit();
    const shader = await page.name(cell("Shader", "wearing now"));
    expect(/Glass Keepsake/i.test(shader), `the shader cell shows the worn shader (${shader})`);
    expect(await page.exists(cell("Ornament", "wearing now")), "the ornament cell is unset too");
    await shot("editor-wearing-now");
  });

  await step("lo-fashion: picking an ornament and a shader saves them on the loadout", async () => {
    await page.click(cell("Shader", "wearing now"));
    await page.waitFor({ role: "searchbox", name: /^Search shaders for Lightkin Mask/ });
    await shot("shader-picker");
    await page.click({ role: "button", name: "Iron Banner Keepsake" });
    await page.waitFor(cell("Shader", "in this loadout"));
    await page.click(cell("Ornament", "wearing now"));
    await page.waitFor({ role: "searchbox", name: /^Search ornaments for Lightkin Mask/ });
    await page.click({ role: "button", name: "Hollow Heart Mask" });
    await page.waitFor(cell("Ornament", "in this loadout"));
    const note = await page.attr(cell("Shader", "in this loadout"), "aria-description");
    expect(/Wearing Glass Keepsake now/i.test(note ?? ""), `the picked shader notes what is worn now (${note})`);
    expect(!(await page.exists({ css: "[aria-label^=\"Fashion on Lightkin Mask\"] .truncate" })), "no captions under the cells");
    await shot("editor-picked");
    await page.click({ role: "button", name: "Save changes" }, { within: drawer });
    await app.toast(/Loadout updated/);
    const put = stub.last("PUT", "/api/loadouts/11111111");
    const stored = put?.body?.loadout?.parameters?.modsByBucket;
    log(`  stored: ${JSON.stringify(stored)}`);
    expect(
      put?.status === 200 && JSON.stringify(stored) === JSON.stringify({ [HELMET_BUCKET]: [HOLLOW_HEART, IRON_BANNER] }),
      "PUT /api/loadouts/:id stored only the helmet's two picks",
    );
    await page.waitFor({ role: "group", name: "Fashion" });
    await page.waitFor({ role: "image", name: /^Hollow Heart Mask — In this loadout/ }, { within: card });
    expect(
      await page.exists({ role: "image", name: /^Iron Banner Keepsake — In this loadout/ }, { within: card }),
      "the card shows the saved ornament and shader on the helmet",
    );
    expect(
      (await page.count({ role: "image", name: /— Wearing now/ }, { within: card })) >= 4,
      "the other pieces still show what they wear",
    );
    await shot("card-marks", { within: card });
  });

  await step("lo-fashion: Equip sends the fashion as cosmetic targets after the mods", async () => {
    await page.click({ role: "button", name: "Equip" }, { within: card });
    const done = await page.waitFor(async () => {
      const status = await page.findAll({ role: "status", name: /applied|Couldn't apply|Stopped applying/i });
      return status.length ? page.name(status[0]) : undefined;
    }, { timeout: 30000 });
    log(`  apply result: ${done}`);
    const apply = stub.last("POST", "/api/bungie/apply-loadout");
    const items = apply?.body?.targets?.items ?? [];
    const cosmetic = items.filter((t) => t.kind === "cosmetic");
    log(`  cosmetic targets: ${JSON.stringify(cosmetic)}`);
    expect(cosmetic.length === 1 && cosmetic[0].itemInstanceId === "inst31", "one cosmetic target, on the helmet");
    expect(
      JSON.stringify(cosmetic[0]?.sockets) ===
        JSON.stringify([{ index: 10, plug: HOLLOW_HEART, current: DEFAULT_ORNAMENT }, { index: 4, plug: IRON_BANNER, current: GLASS }]),
      "the ornament and shader sockets with what's worn now",
    );
    expect(items.findIndex((t) => t.kind === "cosmetic") === items.length - 1, "fashion is the last target");
    expect(/applied/i.test(done) && !/partially|couldn't/i.test(done), "the apply finished cleanly");
    await shot("applied");
    await page.click({ role: "button", name: /^Dismiss/ });
  });

  await step("lo-fashion: Use what it wears clears a pick", async () => {
    await edit();
    // The drawer slides up as it opens; a click mid-slide can land beside the cell.
    const use = { role: "button", name: "Use what it wears" };
    for (let i = 0; i < 3 && !(await page.exists(use)); i++) {
      await page.click(cell("Ornament", "in this loadout"));
      await page.waitFor(use, { timeout: 1500 }).catch(() => {});
    }
    await page.click(use);
    await page.waitFor(cell("Ornament", "wearing now"));
    await page.click({ role: "button", name: "Save changes" }, { within: drawer });
    await app.toast(/Loadout updated/);
    const stored = stub.last("PUT", "/api/loadouts/11111111")?.body?.loadout?.parameters?.modsByBucket;
    expect(JSON.stringify(stored) === JSON.stringify({ [HELMET_BUCKET]: [IRON_BANNER] }), `only the shader is left (${JSON.stringify(stored)})`);
  });
}
