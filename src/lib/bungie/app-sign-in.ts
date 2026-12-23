import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

/**
 * Signing in from the iPhone app, which can't share the browser's cookies.
 *
 * The app makes a random `verifier`, opens /api/auth/login with its SHA-256 (the
 * `challenge`), and Bungie returns to our callback as usual. Instead of starting a
 * browser session, the callback hands Bungie's one-time code to the app, sealed so only
 * this server can open it and tied to the challenge. The app posts it back with the
 * verifier to /api/auth/app and gets the same session cookies a browser would.
 *
 * So the address the app is opened with holds no tokens, and another app that catches
 * it can't use it: it doesn't have the verifier. Bungie takes each code once.
 */

/** Where the app's sign-in window is listening. */
const APP_CALLBACK = "com.d2conflux.app:/auth";

/** Long enough to switch back to the app and post the code. */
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

/** The state cookie's value: the state alone for a browser, plus the challenge for the app. */
export function packState(state: string, challenge: string | null): string {
  return challenge ? `${state}.${challenge}` : state;
}

export function unpackState(value: string | undefined): { state?: string; challenge?: string } {
  const [state, challenge] = value?.split(".") ?? [];
  return { state, challenge };
}

export function appCallbackUrl(result: { code: string } | { error: string }): string {
  return `${APP_CALLBACK}?${new URLSearchParams(result)}`;
}

function sealingKey(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "", "app sign-in code v1", 32));
}

export function sealCode(code: string, challenge: string, secret: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", sealingKey(secret), iv);
  const sealed: SealedCode = { code, challenge, exp: Date.now() + SEALED_CODE_MS };
  const body = Buffer.concat([cipher.update(JSON.stringify(sealed), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** Bungie's code, or null when the seal, the time or the verifier is wrong. */
export function openCode(raw: string, verifier: string, secret: string): string | null {
  try {
    const bytes = Buffer.from(raw, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", sealingKey(secret), bytes.subarray(0, IV_BYTES), {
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
