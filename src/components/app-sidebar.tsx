"use client";

import { memo, useState, type ComponentType } from "react";
import { flushSync } from "react-dom";
import Image from "next/image";
import { GuardedLink } from "@/components/guarded-link";
import { usePathname } from "next/navigation";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  Add01Icon,
  ChatFeedbackIcon,
  Delete02Icon,
  DiscordIcon,
  DragDropVerticalIcon,
  GarageIcon,
  Layers01Icon,
  LayoutTable01Icon,
  Megaphone01Icon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  PencilEdit02Icon,
  Search01Icon,
  ShoppingCart02Icon,
  SlidersHorizontalIcon,
} from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipLabel } from "@/components/ui/tooltip";
import { SidebarStatus } from "@/components/armory/armory-status";
import { openBugReport } from "@/components/bug-report/bug-report-dialog";
import { ChangelogMenu, useChangelogUnseen } from "@/components/changelog-menu";
import { LinkDialog } from "@/components/links/link-dialog";
import { LinkFavicon } from "@/components/links/link-favicon";
import { useLinkDrag } from "@/components/links/use-link-drag";
import { addLink, moveLink, removeLink, updateLink, useLinks } from "@/lib/links/use-links";
import { useUnseenFarmDrops } from "@/lib/farm-list/use-farm-list";
import { DISCORD_INVITE_URL } from "@/lib/discord";
import type { SavedLink } from "@/lib/links/links";
import { rowDragOffset } from "@/lib/move-item";
import { cn } from "@/lib/utils";

type NavIconProps = { className?: string; strokeWidth?: number };

function navIcon(icon: IconSvgElement): ComponentType<NavIconProps> {
  return function NavIcon(props) {
    return <HugeiconsIcon icon={icon} aria-hidden {...props} />;
  };
}

export const NAV_ITEMS: readonly {
  href: string;
  label: string;
  Icon: ComponentType<NavIconProps>;
}[] = [
  { href: "/", label: "Stat optimizer", Icon: navIcon(SlidersHorizontalIcon) },
  { href: "/armor", label: "Armor table", Icon: navIcon(LayoutTable01Icon) },
  { href: "/weapons", label: "Weapon search", Icon: navIcon(Search01Icon) },
  { href: "/farm-list", label: "Farm list", Icon: navIcon(ShoppingCart02Icon) },
  { href: "/loadouts", label: "Loadouts", Icon: navIcon(Layers01Icon) },
  { href: "/manager", label: "Items", Icon: navIcon(GarageIcon) },
];

/** Title for the header strip: the nav label of the current route. */
export function pageTitle(pathname: string): string {
  if (pathname === "/settings") return "Settings";
  if (pathname === "/components") return "Components";
  return NAV_ITEMS.find((n) => n.href === pathname)?.label ?? "";
}

/**
 * The app's navigation column: logo, the six views, the person's own saved links
 * (usually Google Sheets) that open in a new tab, and at the foot their armor, game
 * data, and account. `collapsed` is the icon rail.
 */
