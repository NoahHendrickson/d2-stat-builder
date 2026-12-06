"use client";

import { lazy, Suspense } from "react";
import { useArmory } from "@/lib/armory/use-armory";
import { useArmoryDebug } from "@/lib/armory/use-armory-debug";

const ArmoryDiagnosticsPanel = lazy(() =>
  import("@/components/armory/armory-diagnostics-panel").then((m) => ({
    default: m.ArmoryDiagnosticsPanel,
  })),
);

/**
 * Self-contained diagnostics gate: owns visibility policy and lazily loads the
 * diagnostics panel (and its support-only profile count query) only when `?debug`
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
      <ArmoryDiagnosticsPanel
        characterCount={characterCount}
        normalizedArmor={pieces.length}
        isLoading={isLoading}
        isError={isError}
        loadError={
          isError ? ((error as Error)?.message ?? "unknown error") : undefined
        }
      />
    </Suspense>
  );
}
