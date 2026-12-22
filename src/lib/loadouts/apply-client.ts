"use client";

import { SINGLE_APPLY, policyFor, type ApplyPolicy } from "./apply-policy";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { signOutForReauth } from "@/lib/auth/sign-out";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { freshArmory } from "@/lib/armory/fresh-armory";
import { isFullyMasterworked } from "@/lib/armory/masterwork";
import { armorPipTier, type ArmorPiece } from "@/lib/armory/normalize";
import type { LoadoutWeapon } from "@/lib/armory/weapons";
import type { Manifest } from "@/lib/manifest/load";
import { vaultedNote } from "@/lib/bungie/equip-client";
import { planTransfers, planSpares, type EquipItemState, type SpareItems } from "@/lib/bungie/equip-plan";
import type {
  ItemResult,
  PlugRequest,
  PlugResult,
} from "@/lib/bungie/equip-server";
import type {
  InGameSlotChoice,
  SlotActionResult,
  SnapshotRequest,
} from "@/lib/bungie/ingame-loadouts";
import { resolveLoadout, type ResolvedLoadout } from "./resolve";
import type { SavedLoadout, SavedLoadoutData } from "./types";
import type { ApplyPlan } from "./apply-plan";
import { needsClientMoves, stageGearForApply } from "./set-staging";
import { compileLoadout } from "./compile-loadout";
import { knownFor, withKnownSpots, type KnownSpots } from "./known-moves";
import { planFashionApply } from "./fashion-apply";
import {
  NO_PROTECTED_PLUGS,
  planFromLive,
  type ApplyTargets,
  type LiveItem,
  type PlannedPlug,
} from "./apply-targets";
import {
  beginApplyProgress,
  dismissApplyProgress,
  finishApplyProgress,
  itemStepId,
  parseApplyStreamEvent,
  patchApplyProgress,
  plugStepId,
  readNdjsonLines,
  replaceApplyPlugSteps,
  type ApplyStep,
} from "./apply-progress";

export interface ApplyOutcome {
  /** The client's plan: where each mod goes, and what couldn't be placed (`skipped`). */
  plan: ApplyPlan;
  equip: ItemResult[];
  /** One per insert the server made, planned from the items' live sockets. */
  plugs: PlugResult[];
  /** Target plugs the server found already in place on the live items. */
  inPlace: PlugRequest[];
  /** Final live sockets/energy of each targeted item, for multi-slot runs. */
  items?: Record<string, LiveItem>;
  /** Server-side SnapshotLoadout result when `snapshot` was requested. */
  snapshot?: SlotActionResult;
  verificationError?: string;
  /**
   * The user stopped it from the progress card. Some steps may have run (the card shows
   * which), so gear has moved, but `equip` / `plugs` are empty: treat it as not applied.
   */
  cancelled?: boolean;
  /** Cancel was pressed while the request was running, even if the server finished before seeing it. */
  cancelRequested?: true;
  /**
   * The stream dropped after the server started applying, so the character's live state
   * is unknown and a best-effort cancel was sent. Multi-slot runs stop rather than racing.
   */
  unknown?: true;
}

/**
 * Apply a saved loadout to `character`: place the mods (from the page's copy of the
 * profile), POST the equips plus each item's target sockets, and stream progress into
 * the apply card. The server plans the inserts from the items' live sockets and reports
 * what it found (`plugs-planned`), so the card shows what really happened. Returns null
 * when the request itself failed (already toasted). Requires `resolved.equippable`; with a
 * `snapshot` it refuses unless `resolved.saveable` (a set's slot fails its own checks
 * instead, in `compileLoadout`).
 */