export const AppSidebar = memo(function AppSidebar({
  collapsed = false,
  onToggle,
  onNavigate,
}: {
  collapsed?: boolean;
  /** Desktop collapse / expand. Omitted in the mobile drawer. */
  onToggle?: () => void;
  /** Called after a nav click (the mobile drawer closes itself). */
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const activeIndex = NAV_ITEMS.findIndex((n) => n.href === pathname);
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const unseenFarmDrops = useUnseenFarmDrops();
  // The Conflux mark (src/app/icon.svg, served at /icon.svg): 16×16 art at 1.5× in a 24px box,
  // 3 device pixels per art pixel on retina. Its pillar is centred, so it lines up with the nav
  // icons; expanded, `-mr-0.5` puts the title on the nav label column; collapsed, `ml-px` keeps
  // it off a half pixel. The bright core sits below the art's middle (row 9 of 16), so
  // `-translate-y-[3px]` (2 art pixels) centres the core on the title instead of the box.
  const logo = (
    <Image
      src="/icon.svg"
      alt=""
      width={24}
      height={24}
      className={cn(
        "size-6 shrink-0 -translate-y-[3px] rounded-none [image-rendering:pixelated]",
        collapsed ? "ml-px" : "-mr-0.5",
      )}
      unoptimized
      aria-hidden
    />
  );

  return (
    <nav aria-label="Main" className="flex h-full min-h-0 flex-col">
      <div
        className={cn(
          "flex h-16 shrink-0 items-center gap-3",
          collapsed ? "justify-center" : "pr-2 pl-4",
        )}
      >
        {collapsed && onToggle ? (
          // The rail has no room for both: the logo turns into the expand control on hover.
          <TooltipLabel label={toggleLabel}>
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label={toggleLabel}
              aria-expanded={false}
              onClick={onToggle}
              className="group/brand text-muted-foreground hover:text-foreground"
            >
              <span className="grid place-items-center *:col-start-1 *:row-start-1">
                <span className="transition-opacity group-hover/brand:opacity-0 group-focus-visible/brand:opacity-0">
                  {logo}
                </span>
                <HugeiconsIcon icon={PanelLeftIcon}
                  className="size-4 opacity-0 transition-opacity group-hover/brand:opacity-100 group-focus-visible/brand:opacity-100"
                  aria-hidden
                />
              </span>
            </Button>
          </TooltipLabel>
        ) : (
          logo
        )}
        {!collapsed && (
          <span className="min-w-0 flex-1 truncate text-sm font-medium">D2 Conflux</span>
        )}
        {!collapsed && onToggle && (
          <TooltipLabel label={toggleLabel}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={toggleLabel}
              aria-expanded
              onClick={onToggle}
              className="text-muted-foreground hover:text-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-foreground/8"
            >
              <HugeiconsIcon icon={PanelLeftIcon} aria-hidden />
            </Button>
          </TooltipLabel>
        )}
      </div>

      <ul
        className={cn("relative flex shrink-0 flex-col gap-0.5 pb-4", collapsed ? "px-2.5" : "px-2")}
      >
        {/* One highlight that slides between rows (36px + 2px gap) instead of each
            row painting its own, so switching views reads as a move. */}
        <span
          aria-hidden
          className={cn(
            "bg-foreground/8 normal:bg-foreground/6 normal:rounded-[8px] pointer-events-none absolute top-0 h-9 transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
            collapsed ? "left-2.5 w-9" : "inset-x-2",
            activeIndex < 0 && "opacity-0",
          )}
          style={{ transform: `translateY(${Math.max(activeIndex, 0) * 38}px)` }}
        />
        {NAV_ITEMS.map((item) => (
          <li key={item.href}>
            <NavItem
              {...item}
              active={item.href === pathname}
              badge={item.href === "/farm-list" ? unseenFarmDrops : 0}
              collapsed={collapsed}
              onNavigate={onNavigate}
            />
          </li>
        ))}
      </ul>

      <div className={cn("d2-rule shrink-0", collapsed ? "mx-3" : "mx-4")} />

      <LinksSection collapsed={collapsed} />

      <div
        className={cn(
          "flex shrink-0 flex-col gap-0.5 pb-2",
          collapsed ? "items-center px-2.5" : "px-2",
        )}
      >
        <ChangelogButton collapsed={collapsed} />
        {DISCORD_INVITE_URL && <DiscordLink collapsed={collapsed} />}
        <BugReportButton collapsed={collapsed} onNavigate={onNavigate} />
      </div>

      <SidebarStatus collapsed={collapsed} onNavigate={onNavigate} />
    </nav>
  );
});

/** Shared row look for nav items and links: square, 36px (the nav list draws the active highlight). */
const rowBaseClass =
  "group/row relative flex h-9 items-center gap-3 rounded-none normal:rounded-[8px] text-sm outline-none transition-[color,background-color,outline-offset] focus-visible:ring-1 focus-visible:ring-outline-strong";
const rowClass = `${rowBaseClass} d2-hover-ring`;

function NavItem({
  href,
  label,
  Icon,
  badge = 0,
  active,
  collapsed,
  onNavigate,
}: {
  href: string;
  label: string;
  Icon: ComponentType<NavIconProps>;
  /** A count to call out (Farm list drops not yet seen): a dot on the rail, the number beside the label. */
  badge?: number;
  active: boolean;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const named = badge > 0 ? `${label} (${badge} new)` : label;
  const link = (
    <GuardedLink
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      aria-label={collapsed || badge > 0 ? named : undefined}
      className={cn(
        rowClass,
        collapsed ? "w-9 justify-center" : "px-2.5",
        active
          ? "text-foreground"
          : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
      )}
    >
      <span className="relative flex shrink-0">
        <Icon strokeWidth={active ? 2 : 1.5} className="size-5" />
        {collapsed && badge > 0 && (
          <span className="bg-power absolute -top-0.5 -right-0.5 size-2 rounded-full" aria-hidden />
        )}
      </span>
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {badge > 0 && (
            <span className="bg-power text-background shrink-0 rounded-full px-1.5 text-[11px] leading-4 font-medium tabular-nums" aria-hidden>
              {badge}
            </span>
          )}
        </>
      )}
    </GuardedLink>
  );
  return collapsed ? <TooltipLabel label={named}>{link}</TooltipLabel> : link;
}

