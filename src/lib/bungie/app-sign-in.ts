import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { signingSecret } from "./session";

/**
 * Signing in from the iPhone app, which can't share the browser's cookies.
 *
 * The app makes a random `verifier`, opens /api/auth/login with its SHA-256 (the
 * `challenge`), and Bungie returns to our callback as usual. Instead of starting a
 * browser session, the callback shows a page whose button opens the app with Bungie's
 * one-time code, sealed so only this server can open it and tied to the challenge. The
 * app posts it back with the verifier to /api/auth/app and gets the same session cookies
 * a browser would.
 *
 * So the address the app is opened with holds no tokens, and another app that catches
 * it can't use it: it doesn't have the verifier. Bungie takes each code once.
 *
 * The button is there because a link can start this too, with a challenge its author
 * chose, and Bungie may not ask someone who has signed in before. Without it, opening
 * that link would be enough to hand a session to another app using our address.
 */

/** Where the app's sign-in window is listening. */
const APP_CALLBACK = "com.d2conflux.app:/auth";
export const APP_REFUSED_URL = `${APP_CALLBACK}?error=refused`;

/** Long enough to read the page, switch back to the app and post the code. */
const SEALED_CODE_MS = 2 * 60_000;

const IV_BYTES = 12;
const TAG_BYTES = 16;

interface SealedCode {
  code: string;
  challenge: string;
  exp: number;
}

/** A SHA-256 in base64url: what the app sends, and nothing else. */
export function isChallenge(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

function sealingKey(): Buffer {
  return Buffer.from(hkdfSync("sha256", signingSecret(), "", "app sign-in code v1", 32));
}

function sealCode(code: string, challenge: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", sealingKey(), iv);
  const sealed: SealedCode = { code, challenge, exp: Date.now() + SEALED_CODE_MS };
  const body = Buffer.concat([cipher.update(JSON.stringify(sealed), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** Bungie's code, or null when the seal, the time or the verifier is wrong. */
export function openCode(raw: string, verifier: string): string | null {
  try {
    const bytes = Buffer.from(raw, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", sealingKey(), bytes.subarray(0, IV_BYTES), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const body = Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
    const { code, challenge, exp } = JSON.parse(body.toString("utf8")) as SealedCode;
    if (exp <= Date.now()) return null;
    return createHash("sha256").update(verifier).digest("base64url") === challenge ? code : null;
  } catch {
    return null;
  }
}

/** The page that hands the app its code, once someone taps the button. */
export function confirmAppSignIn(code: string, challenge: string): Response {
  // base64url, so it needs no escaping in the link.
  const open = `${APP_CALLBACK}?code=${sealCode(code, challenge)}`;
  const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>Sign in to the iPhone app</title>
<style>
  body { box-sizing: border-box; min-height: 100dvh; margin: 0; padding: 24px 24px max(24px, env(safe-area-inset-bottom)); display: flex; flex-direction: column; justify-content: flex-end; background: #0b0d10; color: #fcfcf5; font: 17px/1.45 system-ui, sans-serif; }
  main { width: 100%; max-width: 400px; margin: 0 auto; }
  h1 { margin: 0 0 8px; font-size: 28px; line-height: 1.2; text-wrap: balance; }
  p { margin: 0 0 24px; color: rgb(255 255 255 / 0.7); }
  a { display: block; padding: 15px; border-radius: 999px; background: #fcfcf5; color: #0b0d10; font-weight: 600; text-align: center; text-decoration: none; }
</style>
<main>
  <h1>Sign in to the D2 Conflux iPhone app?</h1>
  <p>Only continue if you just tapped Sign in with Bungie in the app. If a link brought you here, close this page.</p>
  <a href="${open}">Continue to the app</a>
</main>
</html>`;
  return new Response(page, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}