export async function applySavedLoadout({
  saved,
  resolved,
  character,
  armory,
  weapons: ownedWeapons = [],
  fashionUnlocks,
  manifest,
  queryClient,
  quiet,
  policy: requestedPolicy,
  snapshot,
  known,
  stagedGear,
}: {
  saved: SavedLoadout;
  resolved: ResolvedLoadout;
  character: ArmoryCharacter;
  /** Every owned piece — picks same-slot spares to vault if a character's slot is full. */
  armory: Iterable<ArmorPiece>;
  /** Every owned weapon — the same for weapon slots, plus the exotic swap (see below). */
  weapons?: readonly LoadoutWeapon[];
  /** Unlocked ornaments and shaders (Armory.fashionUnlocks); fashion not in it is skipped. */
  fashionUnlocks?: ReadonlySet<number>;
  manifest: Manifest;
  queryClient: QueryClient;
  /** Suppresses the per-loadout outcome toast when this apply is part of an activity-set run. */
  quiet?: boolean;
  policy?: ApplyPolicy;
  /** Optional in-game slot to snapshot on the server right after the apply succeeds. */
  snapshot?: InGameSlotChoice;
  /**
   * Item states an activity-set run has from Bungie's answers to its earlier slots. The
   * confirmed ones go with the targets, so the server plans from them rather than a
   * GetItem read that may not show those slots' mods yet.
   */
  known?: ReadonlyMap<string, LiveItem>;
  /** During rotation every gear transfer must already have happened in the previewed order. */
  stagedGear?: readonly string[];
}): Promise<ApplyOutcome | null> {
  if (snapshot && !requestedPolicy?.intent && !resolved.saveable) {
    const gone = [...resolved.armor, ...resolved.weapons].find((item) => item.missing)?.name ?? "Some of its gear";
    toast.warning("Not saved in-game", `${gone} isn't in your inventory`);
    return null;
  }
  // Callers may hand over a one-shot iterator (e.g. `map.values()`); it's walked more
  // than once below.
  let owned = Array.isArray(armory) ? (armory as ArmorPiece[]) : [...armory];
  const policy = policyFor(requestedPolicy?.intent, !!snapshot);
  const compile = () => compileLoadout({
    policy,
    saved,
    resolved,
    character,
    owned,
    weapons: stagedGear ? ownedWeapons.filter(w =>
      w.location === "equipped" || stagedGear.includes(w.instanceId)) : ownedWeapons,
    fashionUnlocks,
    manifest,
  });

  let compiled = compile();
  let moveNotes: string[] = [];
  const wanted = [...compiled.equipArmor, ...compiled.equipWeapons];
  if (!compiled.problem && !policy.intent && needsClientMoves(wanted, character.id, queryClient)) {
    const gathered = await gatherGear({ name: saved.loadout.name, wanted, characterId: character.id, queryClient, saving: !!snapshot });
    const nothing = { plan: compiled.plan, equip: [], plugs: [], inPlace: [] };
    if (gathered.kind === "stopped") return { ...nothing, cancelled: true, cancelRequested: true };
    if (gathered.kind === "failed") return { ...nothing, verificationError: gathered.error };
    moveNotes = gathered.notes;
    const current = withKnownSpots({ pieces: owned, weapons: [...ownedWeapons], characters: [character] }, gathered.spots);
    owned = current.pieces;
    ownedWeapons = current.weapons ?? [];
    resolved = resolveLoadout(saved.loadout, new Map(owned.map(p => [p.instanceId, p])), manifest,
      new Map(ownedWeapons.map(w => [w.instanceId, w])));
    compiled = compile();
  }
  const { equipArmor, equipWeapons, subclassItem, artifactPlan, items, plan, targets } = compiled;
  const stuck = policy.intent && [...equipArmor, ...equipWeapons].find(i => i.location === "equipped" && i.characterId !== character.id);
  const problem = compiled.problem ?? (stuck ? `${stuck.name} is still equipped on another character. Check the set again.` : undefined);
  if (problem) return { plan, equip: [], plugs: [], inPlace: [], verificationError: [problem, ...moveNotes].join(". ") };
  if (stagedGear && (planTransfers(items, character.id).length ||
      [...equipArmor, ...equipWeapons].some(item => !stagedGear.includes(item.instanceId)))) {
    return { plan, equip: [], plugs: [], inPlace: [], verificationError: "Gear changed. Check the set again." };
  }
  const spares = stagedGear ? {} : planSpares([...owned, ...ownedWeapons], items, character.id, policy.intent?.reserved);
  const pieceName = (id: string) =>
    owned.find((p) => p.instanceId === id)?.name ??
    ownedWeapons.find((w) => w.instanceId === id)?.name ??
    "a piece";
  const artifactId = artifactPlan?.item?.instanceId;

  const iconOf = (hash: number | undefined) =>
    manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.icon;
  const subclassDef = subclassItem
    ? manifest.def("DestinyInventoryItemDefinition", subclassItem.itemHash)
    : undefined;
  const steps: ApplyStep[] = [];
  if (subclassItem && items.some((i) => i.itemInstanceId === subclassItem.instanceId)) {
    steps.push({
      id: itemStepId(subclassItem.instanceId),
      name: subclassDef?.displayProperties?.name ?? "Subclass",
      icon: subclassDef?.displayProperties?.icon,
      status: "pending",
    });
  }
  if (artifactPlan?.equip && resolved.artifact) {
    steps.push({
      id: itemStepId(artifactPlan.equip.itemInstanceId),
      name: resolved.artifact.name,
      icon: resolved.artifact.icon,
      status: "pending",
    });
  }
  for (const w of equipWeapons) {
    steps.push({
      id: itemStepId(w.instanceId),
      name: w.name,
      icon: w.icon,
      watermark: w.watermark,
      status: "pending",
    });
  }
  for (const piece of equipArmor) {
    if (!items.some((i) => i.itemInstanceId === piece.instanceId)) continue;
    steps.push({
      id: itemStepId(piece.instanceId),
      name: piece.name,
      icon: piece.icon,
      watermark: piece.watermark,
      gearTier: armorPipTier(piece),
      masterworked: isFullyMasterworked(piece),
      status: "pending",
    });
  }
  const itemName = (id: string) =>
    id === subclassItem?.instanceId
      ? "subclass"
      : id === artifactId
        ? (resolved.artifact?.name ?? "artifact")
        : pieceName(id);
  const plugName = (hash: number | undefined) =>
    manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name ?? `mod #${hash}`;
  /** Every plug step's name: "Super Font → Helmet", or "Remove Super Mod → Cloak" for a clear. */
  const labelOf = (plug: PlugRequest & Partial<Pick<PlannedPlug, "clear" | "current">>) => {
    if (plug.clear && plug.current !== undefined) {
      const verb = plug.itemInstanceId === artifactId ? "Free" : "Remove";
      return `${verb} ${plugName(plug.current)} → ${itemName(plug.itemInstanceId)}`;
    }
    return `${plugName(plug.plugItemHash)} → ${itemName(plug.itemInstanceId)}`;
  };
  const run = await streamApply({
    name: saved.loadout.name,
    steps,
    notes: [...plan.skipped, ...moveNotes],
    characterId: character.id,
    items,
    targets,
    known: knownFor(known, targets),
    policy,
    spares,
    snapshot: snapshot ? { characterId: character.id, ...snapshot } : undefined,
    labelOf,
    plugName,
    iconOf,
    pieceName,
    queryClient,
  });
  if (!run) return null;
  if (run.cancelled) return { plan, equip: [], plugs: [], inPlace: [], cancelled: true, cancelRequested: true };
  if (run.unknown) return { plan, equip: [], plugs: [], inPlace: [], unknown: true };
  const outcome: ApplyOutcome = {
    plan,
    equip: run.equip,
    verificationError: run.verificationError,
    ...(run.equip.some(r => r.unknown) || run.plugs.some(r => r.unknown) ? { unknown: true } : {}),
    plugs: run.plugs,
    inPlace: run.inPlace,
    ...(run.items ? { items: run.items } : {}),
    ...(run.snapshot ? { snapshot: run.snapshot } : {}),
    ...(run.cancelRequested ? { cancelRequested: true } : {}),
  };
  if (!run.showCard && !quiet) {
    toastOutcome(outcome, [...equipArmor, ...equipWeapons], character, pieceName, run.labelFor);
  }
  return outcome;
}

