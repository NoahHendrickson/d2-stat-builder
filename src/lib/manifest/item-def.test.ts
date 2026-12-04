import { describe, expect, it } from "vitest";
import type { DestinyInventoryItemDefinition } from "bungie-api-ts/destiny2";
import { ITEM_DEF_KEYS, projectItemDef, projectItemDefLean, type ItemDef } from "./item-def";

const armor = {
  hash: 111,
  index: 5,
  itemType: 2,
  itemSubType: 26,
  itemCategoryHashes: [20, 45],
  itemTypeDisplayName: "Helmet",
  itemTypeAndTierDisplayName: "Legendary Helmet",
  classType: 1,
  redacted: false,
  flavorText: "flavor",
  isFeaturedItem: true,
  iconWatermark: "/w.png",
  iconWatermarkFeatured: "/wf.png",
  iconWatermarkShelved: "/ws.png",
  displayProperties: { name: "Hood", icon: "/i.png", description: "d", hasIcon: true },
  inventory: { bucketTypeHash: 3448274439, tierType: 5, tierTypeName: "Legendary", stackUniqueLabel: "x" },
  equippingBlock: { equipableItemSetHash: 99, uniqueLabel: "" },
  investmentStats: [
    { statTypeHash: 1, value: 10, isConditionallyActive: false, extra: 1 },
    { statTypeHash: 2, value: 5, isConditionallyActive: true },
  ],
  perks: [{ perkHash: 7, requirementDisplayString: "r", perkVisibility: 2 }],
  quality: { currentVersion: 1, displayVersionWatermarkIcons: ["/a", "/b"], versions: [] },
  sockets: {
    detail: "big",
    socketCategories: [{ socketCategoryHash: 1 }],
    intrinsicSockets: [{ plugItemHash: 1 }],
    socketEntries: [
      { socketTypeHash: 10, singleInitialItemHash: 20, reusablePlugItems: [{ plugItemHash: 30 }], defaultVisible: true },
      { socketTypeHash: 11, singleInitialItemHash: 0, reusablePlugSetHash: 40, randomizedPlugSetHash: 41, reusablePlugItems: [] },
    ],
  },
  stats: { statGroupHash: 1, stats: {} },
  translationBlock: { weaponPatternHash: 0 },
  action: { verbName: "Dismantle" },
} as unknown as DestinyInventoryItemDefinition;

