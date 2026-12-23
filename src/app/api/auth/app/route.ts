import { NextResponse } from "next/server";
import { openCode } from "@/lib/bungie/app-sign-in";
import { signingSecret } from "@/lib/bungie/session";
import { startSession } from "@/lib/bungie/sign-in";
import { rejectCrossSite } from "@/lib/http/same-origin";

/**
 * The iPhone app's last sign-in step (see app-sign-in.ts): the sealed code it was opened
 * with plus its verifier, for the session cookies and the same body /api/auth/session gives.
 */
export async function POST(request: Request) {
  const refused = rejectCrossSite(request);
  if (refused) return refused;

  const body = (await request.json().catch(() => null)) as { code?: unknown; verifier?: unknown } | null;
  const code =
    typeof body?.code === "string" && typeof body.verifier === "string"
      ? openCode(body.code, body.verifier, signingSecret())
      : null;
  if (!code) {
    return NextResponse.json({ error: "This sign-in expired. Try again." }, { status: 400 });
  }

  try {
    return NextResponse.json({ authenticated: true, user: await startSession(code) });
  } catch (err) {
    // Message only — the full error can carry Bungie response bodies.
    console.error("App sign-in failed:", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: "Bungie didn't finish the sign-in. Try again." }, { status: 502 });
  }
}
