"use client";

import { useCallback, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { Armory } from "@/lib/armory/fetch";
import type { RefreshResult } from "@/lib/armory/use-armory";
import type { Manifest } from "@/lib/manifest/load";
import { leaveOrAsk } from "@/lib/navigation/unsaved-changes";
import { InGameLoadoutsView } from "@/components/loadouts/ingame-loadouts-view";
import { LoadoutsList } from "@/components/loadouts/loadouts-list";
import { FashionView } from "@/components/loadouts/fashion-view";
import type { SavedLoadoutData } from "@/lib/loadouts/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const IN_GAME_VIEW = "in-game";
const FASHION_VIEW = "fashion";
const VIEWS = [IN_GAME_VIEW, FASHION_VIEW];

/** Fills the page; a panel that isn't showing takes no space. */
const PANEL_CLASS = "flex min-h-0 flex-col text-base data-hidden:hidden";

/**
 * The loadouts page: tabs for the player's Conflux loadouts, their in-game slots, and their
 * outfits (fashion only). The tab lives in the URL (`?view=in-game`, `?view=fashion`), so a
 * reload stays on it.
 */
export function LoadoutsPage({
  armory,
  provisional = false,
  manifest,
  onArmoryChanged,
  refreshArmory,
}: {
  armory: Armory;
  /** `armory` is last visit's copy; anything that equips waits for the live profile. */
  provisional?: boolean;
  manifest: Manifest;
  onArmoryChanged: () => void;
  /** Re-reads the profile and resolves with the new armory (an activity set runs on it). */
  refreshArmory: () => Promise<RefreshResult>;
}) {
  const searchParams = useSearchParams();
  const param = searchParams.get("view") ?? "";
  const view = VIEWS.includes(param) ? param : "conflux";

  // Mount each tab lazily on its first visit, then keepMounted preserves its search,
  // filters, and scroll across subsequent tab flips without mounting ~240 hidden pickers upfront.
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set([view]));
  if (!visited.has(view)) {
    const next = new Set(visited);
    next.add(view);
    setVisited(next);
  }

  const showView = (next: unknown) => {
    const url = new URL(window.location.href);
    if (typeof next === "string" && VIEWS.includes(next)) url.searchParams.set("view", next);
    else url.searchParams.delete("view");
    // Replace, not push: flipping tabs shouldn't fill the back stack.
    window.history.replaceState(null, "", url);
  };
  const selectView = (next: unknown) => leaveOrAsk(() => showView(next));

  // A shared or DIM outfit opened on the Conflux tab moves here.
  const [incomingOutfit, setIncomingOutfit] = useState<SavedLoadoutData | null>(null);
  // Through leaveOrAsk, like any tab switch: unsaved work on another tab asks first.
  const openOutfit = useCallback((data: SavedLoadoutData) => {
    leaveOrAsk(() => {
      setIncomingOutfit(data);
      showView(FASHION_VIEW);
    });
  }, []);


  return (
    <Tabs value={view} onValueChange={selectView} className="min-h-0 flex-1 gap-4">
      <TabsList aria-label="Loadouts to show">
        <TabsTrigger value="conflux">Conflux</TabsTrigger>
        <TabsTrigger value={IN_GAME_VIEW}>In-game</TabsTrigger>
        <TabsTrigger value={FASHION_VIEW}>Fashion</TabsTrigger>
      </TabsList>
      {/* Mounted on first visit and kept mounted, so flipping tabs keeps each one's search, filters and scroll. */}
      <TabsContent value="conflux" keepMounted className={PANEL_CLASS}>
        {visited.has("conflux") && (
          <LoadoutsList
            armory={armory}
            provisional={provisional}
            manifest={manifest}
            onArmoryChanged={onArmoryChanged}
            onFashionImport={openOutfit}
          />
        )}
      </TabsContent>
      <TabsContent value={IN_GAME_VIEW} keepMounted className={PANEL_CLASS}>
        {visited.has(IN_GAME_VIEW) && (
          <InGameLoadoutsView
            active={view === IN_GAME_VIEW}
            armory={armory}
            provisional={provisional}
            manifest={manifest}
            onArmoryChanged={onArmoryChanged}
            refreshArmory={refreshArmory}
          />
        )}
      </TabsContent>
      <TabsContent value={FASHION_VIEW} keepMounted className={PANEL_CLASS}>
        {visited.has(FASHION_VIEW) && (
          <FashionView
            armory={armory}
            provisional={provisional}
            manifest={manifest}
            onArmoryChanged={onArmoryChanged}
            refreshArmory={refreshArmory}
            incoming={incomingOutfit}
          />
        )}
      </TabsContent>
    </Tabs>
  );
}