/**
 * Make the moves the server can't before an Equip or Save (see stageGearForApply), under
 * its own progress card. A stop or failure is reported here, with whatever had already changed; a failed
 * save is left to the caller, which shows its outcome's error.
 */
async function gatherGear({ name, wanted, characterId, queryClient, saving }: {
  name: string; wanted: readonly (ArmorPiece | LoadoutWeapon)[]; characterId: string; queryClient: QueryClient; saving: boolean;
}): Promise<{ kind: "ready"; spots: KnownSpots; notes: string[] } | { kind: "stopped" } | { kind: "failed"; error: string }> {
  let stopped = false;
  beginApplyProgress({
    name, action: "move", notes: [],
    steps: [{ id: "gear", name: "Moving gear and making room", status: "active" }],
  }, async () => { stopped = true; });
  const { error, spots, notes } = await stageGearForApply(wanted, characterId, queryClient, { needAll: saving, stop: () => stopped })
    .finally(dismissApplyProgress);
  if (stopped) {
    if (notes.length) toast.info(`Stopped ${saving ? "saving" : "equipping"} ${name}`, notes.join(". "));
    return { kind: "stopped" };
  }
  if (!error) return { kind: "ready", spots, notes };
  const why = [error, ...notes].join(". ");
  if (!saving) toast.error("Couldn't equip loadout", why);
  return { kind: "failed", error: why };
}

