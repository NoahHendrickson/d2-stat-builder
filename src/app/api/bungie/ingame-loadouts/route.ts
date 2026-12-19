import { NextResponse } from "next/server";
import {
  clearLoadout,
  equipLoadout,
  getProfile,
  snapshotLoadout,
  updateLoadoutIdentifiers,
  type DestinyComponentType,
} from "bungie-api-ts/destiny2";
import { createBungieHttp } from "@/lib/bungie/http";
import { withThrottleRetry } from "@/lib/bungie/throttle";
import { bungieErrorResponse, notSignedIn } from "@/lib/bungie/equip-route";
import { isBungieId } from "@/lib/bungie/ids";
import {
  LOADOUT_REAUTH_MESSAGE,
  parseSlotRequest,
  parseSnapshotRequest,
  toSlots,
  type InGameLoadoutIdentifiers,
  type InGameLoadoutsResponse,
  type SlotRequest,
} from "@/lib/bungie/ingame-loadouts";
import { fetchManifestTable, perManifestVersion } from "@/lib/bungie/manifest-tables";
import { slotFailure } from "@/lib/bungie/refusals";
import { getValidAccessToken, readUser } from "@/lib/bungie/session";
import { rejectCrossSite } from "@/lib/http/same-origin";

// 206 CharacterLoadouts, plus the item lists that turn a slot's instance ids into item
// hashes for the preview: 102 Vault · 201 CharacterInventories · 205 CharacterEquipment.
const COMPONENTS = [206, 102, 201, 205] as DestinyComponentType[];

/** What a Bungie 401 tells the user here: it's not about equipping. */
const REAUTH_MESSAGE = LOADOUT_REAUTH_MESSAGE;

/** In the game's own order, without the entries Bungie hasn't revealed yet. */
const visible = <T extends { index: number; redacted?: boolean }>(defs: T[]) =>
  defs.filter((d) => !d.redacted).sort((a, b) => a.index - b.index);

/** The name / icon / colour lists: three tiny manifest tables (~9 KB together) only this route reads. */
const loadIdentifiers = perManifestVersion(async (paths): Promise<InGameLoadoutIdentifiers> => {
  const [names, icons, colors] = await Promise.all([
    fetchManifestTable(paths, "DestinyLoadoutNameDefinition"),
    fetchManifestTable(paths, "DestinyLoadoutIconDefinition"),
    fetchManifestTable(paths, "DestinyLoadoutColorDefinition"),
  ]);
  return {
    names: visible(names)
      .filter((d) => d.name)
      .map((d) => ({ hash: d.hash, name: d.name })),
    icons: visible(icons)
      .filter((d) => d.iconImagePath)
      .map((d) => ({ hash: d.hash, path: d.iconImagePath })),
    colors: visible(colors)
      .filter((d) => d.colorImagePath)
      .map((d) => ({ hash: d.hash, path: d.colorImagePath })),
  };
});

/** A character's in-game loadout slots, plus the identifiers a slot can be given. */
export async function GET(request: Request) {
  const user = await readUser();
  const token = await getValidAccessToken();
  if (!user?.destinyMembershipId || user.destinyMembershipType == null || !token) {
    return notSignedIn();
  }

  const characterId = new URL(request.url).searchParams.get("characterId");
  if (!isBungieId(characterId)) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  try {
    // GetProfile, not GetCharacter: the per-character endpoint is documented to carry
    // this component but comes back without it.
    const [profile, identifiers] = await Promise.all([
      getProfile(createBungieHttp(token), {
        destinyMembershipId: user.destinyMembershipId,
        membershipType: user.destinyMembershipType,
        components: COMPONENTS,
      }),
      loadIdentifiers(),
    ]);
    const component = profile.Response?.characterLoadouts;
    const loadouts = component?.data?.[characterId]?.loadouts;
    if (!loadouts) {
      console.error("GET /api/bungie/ingame-loadouts: no loadouts in the profile response", {
        responseKeys: Object.keys(profile.Response ?? {}),
        privacy: component?.privacy,
        characters: Object.keys(component?.data ?? {}),
        characterId,
      });
      return NextResponse.json(
        { error: "Bungie didn't return this character's in-game loadouts" },
        { status: 502 },
      );
    }
    const hashes = new Map<string, number>();
    const lists = [
      profile.Response.profileInventory?.data,
      ...Object.values(profile.Response.characterInventories?.data ?? {}),
      ...Object.values(profile.Response.characterEquipment?.data ?? {}),
    ];
    for (const list of lists) {
      for (const item of list?.items ?? []) {
        if (item.itemInstanceId) hashes.set(item.itemInstanceId, item.itemHash);
      }
    }
    const mintedAt = Date.parse(profile.Response.responseMintedTimestamp);
    return NextResponse.json({
      slots: toSlots(loadouts, (id) => hashes.get(id)),
      identifiers,
      ...(Number.isFinite(mintedAt) ? { mintedAt } : {}),
      serverNow: Date.now(),
    } satisfies InGameLoadoutsResponse);
  } catch (err) {
    return bungieErrorResponse(err, REAUTH_MESSAGE);
  }
}

/**
 * One write to a character's in-game slot: same-origin and signed in, a body `parse`
 * accepts, then `act` with the player's own membership type.
 */
async function slotAction<T extends SlotRequest>(
  request: Request,
  parse: (body: unknown) => T | null,
  act: (
    http: ReturnType<typeof createBungieHttp>,
    body: T & Pick<Parameters<typeof clearLoadout>[1], "membershipType">,
  ) => Promise<unknown>,
): Promise<NextResponse> {
  const refused = rejectCrossSite(request);
  if (refused) return refused;
  const user = await readUser();
  const token = await getValidAccessToken();
  if (!user?.destinyMembershipId || user.destinyMembershipType == null || !token) {
    return notSignedIn();
  }

  let body: T | null = null;
  try {
    body = parse(await request.json());
  } catch {
    body = null;
  }
  if (!body) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  try {
    const http = createBungieHttp(token);
    const membershipType = user.destinyMembershipType;
    await withThrottleRetry(() => act(http, { ...body, membershipType }));
    return NextResponse.json({ ok: true });
  } catch (err) {
    const failure = slotFailure(err);
    if (failure.reauth) return bungieErrorResponse(err, REAUTH_MESSAGE);
    // A 5xx tells the browser the write may have landed. A refusal must not say that.
    return NextResponse.json({ error: failure.error, code: failure.code }, { status: failure.unknown ? 502 : 409 });
  }
}

/**
 * Save what the character has equipped right now into one of its in-game loadout
 * slots, replacing whatever the slot held. Bungie offers no way to write a slot's
 * contents directly, so the caller equips the loadout first (see ingame-save.ts).
 */
export function POST(request: Request) {
  return slotAction(request, parseSnapshotRequest, snapshotLoadout);
}

/** Change a slot's name, icon and colour. Its gear stays as it is. */
export function PATCH(request: Request) {
  return slotAction(request, parseSnapshotRequest, updateLoadoutIdentifiers);
}

/** Equip an existing in-game loadout slot on the character in one Bungie call. */
export function PUT(request: Request) {
  return slotAction(request, parseSlotRequest, equipLoadout);
}

/**
 * Empty one in-game loadout slot: Bungie drops its gear and resets its name, icon and
 * colour. The game has no undo. The client clears several slots one request at a time.
 */
export function DELETE(request: Request) {
  return slotAction(request, parseSlotRequest, clearLoadout);
}
