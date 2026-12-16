"use client";

import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Image from "next/image";
import { ClassGlyph, classGlyphMaxWidth, hasClassGlyph } from "@/components/class-glyph";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ASCENDANT_SHARD_HASH,
  ENHANCEMENT_CORE_HASH,
  ENHANCEMENT_PRISM_HASH,
  GLIMMER_HASH,
} from "@/lib/armory/masterwork";
import { BUNGIE_IMAGE_BASE } from "@/lib/bungie/constants";
import { ACCOUNT_ROWS, SLOT_ROWS, groupsForVaultTab, type SlotRow } from "@/lib/inventory/buckets";
import {
  ASCENDANT_ALLOY_HASH,
  BRIGHT_DUST_HASH,
  OTHER_BUCKET,
  type InventoryItem,
  type ManagerInventory,
} from "@/lib/inventory/build";
import {
  groupItems,
  setViewSettings,
  useViewSettings,
  VAULT_TAB_LABELS,
  VAULT_TABS,
  type GroupKey,
  type ItemGroup,
  type VaultTab,
} from "@/lib/inventory/view-settings";
import {
  GROUP_GAP_X_PX,
  MARKER_GAP_PX,
  layoutVault,
  lineOfItem,
  linesBetween,
  mountedLineIndices,
  nextVisibleSpan,
  type TileMetrics,
  type VaultBucket,
  type VaultCaptionLine,
  type VaultSection,
  type VaultTileLine,
} from "@/lib/inventory/vault-layout";
import { useStoreSelector } from "@/lib/value-store";
import { cn } from "@/lib/utils";
import { weaponTypeIcon } from "@/lib/weapons/weapon-type-icon-paths";
import { ItemTile } from "./item-tile";
import { useItemComparator } from "./view-menu";
import { PINNED_PLATE, dragStore, usePhoneLayout, useTileMetrics } from "./manager-context";
import { PLATE_HEIGHT, STRIP_HEIGHT } from "./character-plate";
import { DropZone } from "./manager-drop-zone";
import { createScrollMeasures } from "@/lib/scroll-measures";

/** Above and below a slot's tiles: the slot rows' drop zones are padded this much. */
const SLOT_PAD_PX = 4;

/**
 * Where the vault's header sits, which sets how it pins and how tall its nameplate is:
 * behind the phone's Vault `tab`; `below` the character columns or rows, pinned across the
 * page's width; `beside` the character rows, pinned to the top of its own pane. Beside or
 * below the rows, the nameplate is as tall as the character strips.
 */
export type VaultPlacement = "tab" | "below-columns" | "below-rows" | "beside-rows";

/** Below the characters: across the page's whole width, gutters too, like the search bar. */
const PINNED_BELOW =
  "sticky top-8 z-10 -mx-4 -mt-3 px-4 py-3 group-data-scrolled/manager:d2-sticky-fill lg:-mx-6 lg:px-6";

const HEADER_PLACEMENTS: Record<
  VaultPlacement | "aligned" | "aligned-compact",
  { className: string; plate: string }
> = {
  tab: { className: "pb-3", plate: PLATE_HEIGHT },
  "below-columns": { className: PINNED_BELOW, plate: PLATE_HEIGHT },
  "below-rows": { className: PINNED_BELOW, plate: STRIP_HEIGHT },
  "beside-rows": {
    className: "sticky top-0 z-10 pb-3 group-data-scrolled/vault:d2-sticky-fill",
    plate: STRIP_HEIGHT,
  },
  // Beside the nameplates, the header runs on into the postmasters' row (the vault has
  // none), so its tabs don't stretch the nameplate row and leave a band under them.
  aligned: { className: cn(PINNED_PLATE, "row-span-2 self-start"), plate: PLATE_HEIGHT },
  // Compact, it shares the character tabs' row, its own tabs level with theirs.
  "aligned-compact": { className: cn(PINNED_PLATE, "justify-between"), plate: PLATE_HEIGHT },
};

/** Height the class sigil draws at beside a group of armor. */
const CLASS_MARKER_PX = 32;
/**
 * The sigils differ in width, so every class group with one keeps the widest's column,
 * its sigil centred in it: groups that start a line all start their tiles at the same x.
 */
const CLASS_MARKER_WIDTH = classGlyphMaxWidth(CLASS_MARKER_PX);