/**
 * Put an outfit (a loadout with only fashion) on what the character wears now: cosmetic
 * targets only, so nothing is equipped or moved. Skipped picks are listed on the card;
 * with nothing left to send, a toast says why. Returns null when nothing was applied.
 *
 * What's worn is read from Bungie first (freshArmory). The page's copy can be minutes old,
 * and a player who changed armor in-game since would otherwise have the outfit put on the
 * pieces they took off. If Bungie can't be read, the page's copy is used: the server skips
 * fashion on any piece the character no longer wears, and says so.
 */
export async function applyOutfit({
  outfit,
  characterId,
  armory: pageArmory,
  refreshArmory,
  manifest,
  queryClient,
}: {
  outfit: SavedLoadoutData;
  characterId: string;
  /** The page's copy: used only if the re-read fails. */
  armory: Armory;
  /** Re-reads the profile from Bungie (useArmory's refetch). */
  refreshArmory: () => Promise<RefreshResult>;
  manifest: Manifest;
  queryClient: QueryClient;
}): Promise<Pick<ApplyOutcome, "plugs" | "inPlace" | "cancelled"> | null> {
  const armory = await freshArmory(refreshArmory, 0, pageArmory);
  const fashion = planFashionApply({
    modsByBucket: outfit.loadout.parameters.modsByBucket,
    loadoutPieces: [],
    owned: armory.pieces,
    characterId,
    manifest,
    unlocks: armory.fashionUnlocks,
  });
  if (fashion.targets.length === 0) {
    toast.warning("Nothing to apply", fashion.skipped.join(". ") || undefined);
    return null;
  }
  const names = new Map(armory.pieces.map((p) => [p.instanceId, p.name]));
  const pieceName = (id: string) => names.get(id) ?? "a piece";
  const plugName = (hash: number | undefined) =>
    manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name ?? `plug #${hash}`;
  const run = await streamApply({
    name: outfit.loadout.name,
    steps: [],
    notes: fashion.skipped,
    characterId,
    items: [],
    targets: { items: fashion.targets, costs: {} },
    spares: {},
    labelOf: (plug) => `${plugName(plug.plugItemHash)} → ${pieceName(plug.itemInstanceId)}`,
    plugName,
    iconOf: (hash) => manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.icon,
    pieceName,
    queryClient,
  });
  if (!run) return null;
  if (run.cancelled || run.unknown) return { plugs: [], inPlace: [], ...(run.cancelled ? { cancelled: true } : {}) };
  return { plugs: run.plugs, inPlace: run.inPlace };
}

