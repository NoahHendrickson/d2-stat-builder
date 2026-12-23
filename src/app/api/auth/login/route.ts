import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { isChallenge, packState } from "@/lib/bungie/app-sign-in";
import { buildAuthorizeUrl } from "@/lib/bungie/oauth";
import { OAUTH_STATE_COOKIE } from "@/lib/bungie/session";

/**
 * Start the OAuth flow: set a CSRF `state` cookie and redirect to Bungie. The iPhone app
 * adds `app_challenge` (see app-sign-in.ts), which travels in the same single-use cookie.
 */
export async function GET(req: NextRequest) {
  const challenge = req.nextUrl.searchParams.get("app_challenge");
  if (challenge !== null && !isChallenge(challenge)) {
    return NextResponse.json({ error: "Bad app_challenge" }, { status: 400 });
  }
  const state = crypto.randomUUID();
  const jar = await cookies();
  jar.set(OAUTH_STATE_COOKIE, packState(state, challenge), {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 600, // 10 minutes to complete the round trip
  });
  return NextResponse.redirect(buildAuthorizeUrl(state));
}
