import { getMembershipDataForCurrentUser } from "bungie-api-ts/user";
import { resolveDestinyAccount } from "./destiny-account";
import { createBungieHttp } from "./http";
import { exchangeCode } from "./oauth";
import { writeSession, type SessionUser } from "./session";

/** Trade Bungie's one-time code for tokens, find whose they are, and set the session cookies. */
export async function startSession(code: string): Promise<SessionUser> {
  const tokens = await exchangeCode(code);

  // Resolve the user's Destiny memberships for display + later GetProfile calls in parallel.
  const http = createBungieHttp(tokens.accessToken);
  const [membership, resolvedAccount] = await Promise.all([
    getMembershipDataForCurrentUser(http),
    resolveDestinyAccount(http, tokens.membershipId).catch(() => undefined),
  ]);
  const data = membership.Response;
  const memberships = data?.destinyMemberships ?? [];
  const primary =
    memberships.find((m) => m.membershipId === data?.primaryMembershipId) ??
    memberships[0];
  // The membership list can lead with an account that has no D2 profile; fall back to
  // the list pick only if Bungie can't answer LinkedProfiles.
  const account =
    resolvedAccount ??
    (primary ? { membershipId: primary.membershipId, membershipType: primary.membershipType } : undefined);

  const user: SessionUser = {
    membershipId: tokens.membershipId,
    destinyMembershipId: account?.membershipId,
    destinyMembershipType: account?.membershipType,
    displayName:
      data?.bungieNetUser?.uniqueName ??
      (primary
        ? `${primary.bungieGlobalDisplayName}#${primary.bungieGlobalDisplayNameCode}`
        : undefined),
    iconPath: data?.bungieNetUser?.profilePicturePath || undefined,
  };

  await writeSession(tokens, user);
  return user;
}
