"use client";

import { memo, useState } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import type { Manifest } from "@/lib/manifest/load";

// Opened by few sessions; keep it and its snapshot out of the builder's initial load.
// Rendered closed from mount so the dynamic chunk resolves before the first click instead
// of hitting React's ~300ms Suspense reveal throttle (Base UI keeps PopularityBody
// unmounted while closed).
const SetPopularityDialog = dynamic(
  () => import("@/components/builder/set-popularity-dialog").then((m) => m.SetPopularityDialog),
  { ssr: false },
);

/** The Set bonuses header's Popularity button, sized like its Reset buttons; opens the set popularity dialog. */
export const SetPopularityButton = memo(function SetPopularityButton({
  manifest,
  classType,
}: {
  manifest?: Manifest;
  classType: number | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Popularity
      </Button>
      <SetPopularityDialog open={open} onOpenChange={setOpen} manifest={manifest} classType={classType} />
    </>
  );
});
