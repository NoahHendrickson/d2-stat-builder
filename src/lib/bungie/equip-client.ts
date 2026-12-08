// Client half of the equip flow, shared by the builder footer ("Equip items")
// and the armor table's per-row Move/Equip: one request/response contract for
// POST /api/bungie/equip, including the reauth handshake.
import type { QueryClient } from "@tanstack/react-query";
import { toast, type Notifier } from "@/lib/toast";
import { handleSessionExpired } from "@/lib/auth/sign-out";
import type { ArmorPiece } from "../armory/normalize";
import type { LoadoutWeapon } from "../armory/weapons";
import type { ArmoryCharacter } from "../armory/fetch";
import { characterForClass } from "../armory/character-for-class";
import type { SpareItems } from "./equip-plan";

/** Per-item outcome from POST /api/bungie/equip. */
export interface EquipResult {
  itemInstanceId: string;
  ok: boolean;
  message?: string;
  /** Instance ids of same-slot pieces vaulted off the character to make room. */
  vaulted?: string[];
}

/** The most recently played character of the given class. */
export function lastPlayedCharacter(
  characters: ArmoryCharacter[],
  classType: number | undefined,
): ArmoryCharacter | undefined {
  if (classType === undefined) return undefined;
  return characterForClass(characters, classType);
}

/** "vaulted Helm A to make room" — the note for an item that needed a spare vaulted first. */
export function vaultedNote(ids: string[], nameOf: (id: string) => string) {
  return `vaulted ${ids.map(nameOf).join(", ")} to make room`;
}

/** The request-body item shape the equip route expects. */
export function equipItemRef(piece: ArmorPiece | LoadoutWeapon) {
  return {
    itemInstanceId: piece.instanceId,
    itemHash: piece.itemHash,
    location: piece.location,
    characterId: piece.characterId,
    isExotic: piece.isExotic,
    slot: piece.slot,
    ...(piece.postmaster ? { postmaster: true } : {}),
  };
}

/**
 * POST to /api/bungie/equip. On a non-OK response, toasts the server's error (falling
 * back to `failureMessage`) on `notify` (the caller's spinner) and returns null;
 * success/partial-failure toasts stay with the caller, which knows the items involved.
 */
export async function postEquipRequest(
  body: {
    characterId: string;
    items: ReturnType<typeof equipItemRef>[];
    /** "move" stages the items on the character without equipping. */
    mode?: "move" | "equip";
    /** Same-slot pieces the server may vault when the character's slot is full (see planSpares). */
    spares?: SpareItems;
  },
  opts: { queryClient: QueryClient; failureMessage: string; notify?: Notifier },
): Promise<EquipResult[] | null> {
  const res = await fetch("/api/bungie/equip", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as {
    results?: EquipResult[];
    error?: string;
    reauth?: boolean;
  };

  if (!res.ok) {
    (opts.notify ?? toast).error(data.error ?? opts.failureMessage);
    // The server cleared the stale (pre-scope or expired) session: forget the local
    // player data and surface the session query so the sign-in card comes back.
    if (data.reauth) void handleSessionExpired(opts.queryClient);
    return null;
  }
  return data.results ?? [];
}
