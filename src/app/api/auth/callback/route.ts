import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { appCallbackUrl, sealCode, unpackState } from "@/lib/bungie/app-sign-in";
import { APP_URL } from "@/lib/bungie/constants";
import { deleteCookie, OAUTH_STATE_COOKIE, signingSecret } from "@/lib/bungie/session";
import { startSession } from "@/lib/bungie/sign-in";

/** Bungie redirects here with `code` + `state`. Exchange tokens server-side. */
export async function GET(req: NextRequest) {
  const params = new URL(req.url).searchParams;
  const code = params.get("code");
  const state = params.get("state");

  const jar = await cookies();
  // The old name covers a sign-in started before the `__Host-` rename deployed.
  const expected = unpackState((jar.get(OAUTH_STATE_COOKIE) ?? jar.get("d2_oauth_state"))?.value);
  // Deliberate delete-before-validate: the state is single-use and burns whether or not
  // validation passes (`expected` was already captured above).
  deleteCookie(jar, OAUTH_STATE_COOKIE);
  if (jar.has("d2_oauth_state")) deleteCookie(jar, "d2_oauth_state");

  const isValid = code && state && expected.state && state === expected.state;

  // Started by the iPhone app: hand it the code and leave this browser's session alone.
  if (expected.challenge) {
    return NextResponse.redirect(
      appCallbackUrl(
        isValid ? { code: sealCode(code, expected.challenge, signingSecret()) } : { error: "refused" },
      ),
    );
  }

  if (!isValid) {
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
