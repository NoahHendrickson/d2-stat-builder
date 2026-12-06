"use client";

import { lazy, Suspense, type ComponentType } from "react";
import type { ArmoryDiagnosticsProps } from "@/components/armory/armory-diagnostics";
import { useArmory } from "@/lib/armory/use-armory";
import { useArmoryDebug } from "@/lib/armory/use-armory-debug";

const ArmoryDiagnostics = lazy<ComponentType<ArmoryDiagnosticsProps>>(() =>
  import("@/components/armory/armory-diagnostics")
    .then((m) => ({ default: m.ArmoryDiagnostics }))
    // Diagnostics only mount on ?debug or load errors (e.g. offline/stale deploy); never crash AppShell if chunk fetch fails.
    .catch(() => ({ default: () => null })),
);

/**
 * Self-contained diagnostics gate: owns visibility policy and lazily loads
 * `ArmoryDiagnostics` (and its support-only profile count query) only when `?debug`
 * is active or armory loading errored / returned empty.
 */
export function ArmoryDiagnosticsGate() {
  const debugMode = useArmoryDebug();
  const { data, isLoading, isError, error } = useArmory();

  const pieces = data?.pieces ?? [];
  const characterCount = data?.characters.length ?? 0;
  const show =
    debugMode ||
    (!isLoading &&
      (isError ||
        (data != null && (characterCount === 0 || pieces.length === 0))));

  if (!show) return null;

  return (
    <Suspense fallback={null}>
      <ArmoryDiagnostics
        characterCount={characterCount}
        normalizedArmor={pieces.length}
        armoryReady={!isLoading}
        loadError={
          isError ? ((error as Error)?.message ?? "unknown error") : undefined
        }
      />
    </Suspense>
  );
}
