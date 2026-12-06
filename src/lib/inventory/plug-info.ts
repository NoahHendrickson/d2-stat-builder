import type { ItemDef } from "@/lib/manifest/item-def";
import type { Manifest } from "@/lib/manifest/load";

export interface DetailPlug {
  hash: number;
  name: string;
  icon?: string;
  description?: string;
  /** An enhanced perk (the game marks it with a gold arrow). */
  enhanced?: boolean;
}

export const INTRINSIC_CATEGORY = "intrinsics";

/** Build a `DetailPlug` from an already-looked-up manifest item definition. */
export function plugFromDef(hash: number, def: ItemDef): DetailPlug {
  return {
    hash,
    name: def.displayProperties?.name || "Unknown",
    ...(def.displayProperties?.icon ? { icon: def.displayProperties.icon } : {}),
    ...(def.displayProperties?.description ? { description: def.displayProperties.description } : {}),
  };
}

/** Look up a plug's display fields in the manifest (no weapon-specific `enhanced` check). */
export function detailPlug(manifest: Manifest, hash: number): DetailPlug | undefined {
  const def = manifest.def("DestinyInventoryItemDefinition", hash);
  return def ? plugFromDef(hash, def) : undefined;
}