/** Width of a group's marker (see GroupMarker), or 0 when its grouping draws none. */
function markerWidth(groupBy: GroupKey, { items }: ItemGroup, tiles: TileMetrics): number {
  const item = items[0];
  if (!item) return 0;
  if (groupBy === "class") return hasClassGlyph(item.classType) ? CLASS_MARKER_WIDTH : 0;
  // Only weapons have an ammo type; a type without a silhouette keeps its column.
  return groupBy === "type" && item.ammoType !== undefined ? tiles.tile : 0;
}

function makeVaultBucket(
  key: string,
  label: string | undefined,
  groupBy: GroupKey,
  groups: readonly ItemGroup[],
  phone: boolean,
  tiles: TileMetrics,
): VaultBucket {
  return {
    key,
    label,
    groupBy,
    groups,
    ...(phone
      ? // Each group on its own lines under its name.
        { stacked: true, markerWidth: () => 0, captions: true }
      : // No text labels: groups sit side by side, except types, which get a line each.
        {
          stacked: groupBy === "type",
          markerWidth: (group: ItemGroup) => markerWidth(groupBy, group, tiles),
        }),
  };
}

/** One entry per slot for this mounted vault. Unchanged slots keep their section
 * references so their VaultLines skip layout when another item moves. */
function createVaultBuckets(
  compare: (a: InventoryItem, b: InventoryItem) => number,
  phone: boolean,
  tiles: TileMetrics,
) {
  const cache = new Map<string, {
    items: readonly InventoryItem[] | undefined;
    bucket: VaultBucket;
    singleSection: readonly VaultSection[];
  }>();

  return (key: string, label: string | undefined, items: readonly InventoryItem[] | undefined, groupBy: GroupKey) => {
    const prev = cache.get(key);
    if (prev && prev.items === items && prev.bucket.groupBy === groupBy) return prev;

    const groups = groupItems([...(items ?? [])].sort(compare), groupBy);
    const bucket = makeVaultBucket(key, label, groupBy, groups, phone, tiles);
    const next = { items, bucket, singleSection: [{ buckets: [bucket] }] };
    cache.set(key, next);
    return next;
  };
}

/**
 * The vault as sections of sorted, grouped buckets, ready to lay out: the tab's gear
 * (one bucket per character slot, keyed by its hash), then (on All) what has no row of
 * its own and the account-wide inventories. On phones every bucket and group is named in
 * text above its tiles, in place of the markers beside them.
 */
function useVaultSections(
  vault: ManagerInventory["vault"],
  account: ManagerInventory["account"],
) {
  const { weaponGroup, armorGroup, vaultTab } = useViewSettings();
  const compare = useItemComparator();
  const phone = usePhoneLayout();
  const tiles = useTileMetrics();
  const getBucket = useMemo(() => createVaultBuckets(compare, phone, tiles), [compare, phone, tiles]);
  const other = vault[OTHER_BUCKET];

  const { gear, bySlot } = useMemo(() => {
    // Weapons and armor each follow their own grouping; the rest isn't grouped.
    const groupFor = (label: string): GroupKey =>
      label === "Weapons" ? weaponGroup : label === "Armor" ? armorGroup : "none";
    // The Weapons and Armor tabs show just that section; All shows every one.
    const shown = groupsForVaultTab(vaultTab);
    const sections: VaultSection[] = [];
    const slotMap = new Map<string, readonly VaultSection[]>();
    for (const group of shown) {
      const groupBy = groupFor(group.label);
      const buckets: VaultBucket[] = [];
      for (const row of group.rows) {
        const key = String(row.hash);
        const cached = getBucket(key, row.label, vault[row.hash], groupBy);
        buckets.push(cached.bucket);
        slotMap.set(key, cached.singleSection);
      }
      sections.push({ heading: group.label, buckets });
    }
    return { gear: sections, bySlot: slotMap };
  }, [vault, getBucket, weaponGroup, armorGroup, vaultTab]);

  const extra = useMemo<readonly VaultSection[]>(() => {
    if (vaultTab !== "all") return NO_SECTIONS;
    const sections: VaultSection[] = [];
    if (other && other.length > 0) {
      sections.push({
        heading: "Other",
        buckets: [getBucket("other", undefined, other, "none").bucket],
      });
    }
    sections.push({
      heading: "Account",
      buckets: ACCOUNT_ROWS.map(
        (row) => getBucket(`account:${row.hash}`, row.label, account[row.hash], "none").bucket,
      ),
    });
    return sections;
  }, [account, other, getBucket, vaultTab]);

  return { gear, bySlot, extra };
}