/** What came back from one apply request, before the caller adds its own plan. */
interface StreamedApply {
  verificationError?: string;
  equip: ItemResult[];
  plugs: PlugResult[];
  inPlace: PlugRequest[];
  items?: Record<string, LiveItem>;
  snapshot?: SlotActionResult;
  cancelled?: true;
  cancelRequested?: true;
  unknown?: true;
  /** The progress card was shown; without it the caller reports the result itself. */
  showCard: boolean;
  /** A plug step's name, with what the server said it replaces. */
  labelFor: (plug: PlugRequest) => string;
}

/**
 * POST one apply request and stream its progress into the apply card: shared by a saved
 * loadout and an outfit. `steps` are the equip steps; the plug steps come from `targets`.
 * Returns null when the request itself failed (the card or a toast already says why).
 */
async function streamApply({
  name,
  steps,
  notes,
  characterId,
  items,
  targets,
  known,
  policy = SINGLE_APPLY,
  spares,
  snapshot,
  labelOf,
  plugName,
  iconOf,
  pieceName,
  queryClient,
}: {
  name: string;
  steps: ApplyStep[];
  /** Shown under the finished card: what was skipped, and what had to move. */
  notes: string[];
  characterId: string;
  items: EquipItemState[];
  targets: ApplyTargets;
  /** Confirmed states of target items, from an activity-set run's earlier slots. */
  known?: Record<string, LiveItem>;
  policy?: ApplyPolicy;
  spares: SpareItems;
  snapshot?: SnapshotRequest;
  labelOf: (plug: PlugRequest & Partial<Pick<PlannedPlug, "clear" | "current">>) => string;
  plugName: (hash: number | undefined) => string;
  iconOf: (hash: number | undefined) => string | undefined;
  pieceName: (id: string) => string;
  queryClient: QueryClient;
}): Promise<StreamedApply | null> {
  const plugStep = (plug: PlugRequest | PlannedPlug, status: ApplyStep["status"]): ApplyStep => ({
    id: plugStepId(plug),
    name: labelOf(plug),
    icon: iconOf(plug.plugItemHash),
    status,
  });
  // Until the server has read the live sockets, the card shows the server's planner run
  // on the page's copy, all pending: that copy may be minutes old, so nothing is in place yet.
  for (const plug of planFromLive(targets, () => undefined, NO_PROTECTED_PLUGS).plugs) {
    steps.push(plugStep(plug, "pending"));
  }
  /** Fashion the server left as it is: not a failure, so it doesn't make the apply partial. */
  const keptStep = (plug: PlannedPlug): ApplyStep => ({
    ...plugStep(plug, "skipped"),
    message: `Left as it is: ${plugName(plug.current)} couldn't be put back once replaced`,
  });

  const showCard = steps.length > 0;
  // Names this apply for the card's Cancel button (see apply-loadout/cancel).
  const applyId = crypto.randomUUID();
  let cancelRequested = false;
  const requestCancel = async () => {
    cancelRequested = true;
    const res = await fetch("/api/bungie/apply-loadout/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ applyId }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error("Cancel failed");
  };
  const session = showCard
    ? beginApplyProgress(
        {
          name,
          action: "apply",
          planned: targets.items.length === 0,
          hasSnapshot: !!snapshot,
          steps,
          notes,
        },
        requestCancel,
      )
    : 0;

  const failCard = (message: string) => {
    if (!showCard) return;
    patchApplyProgress(session, { type: "error", error: message });
    finishApplyProgress(session, "fail");
  };

  let res: Response;
  try {
    res = await fetch("/api/bungie/apply-loadout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        characterId,
        items,
        targets,
        ...(known ? { known } : {}),
        policy: policy.intent,
        spares,
        applyId,
        ...(snapshot ? { snapshot } : {}),
      }),
    });
  } catch {
    failCard("Apply failed");
    if (!showCard) toast.error("Apply failed — check your connection and try again");
    await requestCancel().catch(() => {});
    return { equip: [], plugs: [], inPlace: [], unknown: true, showCard, labelFor: labelOf };
  }
  const contentType = res.headers.get("content-type") ?? "";

  if (!res.ok || !contentType.includes("ndjson") || !res.body) {
    const data = (await res.json().catch(() => null)) as
      | { error?: string; reauth?: boolean }
      | null;
    const message = data?.error ?? "Apply failed";
    failCard(message);
    if (!showCard) toast.error(message);
    if (data?.reauth || res.status === 401) void signOutForReauth(queryClient);
    if (policy.abortOnAmbiguous && (res.ok || res.status >= 500)) {
      await requestCancel().catch(() => {});
      return { equip: [], plugs: [], inPlace: [], unknown: true, showCard, labelFor: labelOf };
    }
    return null;
  }

  let equip: ItemResult[] = [];
  let plugsOut: PlugResult[] = [];
  let inPlace: PlugRequest[] = [];
  let itemsOut: Record<string, LiveItem> | undefined;
  let verificationError: string | undefined;
  let snapshotOut: SlotActionResult | undefined;
  /** The inserts the server planned (with what each replaces), by step, to name them. */
  let planned: Map<string, PlannedPlug> | undefined;
  let streamError: string | undefined;
  let gotDone = false;
  let cancelled = false;
  let dropped = false;
  try {
    for await (const line of readNdjsonLines(res.body)) {
      let event = parseApplyStreamEvent(line);
      if (!event) continue;
      if (event.type === "item" && event.result.vaulted?.length) {
        const note = vaultedNote(event.result.vaulted, pieceName);
        const message = event.result.ok ? note : `${event.result.message ?? "Equip failed"} (${note})`;
        event = { ...event, result: { ...event.result, message } };
      }
      if (event.type === "plugs-planned") {
        inPlace = event.inPlace;
        planned = new Map(event.plugs.map((p) => [plugStepId(p), p]));
        if (showCard) {
          replaceApplyPlugSteps(session, [
            ...event.inPlace.map((p) => plugStep(p, "ok")),
            ...event.plugs.map((p) => plugStep(p, "pending")),
            ...(event.kept ?? []).map(keptStep),
          ]);
        }
        continue;
      }
      if (showCard) patchApplyProgress(session, event);
      if (event.type === "done") {
        equip = event.equip;
        plugsOut = event.plugs;
        itemsOut = event.items;
        verificationError = event.verificationError;
        snapshotOut = event.snapshot;
        if (event.snapshot && !event.snapshot.ok && event.snapshot.reauth) {
          void signOutForReauth(queryClient);
        }
        gotDone = true;
      } else if (event.type === "cancelled") {
        cancelled = true;
      } else if (event.type === "error") {
        streamError = event.error;
        if (event.reauth) void signOutForReauth(queryClient);
      }
    }
  } catch {
    // The connection dropped mid-stream. Ask the server to stop, and report unknown state
    // so multi-slot runs don't start the next slot on top of an in-flight apply.
    dropped = true;
    streamError = "Connection lost while applying — refresh your gear to see what changed";
    if (showCard) patchApplyProgress(session, { type: "error", error: streamError });
  }

  if (cancelled) {
    if (showCard) finishApplyProgress(session, "cancelled");
    return { equip: [], plugs: [], inPlace: [], cancelled: true, showCard, labelFor: labelOf };
  }

  // A server from before targets (an instant rollback) ignores them and sends no plan:
  // its "done" would read as a full apply with none of the mods checked or inserted.
  if (gotDone && !planned && targets.items.length > 0) {
    streamError = "Your mods weren't applied — refresh the page and apply again";
    if (showCard) patchApplyProgress(session, { type: "error", error: streamError });
  }

  const streamDropped = dropped || (!gotDone && !streamError);
  if (streamDropped) {
    await requestCancel().catch(() => {});
  }

  if (streamError || !gotDone) {
    const message = streamError ?? "Connection lost while applying — refresh your gear to see what changed";
    if (showCard) {
      if (!streamError) patchApplyProgress(session, { type: "error", error: message });
      finishApplyProgress(session, "fail");
    } else {
      toast.error(message);
    }
    if (streamDropped) {
      return { equip: [], plugs: [], inPlace: [], unknown: true, showCard, labelFor: labelOf };
    }
    return null;
  }

  if (showCard) finishApplyProgress(session, verificationError ? "fail" : finishFromResults(equip, plugsOut));
  const labelFor = (p: PlugRequest) => labelOf(planned?.get(plugStepId(p)) ?? p);
  return {
    equip,
    plugs: plugsOut,
    verificationError,
    inPlace,
    ...(itemsOut ? { items: itemsOut } : {}),
    ...(snapshotOut ? { snapshot: snapshotOut } : {}),
    ...(cancelRequested ? { cancelRequested: true } : {}),
    showCard,
    labelFor,
  };
}



