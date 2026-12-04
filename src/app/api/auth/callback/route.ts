import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { getMembershipDataForCurrentUser } from "bungie-api-ts/user";
import { exchangeCode } from "@/lib/bungie/oauth";
import {
  deleteCookie,
  OAUTH_STATE_COOKIE,
  writeSession,
  type SessionUser,
} from "@/lib/bungie/session";
import { createBungieHttp } from "@/lib/bungie/http";
import { resolveDestinyAccount } from "@/lib/bungie/destiny-account";
import { APP_URL } from "@/lib/bungie/constants";

/** Bungie redirects here with `code` + `state`. Exchange tokens server-side. */
export async function GET(req: NextRequest) {
  const params = new URL(req.url).searchParams;
  const code = params.get("code");
  const state = params.get("state");

  const jar = await cookies();
  // The old name covers a sign-in started before the `__Host-` rename deployed.
  const expectedState = (jar.get(OAUTH_STATE_COOKIE) ?? jar.get("d2_oauth_state"))?.value;
  // Deliberate delete-before-validate: the state is single-use and burns whether or not
  // validation passes (expectedState was already captured above).
  deleteCookie(jar, OAUTH_STATE_COOKIE);
  if (jar.has("d2_oauth_state")) deleteCookie(jar, "d2_oauth_state");

  if (!code || !state || !expectedState || state !== expectedState) {
    return NextResponse.redirect(`${APP_URL}/?auth=error`);
  }

  try {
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
    return NextResponse.redirect(`${APP_URL}/?auth=success`);
  } catch (err) {
    // Message only — the full error can carry Bungie response bodies.
    console.error(
      "OAuth callback failed:",
      err instanceof Error ? err.message : "unknown error",
    );
    return NextResponse.redirect(`${APP_URL}/?auth=error`);
  }
}