const NO_SECTIONS: readonly VaultSection[] = [];

/**
 * The legacy layout's vault, as the grid's last column (a subgrid on the characters' rows):
 * its tabs and header beside the nameplates and postmasters, then each slot's tiles level
 * with that slot on the characters, and last what no character slot holds. The whole
 * column is one drop target.
 */
export const AlignedVault = memo(function AlignedVault({
  inventory,
  headerRows,
  rowSpan,
  rows = SLOT_ROWS,
  flow = false,
  action,
}: {
  inventory: ManagerInventory;
  /** Rows above the postmasters' row: the vault's header takes the first. */
  headerRows: number;
  rowSpan: number;
  /** The characters' slot rows, each with the vault's tiles for that slot level with it. */
  rows?: readonly SlotRow[];
  /**
   * Run the vault's tiles from the first slot row on down, not each slot level with its
   * row (the grid's last row must be flexible, to take what they need past the slots).
   */
  flow?: boolean;
  /** A control beside the vault's tabs. */
  action?: ReactNode;
}) {
  const { gear, bySlot, extra } = useVaultSections(inventory.vault, inventory.account);
  const flowing = useMemo(() => gear.map((section) => ({ buckets: section.buckets })), [gear]);

  return (
    <DropZone
      to={{ kind: "vault" }}
      label="Vault"
      className="grid min-w-0 grid-rows-subgrid pl-3"
      style={{ gridColumn: "-2", gridRow: `1 / span ${rowSpan}` }}
    >
      {headerRows === 1 ? (
        <VaultHeader inventory={inventory} placement="aligned" action={action} />
      ) : (
        <>
          <VaultHeader inventory={inventory} placement="aligned-compact" action={action} />
          {/* Down to the postmasters' row: nothing of the vault's own. */}
          <div style={{ gridRow: `span ${headerRows}` }} />
        </>
      )}
      {flow ? (
        <div className="min-w-0 pt-5 pb-4" style={{ gridRow: `span ${rows.length + 1}` }}>
          <VaultLines sections={flowing} pad={SLOT_PAD_PX} />
        </div>
      ) : (
        <>
          {rows.map(({ row, groupStart }) => (
            <div key={row.hash} className={cn("min-w-0 pb-2", groupStart && "pt-5")}>
              <VaultLines sections={bySlot.get(String(row.hash)) ?? NO_SECTIONS} pad={SLOT_PAD_PX} />
            </div>
          ))}
          <div className="min-w-0 pb-4">
            <VaultLines sections={extra} />
          </div>
        </>
      )}
    </DropZone>
  );
});

/**
 * The vault as one list under section headings; one drop target. `placement` says where
 * it sits, which sets how its header pins.
 */
export const VaultPane = memo(function VaultPane({
  inventory,
  placement,
  action,
}: {
  inventory: ManagerInventory;
  placement: VaultPlacement;
  /** A control beside the vault's tabs. */
  action?: ReactNode;
}) {
  const { gear, extra } = useVaultSections(inventory.vault, inventory.account);
  const sections = useMemo(() => [...gear, ...extra], [gear, extra]);

  return (
    <DropZone to={{ kind: "vault" }} className="flex min-w-0 flex-col">
      <section aria-label="Vault" className="flex flex-col">
        <VaultHeader inventory={inventory} placement={placement} action={action} />
        <div className="flex flex-col pb-4">
          <VaultLines sections={sections} />
        </div>
      </section>
    </DropZone>
  );
});

/**
 * The vault's nameplate with the currencies beside it, then its tabs (and `action`
 * beside them), pinned per `placement`.
 */
function VaultHeader({
  inventory,
  placement,
  action,
}: {
  inventory: ManagerInventory;
  placement: keyof typeof HEADER_PLACEMENTS;
  action?: ReactNode;
}) {
  const { className, plate } = HEADER_PLACEMENTS[placement];
  return (
    <div className={cn("flex flex-col", className)}>
      {/* The currencies drop under the nameplate when the column is too narrow for both. */}
      <div className="flex flex-wrap items-center gap-3 pb-3">
        <VaultTitle inventory={inventory} height={plate} />
        <VaultCurrencies inventory={inventory} />
      </div>
      <VaultTabs inventory={inventory} action={action} />
    </div>
  );
}

/**
 * Which of the vault's sections to show: everything, or just weapons or armor (each with
 * how many the vault holds).
 */