function finishFromResults(
  equip: ItemResult[],
  plugs: PlugResult[],
): "ok" | "partial" | "fail" {
  const failed = equip.some((r) => !r.ok) || plugs.some((r) => !r.ok);
  const ok = equip.some((r) => r.ok) || plugs.some((r) => r.ok);
  if (failed && ok) return "partial";
  if (failed) return "fail";
  return "ok";
}

function toastOutcome(
  { plan, equip, plugs, inPlace }: ApplyOutcome,
  pieces: { instanceId: string; name: string }[],
  character: ArmoryCharacter,
  pieceName: (id: string) => string,
  labelOf: (plug: PlugRequest) => string,
) {
  const equipFailed = equip.filter((r) => !r.ok);
  // Every spare that left the character, including ones vaulted for a piece that then
  // failed anyway — the user needs to know either way.
  const vaultedIds = equip.flatMap((r) => r.vaulted ?? []);
  const plugFailed = plugs.filter((r) => !r.ok);
  const equippedCount = equip.filter((r) => r.ok).length;
  const pluggedCount = plugs.filter((r) => r.ok).length;
  const summary = [
    equippedCount ? `${equippedCount} equipped` : null,
    pluggedCount ? `${pluggedCount} mods socketed` : null,
    inPlace.length ? `${inPlace.length} already in place` : null,
    vaultedIds.length ? vaultedNote(vaultedIds, pieceName) : null,
  ]
    .filter(Boolean)
    .join(", ");

  const problems: string[] = [];
  for (const f of equipFailed) {
    const name = pieces.find((p) => p.instanceId === f.itemInstanceId)?.name ?? "Subclass";
    problems.push(`${name}: ${f.message ?? "failed"}`);
  }
  for (const f of plugFailed) problems.push(`${labelOf(f)}: ${f.message ?? "failed"}`);
  problems.push(...plan.skipped);

  const where = `your ${["Titan", "Hunter", "Warlock"][character.classType] ?? "character"}`;
  if (problems.length === 0) {
    toast.success(`Loadout applied to ${where}`, summary || undefined);
  } else if (equippedCount + pluggedCount > 0) {
    toast.warning(`Partially applied to ${where}`, [summary, ...problems].filter(Boolean).join(" · "));
  } else {
    toast.error("Couldn't apply loadout", problems.join(" · "));
  }
}