/**
 * Opens the Changelog menu beside the row. A dot marks an entry this browser hasn't
 * opened it since. On phones the menu opens over the sidebar drawer, which stays open.
 */
function ChangelogButton({ collapsed }: { collapsed: boolean }) {
  const unseen = useChangelogUnseen();
  const label = unseen ? "Changelog (new)" : "Changelog";
  const trigger = (
    <button
      type="button"
      aria-label={collapsed || unseen ? label : undefined}
      className={cn(
        rowClass,
        "text-muted-foreground hover:bg-foreground/5 hover:text-foreground data-[popup-open]:text-foreground",
        collapsed ? "w-9 justify-center" : "px-2.5",
      )}
    >
      <span className="relative shrink-0">
        <HugeiconsIcon icon={Megaphone01Icon} strokeWidth={1.5} className="size-5" aria-hidden />
        {unseen && (
          <span
            className="bg-power absolute -top-0.5 -right-0.5 size-2 rounded-full"
            aria-hidden
          />
        )}
      </span>
      {!collapsed && <span className="min-w-0 flex-1 truncate text-left">Changelog</span>}
    </button>
  );
  const menu = <ChangelogMenu trigger={trigger} />;
  return collapsed ? <TooltipLabel label={label}>{menu}</TooltipLabel> : menu;
}

/** Join the community server: the invite opens the Discord app where there is one. */
function DiscordLink({ collapsed }: { collapsed: boolean }) {
  const anchor = (
    <a
      href={DISCORD_INVITE_URL}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={collapsed ? "Join the Discord (opens in a new tab)" : undefined}
      className={cn(
        rowClass,
        "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
        collapsed ? "w-9 justify-center" : "px-2.5",
      )}
    >
      <HugeiconsIcon icon={DiscordIcon} strokeWidth={1.5} className="size-5 shrink-0" aria-hidden />
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate">Join the Discord</span>
          <span className="sr-only"> (opens in a new tab)</span>
        </>
      )}
    </a>
  );
  return collapsed ? <TooltipLabel label="Join the Discord">{anchor}</TooltipLabel> : anchor;
}

