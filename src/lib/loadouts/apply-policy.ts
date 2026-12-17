/** Only the intent and this run's receipts go over the wire. The server owns the rules. */
export interface SetSlotIntent {
  kind: "set-slot";
  reserved: readonly string[];
  worn: readonly string[];
}

export interface ApplyPolicy {
  intent?: SetSlotIntent;
  abortOnAmbiguous: boolean;
  allOrNothing: boolean;
  checkBetweenHops: boolean;
  cancelOnDisconnect: boolean;
  reequipWorn: boolean;
  preferReceipts: boolean;
  guardCosmetics: boolean;
  deferFragments: boolean;
  verify: boolean;
}

export const SINGLE_APPLY: ApplyPolicy = {
  abortOnAmbiguous: false, allOrNothing: false, checkBetweenHops: false,
  cancelOnDisconnect: false, reequipWorn: false, preferReceipts: false,
  guardCosmetics: false, deferFragments: false, verify: false,
};

/** A direct save can still omit optional gear, but must confirm the requested look. */
export const SINGLE_SNAPSHOT: ApplyPolicy = { ...SINGLE_APPLY, guardCosmetics: true };

/** The snapshot request itself signals a direct save unless a set owns the operation. */
export function policyFor(intent: SetSlotIntent | undefined, saving: boolean): ApplyPolicy {
  if (intent) return setSlotPolicy(intent.reserved, intent.worn);
  return saving ? SINGLE_SNAPSHOT : SINGLE_APPLY;
}

export function setSlotPolicy(reserved: readonly string[] = [], worn: readonly string[] = []): ApplyPolicy {
  return {
    intent: { kind: "set-slot", reserved, worn },
    abortOnAmbiguous: true, allOrNothing: true, checkBetweenHops: true,
    cancelOnDisconnect: true, reequipWorn: true, preferReceipts: true,
    guardCosmetics: true, deferFragments: true, verify: true,
  };
}

/** A failed requirement, or undefined if all requirements passed. */
export type Problem = string | undefined;
