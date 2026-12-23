import { NextResponse, type NextRequest } from "next/server";
import { isChallenge } from "@/lib/bungie/app-sign-in";
import { buildAuthorizeUrl } from "@/lib/bungie/oauth";
import { beginSignIn } from "@/lib/bungie/oauth-state";

/**
 * Start the OAuth flow: set a CSRF `state` cookie and redirect to Bungie. The iPhone app
 * adds `app_challenge` (see app-sign-in.ts).
 */
export async function GET(req: NextRequest) {
  const challenge = req.nextUrl.searchParams.get("app_challenge");
  if (challenge !== null && !isChallenge(challenge)) {
    return NextResponse.json({ error: "Bad app_challenge" }, { status: 400 });
  }
  return NextResponse.redirect(buildAuthorizeUrl(await beginSignIn(challenge)));
}