function VaultTabs({ inventory, action }: { inventory: ManagerInventory; action?: ReactNode }) {
  const view = useViewSettings();
  const { vault } = inventory;
  // All has no count of its own.
  const count = (tab: VaultTab) =>
    tab === "all"
      ? undefined
      : groupsForVaultTab(tab)
          .flatMap((g) => g.rows)
          .reduce((n, row) => n + (vault[row.hash]?.length ?? 0), 0);
  return (
    // The same well as the optimizer's Builds / Theoretical Builds switch, `action` beside it.
    <div className="flex flex-wrap items-center gap-3">
      <Tabs
        value={view.vaultTab}
        onValueChange={(tab) => setViewSettings({ ...view, vaultTab: tab as VaultTab })}
        className="flex-none"
      >
        <TabsList aria-label="Vault sections">
          {VAULT_TABS.map((tab) => {
            const n = tab === "all" ? undefined : count(tab);
            return (
              <TabsTrigger key={tab} value={tab} className="flex-none">
                <span className="tabular-nums">
                  {VAULT_TAB_LABELS[tab]}
                  {n !== undefined && ` (${n})`}
                </span>
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>
      {action}
    </div>
  );
}

/** Kept mounted past each edge of the viewport, so a scroll brings in tiles, not gaps. */
const VAULT_OVERSCAN_PX = 400;
/** The mounted stretch moves in steps this size: a scroll re-renders once a step, not once a frame. */
const VAULT_STEP_PX = 200;

/** One scroll/resize listener and one frame of measuring for every mounted `VaultLines` (up to 12). */
const registerVaultLines = createScrollMeasures();

/**
 * The vault's headings and tiles, with only the lines near the viewport mounted. Every
 * line's place comes from the layout (see vault-layout.ts), so the list keeps its full
 * height and the scrollbar its size however little of it is drawn. The inventory itself
 * is untouched: search, totals, and bulk actions still see every item.
 */
const VaultLines = memo(function VaultLines({
  sections,
  pad,
}: {
  sections: readonly VaultSection[];
  pad?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  /** The stretch of the list to keep mounted, as offsets from its top. */
  const [span, setSpan] = useState<readonly [number, number]>([0, 0]);
  const [focused, setFocused] = useState<string | null>(null);
  const metrics = useTileMetrics();
  const layout = useMemo(
    () => layoutVault(sections, width, metrics, pad),
    [sections, width, pad, metrics],
  );
  const layoutRef = useRef(layout);

  // Narrow selector: a character drag touches no vault section, and a vault drag only
  // re-renders the one section holding the dragged item (so its line stays mounted).
  const dragLine = useStoreSelector(
    dragStore,
    (drag) => drag?.place.kind === "vault" ? lineOfItem(layout.lines, drag.item.key) : -1,
    -1,
  );

  const measureSpan = useCallback(() => {
    const el = ref.current;
    const { lines } = layoutRef.current;
    // Until width is known all the aligned sections have zero height. Measuring
    // their tops then would mount tiles from several offscreen slots for one render.
    // The layout effect below measures again with the final heights before paint.
    if (!el || !lines.length) return;
    const rect = el.getBoundingClientRect();
    // Hidden along with its view (the router keeps recent views mounted): keep what it had.
    if (rect.width === 0) return;
    const from = Math.floor((-rect.top - VAULT_OVERSCAN_PX) / VAULT_STEP_PX) * VAULT_STEP_PX;
    const to =
      Math.ceil((window.innerHeight - rect.top + VAULT_OVERSCAN_PX) / VAULT_STEP_PX) * VAULT_STEP_PX;
    setSpan((prev) => nextVisibleSpan(lines, prev, from, to));
  }, []);

  // Keep layoutRef current and re-sync the mounted span whenever layout changes (e.g. a
  // previously offscreen or empty section grew into the viewport).
  useLayoutEffect(() => {
    layoutRef.current = layout;
    measureSpan();
  }, [layout, measureSpan]);

  // Measured before paint (so the first frame already has its tiles), then on anything
  // that moves the list against the viewport. Capture, because scroll events don't
  // bubble from the page's scroller.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measureSize = () => {
      // Hidden along with its view (the router keeps recent views mounted): keep what it had.
      if (el.clientWidth === 0) return;
      setWidth(el.clientWidth);
      measureSpan();
    };
    measureSize();
    const resize = new ResizeObserver(measureSize);
    resize.observe(el);
    const unregister = registerVaultLines(el, measureSpan);
    return () => {
      resize.disconnect();
      unregister();
    };
  }, [measureSpan]);

  const [start, end] = linesBetween(layout.lines, span[0], span[1]);
  // Two lines stay mounted wherever the list is scrolled: the one last focused (a tile
  // that opened the item panel is its anchor, and a focused tile shouldn't lose focus by
  // scrolling) and the one a drag started on (a removed drag source never gets its dragend).
  const focusedLine =
    focused === null ? -1 : layout.lines.findIndex((line) => line.key === focused);
  const shown = mountedLineIndices(start, end, focusedLine, dragLine);

  return (
    <div
      ref={ref}
      className="relative shrink-0"
      style={{ height: layout.height }}
      onFocus={(e) =>
        setFocused((e.target as HTMLElement).closest<HTMLElement>("[data-line]")?.dataset.line ?? null)
      }
    >
      {shown.map((i) => {
        const line = layout.lines[i]!;
        return line.kind === "heading" ? (
          <h2 key={line.key} className="d2-label absolute inset-x-0 pt-5 pb-1" style={{ top: line.top }}>
            {line.label}
          </h2>
        ) : line.kind === "caption" ? (
          <VaultCaption key={line.key} line={line} />
        ) : (
          <VaultLineRow key={line.key} line={line} tiles={metrics} />
        );
      })}
    </div>
  );
});

/**
 * Phones: a slot's name ("Kinetic") or one of its groups' ("Hand Cannon"), with how many
 * items it holds, on the line above its tiles.
 */
const VaultCaption = memo(function VaultCaption({ line }: { line: VaultCaptionLine }) {
  const Tag = line.level === "bucket" ? "h3" : "p";
  return (
    <Tag
      className={cn(
        "absolute inset-x-0 flex items-end gap-2 pb-1.5",
        line.level === "bucket" ? "text-sm font-medium" : "text-muted-foreground text-xs",
      )}
      style={{ top: line.top, height: line.height }}
    >
      <span className="min-w-0 truncate">{line.label}</span>
      <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{line.count}</span>
    </Tag>
  );
});

/** One line of vault tiles: a group's (or a few small groups'), each after its marker's column. */
const VaultLineRow = memo(function VaultLineRow({ line, tiles }: { line: VaultTileLine; tiles: TileMetrics }) {
  return (
    <div
      role="group"
      aria-label={line.label}
      data-line={line.key}
      className="absolute inset-x-0 flex items-start"
      style={{ top: line.top, paddingTop: line.padTop, columnGap: GROUP_GAP_X_PX }}
    >
      {line.cells.map((cell) => (
        <div key={cell.key} className="flex items-start">
          {cell.markerWidth > 0 && (
            // Centred on the tile's icon, above its footer bar.
            <span
              className="flex shrink-0 items-center justify-center"
              style={{ width: cell.markerWidth, height: tiles.tile, marginRight: MARKER_GAP_PX }}
            >
              {cell.marker && <GroupMarker groupBy={line.groupBy} item={cell.marker} />}
            </span>
          )}
          <div className="flex" style={{ gap: tiles.gap }}>
            {cell.items.map((item) => (
              <ItemTile key={item.key} item={item} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
});

/**
 * The game's vault sigil. The plain one (the Vault vendor's smallTransparentIcon) is only
 * 48px and blurs when scaled up, so this is the vendor's 360px largeTransparentIcon, which
 * draws the sigil inside a shield outline: the crop shows just the sigil (236×154 at x 66,
 * y 18), as background percentages so it holds at any width.
 */
const VAULT_SIGIL = `${BUNGIE_IMAGE_BASE}/common/destiny2_content/icons/9e92b994196275ad1a2f89946b2e65a4.png`;
const VAULT_SIGIL_CROP = {
  size: `${(360 / 236) * 100}% auto`,
  position: `${(66 / (360 - 236)) * 100}% ${(18 / (360 - 154)) * 100}%`,
};

/**
 * The vault's nameplate above its tabs: a grey emblem the width of a character's, with the
 * vault sigil, "Vault", how full it is, and a fill bar along the bottom that turns red near full.
 */
function VaultTitle({
  inventory: { vaultCount, vaultCapacity },
  height,
}: {
  inventory: ManagerInventory;
  /** As tall as the character nameplates beside it (PLATE_HEIGHT or STRIP_HEIGHT). */
  height: string;
}) {
  const fill = vaultCapacity ? Math.min(vaultCount / vaultCapacity, 1) : 0;
  // Red from here on: the count and the bar together.
  const nearFull = fill >= 0.95;
  return (
    <div className="w-70 max-w-full shrink-0">
      {/* Always dark, like an emblem, so it takes the dark palette (its red) in either mode. */}
      <div
        className={cn(
          "dark relative w-full overflow-hidden bg-[#4a4d53] normal:rounded-[12px]",
          height,
        )}
      >
        <div
          aria-hidden
          className="absolute top-1/2 left-2.5 aspect-[236/154] w-15 -translate-y-1/2 bg-no-repeat"
          style={{
            backgroundImage: `url(${VAULT_SIGIL})`,
            backgroundSize: VAULT_SIGIL_CROP.size,
            backgroundPosition: VAULT_SIGIL_CROP.position,
          }}
        />
        <div className="absolute inset-y-0 right-0 flex flex-col items-end justify-center gap-1 px-3 pb-1 text-right">
          <h2 className="text-lg leading-tight font-medium text-white">Vault</h2>
          <span className="text-xs leading-none text-white/75 tabular-nums">
            <span className={cn("font-medium", nearFull ? "text-destructive" : "text-white")}>
              {vaultCount.toLocaleString()}
            </span>
            {vaultCapacity ? ` / ${vaultCapacity.toLocaleString()}` : ""}
          </span>
        </div>
        {vaultCapacity !== undefined && (
          <div className="absolute inset-x-0 bottom-0 h-[3px] bg-black/30">
            <div
              className={cn("h-full", nearFull ? "bg-destructive" : "bg-white/70")}
              style={{ width: `${fill * 100}%` }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** Each currency's box takes its colour from the currency's artwork. */
const CURRENCY_TINTS: Record<number, string> = {
  [GLIMMER_HASH]: "#4fc3e8",
  [BRIGHT_DUST_HASH]: "#f5b98a",
  [ENHANCEMENT_CORE_HASH]: "#f39a2b",
  [ENHANCEMENT_PRISM_HASH]: "#e6c229",
  [ASCENDANT_SHARD_HASH]: "#dfe4ea",
  [ASCENDANT_ALLOY_HASH]: "#e0552b",
};

/** The account's currencies and upgrade materials, a tinted box each, in two rows. */
function VaultCurrencies({ inventory: { currencies } }: { inventory: ManagerInventory }) {
  if (currencies.length === 0) return null;
  return (
    <div
      className="grid min-w-0 gap-1.5"
      style={{ gridTemplateColumns: `repeat(${Math.ceil(currencies.length / 2)}, max-content)` }}
      aria-label="Currencies"
    >
      {currencies.map((c) => {
        const tint = CURRENCY_TINTS[c.itemHash] ?? "var(--foreground)";
        return (
          // The icon says what it is; the name is left to the tooltip.
          <div
            key={c.itemHash}
            title={c.name}
            className="flex items-center gap-1.5 border py-0.5 pr-2 pl-0.5 text-xs font-medium tabular-nums normal:rounded-md"
            style={{
              borderColor: `color-mix(in srgb, ${tint} 65%, transparent)`,
              background: `color-mix(in srgb, ${tint} 20%, transparent)`,
            }}
          >
            {c.icon ? (
              <Image
                src={`${BUNGIE_IMAGE_BASE}${c.icon}`}
                alt={c.name}
                width={18}
                height={18}
                className="size-[18px] shrink-0 normal:rounded-sm"
                unoptimized
              />
            ) : (
              <span className="sr-only">{c.name}</span>
            )}
            {c.quantity.toLocaleString()}
          </div>
        );
      })}
    </div>
  );
}

/**
 * What a vault group is, as a picture in the column beside its tiles: the weapon type's
 * silhouette or the class sigil. Other groupings, armor types, and any-class items have
 * no column (see markerWidth).
 */
function GroupMarker({ groupBy, item }: { groupBy: GroupKey; item: InventoryItem }) {
  if (groupBy === "class") {
    return <ClassGlyph
        classType={item.classType}
        className="text-muted-foreground w-auto"
        style={{ height: CLASS_MARKER_PX }}
      />;
  }
  const icon = groupBy === "type" ? weaponTypeIcon(item.typeName, item.ammoType) : undefined;
  if (!icon) return null;
  const mask = `url("${icon}") left center / contain no-repeat`;
  return (
    <span
      role="img"
      aria-label={item.typeName}
      title={item.typeName}
      className="bg-muted-foreground h-5 w-full"
      style={{ mask, WebkitMask: mask }}
    />
  );
}