describe("projectItemDef", () => {
  it("keeps exactly the fields the app reads and drops the rest", () => {
    const out = projectItemDef(armor);
    expect(out).toEqual({
      hash: 111,
      itemType: 2,
      itemCategoryHashes: [20, 45],
      itemTypeDisplayName: "Helmet",
      classType: 1,
      redacted: false,
      flavorText: "flavor",
      isFeaturedItem: true,
      iconWatermark: "/w.png",
      iconWatermarkFeatured: "/wf.png",
      displayProperties: { name: "Hood", icon: "/i.png", description: "d" },
      inventory: { bucketTypeHash: 3448274439, tierType: 5 },
      equippingBlock: { equipableItemSetHash: 99 },
      investmentStats: [
        { statTypeHash: 1, value: 10, isConditionallyActive: false },
        { statTypeHash: 2, value: 5, isConditionallyActive: true },
      ],
      perks: [{ perkHash: 7, perkVisibility: 2 }],
      quality: { currentVersion: 1, displayVersionWatermarkIcons: ["/a", "/b"] },
      sockets: {
        socketEntries: [
          { socketTypeHash: 10, singleInitialItemHash: 20 },
          { socketTypeHash: 11, singleInitialItemHash: 0, reusablePlugSetHash: 40, randomizedPlugSetHash: 41 },
        ],
      },
    } satisfies ItemDef);
  });

  it("keeps every key of ItemDef when the source has them all", () => {
    // A def with every block present: the projection's key set must be exactly the
    // type's key set, so a field added to ItemDef but not to projectItemDef is caught.
    const full = { ...armor, collectibleHash: 42, breakerTypeHash: 485622768, tooltipNotifications: [{ displayString: "n", displayStyle: "s" }], plug: { plugCategoryIdentifier: "enhancements.v2_head", insertionMaterialRequirementHash: 0, isDummyPlug: false, insertionRules: [] } } as unknown as DestinyInventoryItemDefinition;
    expect(Object.keys(projectItemDef(full)).sort()).toEqual([...ITEM_DEF_KEYS].sort());
  });

  it("lean is the full projection without sockets, stats, perks, notes and flavor text", () => {
    const full = { ...armor, collectibleHash: 42, breakerTypeHash: 485622768, tooltipNotifications: [{ displayString: "n", displayStyle: "s" }], plug: { plugCategoryIdentifier: "enhancements.v2_head", insertionMaterialRequirementHash: 0, isDummyPlug: false, insertionRules: [{ failureMessage: "x" }], energyCost: { energyCost: 3 } } } as unknown as DestinyInventoryItemDefinition;
    const { sockets: _s, tooltipNotifications: _n, ...rest } = projectItemDef(full);
    void _s;
    void _n;
    expect(projectItemDefLean(full)).toEqual({ ...rest, flavorText: "", investmentStats: [], perks: [] });
  });

  it("keeps tooltip notes on armor mods and artifact perks only", () => {
    const withNotes = (plugCategoryIdentifier: string) =>
      projectItemDef({
        ...armor,
        tooltipNotifications: [{ displayString: "Only active in the raid.", displayStyle: "ui_display_style_info" }],
        plug: { plugCategoryIdentifier, insertionRules: [] },
      } as unknown as DestinyInventoryItemDefinition).tooltipNotifications;
    expect(withNotes("enhancements.raid_descent")).toEqual([{ displayString: "Only active in the raid." }]);
    expect(withNotes("artifact_perks")).toEqual([{ displayString: "Only active in the raid." }]);
    // Subclass notes are unlock-state messages ("Ability not yet unlocked").
    expect(withNotes("hunter.arc.movement")).toBeUndefined();
  });

  it("keeps a weapon's crafting recipe hash", () => {
    const weapon = { ...armor, itemType: 3, inventory: { ...armor.inventory, recipeItemHash: 7 } } as DestinyInventoryItemDefinition;
    expect(projectItemDef(weapon).inventory).toEqual({ bucketTypeHash: 3448274439, tierType: 5, recipeItemHash: 7 });
  });

  it("keeps inline socket plug lists only on subclass items", () => {
    const subclass = { ...armor, itemType: 16 } as DestinyInventoryItemDefinition;
    const out = projectItemDef(subclass);
    expect(out.sockets?.socketEntries[0].reusablePlugItems).toEqual([{ plugItemHash: 30 }]);
    expect(out.sockets?.socketEntries[1].reusablePlugItems).toEqual([]);
    expect(projectItemDef(armor).sockets?.socketEntries[0]).not.toHaveProperty("reusablePlugItems");
  });

  it("projects plug blocks and leaves collectibleHash absent when it is absent", () => {
    const mod = {
      hash: 5,
      itemType: 19,
      classType: 3,
      redacted: false,
      displayProperties: { name: "Mod", icon: "", description: "" },
      investmentStats: [],
      perks: [],
      plug: {
        plugCategoryIdentifier: "enhancements.v2_general",
        plugCategoryHash: 1,
        insertionMaterialRequirementHash: 3,
        isDummyPlug: false,
        energyCost: { energyCost: 3, energyTypeHash: 0 },
        insertionRules: [{ failureMessage: "no" }],
        enabledRules: [{ failureMessage: "x" }],
        uiPlugLabel: "",
      },
    } as unknown as DestinyInventoryItemDefinition;
    const out = projectItemDef(mod);
    expect(out.plug).toEqual({
      plugCategoryIdentifier: "enhancements.v2_general",
      insertionMaterialRequirementHash: 3,
      isDummyPlug: false,
      energyCost: { energyCost: 3 },
      insertionRules: [{ failureMessage: "no" }],
    });
    expect(out).not.toHaveProperty("collectibleHash");
    expect(projectItemDef({ ...mod, collectibleHash: 0 } as DestinyInventoryItemDefinition).collectibleHash).toBe(0);
    expect(out).not.toHaveProperty("inventory");
    expect(out).not.toHaveProperty("sockets");
    expect(out).not.toHaveProperty("quality");
  });

  it("tolerates defs missing the always-present blocks", () => {
    const bare = { hash: 1, itemType: 0, classType: 3, redacted: true } as unknown as DestinyInventoryItemDefinition;
    expect(projectItemDef(bare)).toEqual({
      hash: 1,
      itemType: 0,
      classType: 3,
      redacted: true,
      displayProperties: {},
      investmentStats: [],
      perks: [],
    });
  });
});