/** Opens the "Send feedback" form (AppShell owns it); on mobile, closes the menu first. */
function BugReportButton({
  collapsed,
  onNavigate,
}: {
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const button = (
    <button
      type="button"
      onClick={() => {
        onNavigate?.();
        openBugReport();
      }}
      aria-label={collapsed ? "Send feedback" : undefined}
      className={cn(
        rowClass,
        "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
        collapsed ? "w-9 justify-center" : "px-2.5",
      )}
    >
      <HugeiconsIcon
        icon={ChatFeedbackIcon}
        strokeWidth={1.5}
        className="size-5 shrink-0"
        aria-hidden
      />
      {!collapsed && <span className="min-w-0 flex-1 truncate text-left">Send feedback</span>}
    </button>
  );
  return collapsed ? <TooltipLabel label="Send feedback">{button}</TooltipLabel> : button;
}

type LinkDialogState = { kind: "closed" } | { kind: "add" } | { kind: "edit"; link: SavedLink };

function LinksSection({ collapsed }: { collapsed: boolean }) {
  const links = useLinks();
  const [dialog, setDialog] = useState<LinkDialogState>({ kind: "closed" });
  const { drag, listProps } = useLinkDrag(links, moveLink);
  const editing = dialog.kind === "edit" ? dialog.link : undefined;

  const addButton = (
    <TooltipLabel label="Add a link">
      <Button
        variant="outline"
        size={collapsed ? "icon" : "icon-xs"}
        aria-label="Add a link"
        onClick={() => setDialog({ kind: "add" })}
      >
        <HugeiconsIcon icon={Add01Icon} strokeWidth={2} aria-hidden />
      </Button>
    </TooltipLabel>
  );

  return (
    <section
      aria-label="Links"
      className="flex min-h-0 flex-1 flex-col gap-1 pt-4"
    >
      {collapsed ? (
        <div className="flex justify-center">{addButton}</div>
      ) : (
        // pr-3.5 puts the + over each link's ⋯ (ul px-2 + right-1.5); the list drops
        // d2-scroll's stable gutter so a reserved scrollbar track doesn't push the ⋯ left.
        <div className="flex h-6 shrink-0 items-center justify-between pr-3.5 pl-4">
          <h2 className="d2-label">Links</h2>
          {addButton}
        </div>
      )}

      <ul
        {...listProps}
        className={cn(
          "d2-scroll flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain py-1 [scrollbar-gutter:auto]!",
          collapsed ? "items-center px-2.5" : "px-2",
          drag && "cursor-grabbing",
        )}
      >
        {links.map((link, i) => (
          <li
            key={link.id}
            className={cn(
              "relative select-none normal:rounded-[8px]",
              drag &&
                (drag.from === i
                  ? "bg-foreground/18 z-10 shadow-[0_8px_20px_rgb(0_0_0/0.4)] backdrop-blur-md"
                  : "transition-transform duration-150 ease-out motion-reduce:transition-none"),
            )}
            style={drag ? { transform: `translateY(${rowDragOffset(drag, i)}px)` } : undefined}
          >
            <LinkRow
              link={link}
              collapsed={collapsed}
              onEdit={() => setDialog({ kind: "edit", link })}
              onStep={links.length > 1 ? (by) => moveLink(link.id, i + by) : undefined}
            />
          </li>
        ))}
      </ul>

      {!collapsed && links.length === 0 && (
        <button
          type="button"
          onClick={() => setDialog({ kind: "add" })}
          className="text-muted-foreground hover:text-foreground d2-hover-ring mx-2 flex items-start gap-3 rounded-none normal:rounded-[8px] px-2.5 py-2 text-left text-sm leading-5 outline-none transition-[color,background-color,outline-offset] hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-outline-strong"
        >
          <HugeiconsIcon icon={Add01Icon} className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>Pin a spreadsheet or site you use alongside the app</span>
        </button>
      )}

      <LinkDialog
        open={dialog.kind !== "closed"}
        onOpenChange={(open) => !open && setDialog({ kind: "closed" })}
        link={editing}
        onSubmit={(values) => (editing ? updateLink(editing.id, values) : addLink(values))}
      />
    </section>
  );
}

function LinkRow({
  link,
  collapsed,
  onEdit,
  onStep,
}: {
  link: SavedLink;
  collapsed: boolean;
  onEdit: () => void;
  /** Move it up (-1) or down (1) one place; absent when it's the only link. */
  onStep?: (by: -1 | 1) => void;
}) {
  const anchor = (
    <a
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={collapsed ? `${link.name} (opens in a new tab)` : undefined}
      className={cn(
        // Expanded, the ring hangs off the row wrapper, so it stays put over the ⋯ button.
        collapsed ? rowClass : rowBaseClass,
        "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
        collapsed ? "w-9 justify-center" : "min-w-0 flex-1 px-2.5 pr-9",
        // Room for the grip while it shows.
        !collapsed &&
          onStep &&
          "group-hover/link:pr-16 group-has-[[data-link-grip]:focus-visible]/link:pr-16 any-pointer-coarse:pr-16",
      )}
    >
      {/* 16px favicon in the nav icons' 20px column, so icons and labels line up. */}
      <LinkFavicon url={link.url} className="mx-0.5" />
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate">{link.name}</span>
          <span className="sr-only"> (opens in a new tab)</span>
        </>
      )}
    </a>
  );

  if (collapsed) {
    return <TooltipLabel label={link.name}>{anchor}</TooltipLabel>;
  }

  return (
    <div className="group/link d2-hover-ring relative flex transition-[outline-offset]">
      {anchor}
      {onStep && (
        <button
          type="button"
          data-link-grip
          // In the phone menu, a drag here isn't a swipe to close it.
          data-base-ui-swipe-ignore
          aria-label={`Reorder ${link.name}: drag, or use the up and down arrow keys`}
          // any-pointer: on a touchscreen laptop a finger can hit it, so it has to show.
          className="text-muted-foreground absolute top-1/2 right-8.5 flex size-6 -translate-y-1/2 cursor-grab touch-none items-center justify-center opacity-0 outline-none transition-opacity group-hover/link:opacity-100 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-outline-strong active:cursor-grabbing any-pointer-coarse:opacity-100"
          onKeyDown={(e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            const grip = e.currentTarget;
            flushSync(() => onStep(e.key === "ArrowUp" ? -1 : 1));
            // A row React moves can lose focus on the way, or land out of view.
            grip.focus();
            grip.scrollIntoView({ block: "nearest" });
          }}
        >
          <HugeiconsIcon icon={DragDropVerticalIcon} className="size-4" aria-hidden />
        </button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="icon-xs"
              className="absolute top-1/2 right-1.5 -translate-y-1/2 opacity-0 transition-opacity group-hover/link:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100"
            />
          }
          aria-label={`Options for ${link.name}`}
        >
          <HugeiconsIcon icon={MoreHorizontalIcon} strokeWidth={2} aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-36">
          <DropdownMenuItem onClick={onEdit}>
            <HugeiconsIcon icon={PencilEdit02Icon} aria-hidden />
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => removeLink(link.id)}>
            <HugeiconsIcon icon={Delete02Icon} aria-hidden />
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
