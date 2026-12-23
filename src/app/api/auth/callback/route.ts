import { NextResponse, type NextRequest } from "next/server";
import { APP_REFUSED_URL, confirmAppSignIn } from "@/lib/bungie/app-sign-in";
import { APP_URL } from "@/lib/bungie/constants";
import { isAppState, takeSignIn } from "@/lib/bungie/oauth-state";
import { startSession } from "@/lib/bungie/sign-in";

/**
 * Bungie redirects here with `code` + `state`. For the website, exchange the code
 * server-side and start a session. For the iPhone app, seal the code and offer it to the
 * app (see app-sign-in.ts), leaving this browser's own session alone.
 */
export async function GET(req: NextRequest) {
  const params = new URL(req.url).searchParams;
  const code = params.get("code");
  const state = params.get("state");
  const signIn = await takeSignIn(state);

  if (isAppState(state)) {
    return code && signIn?.challenge
      ? confirmAppSignIn(code, signIn.challenge)
      : NextResponse.redirect(APP_REFUSED_URL);
  }

  if (!code || !signIn) {
    return NextResponse.redirect(`${APP_URL}/?auth=error`);
  }

  try {
    await startSession(code);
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
