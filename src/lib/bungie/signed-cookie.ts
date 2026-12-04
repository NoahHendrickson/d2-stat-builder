/**
 * HMAC-signed cookie payloads. The server keys its own database rows on the identity
 * in the `d2_user` cookie, so that value must be tamper-evident: httpOnly stops page
 * scripts, but nothing stops a hand-crafted request from sending any cookie it likes.
 *
 * Format: `<base64url(JSON)>.<base64url(HMAC-SHA256)>`. Pure Web Crypto so it runs in
 * Node route handlers and in vitest without extra deps.
 */

const enc = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
    const bin = atob(b64 + pad);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

const keyCache = new Map<string, Promise<CryptoKey>>();
const MAX_CACHED_KEYS = 16;

/**
 * HKDF the HMAC key from `secret` so the cookie never signs with the raw OAuth client
 * secret: a leaked signature can't be turned back into the secret, and a different
 * `info` label would give an unrelated key for any future signed value.
 */
function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  const cacheKey = `${usage}:${secret}`;
  let pending = keyCache.get(cacheKey);
  if (!pending) {
    if (keyCache.size >= MAX_CACHED_KEYS) keyCache.clear();
    pending = (async () => {
      const base = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, [
        "deriveKey",
      ]);
      return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode("d2_user cookie v1") },
        base,
        { name: "HMAC", hash: "SHA-256" },
        false,
        [usage],
      );
    })();
    pending.catch(() => keyCache.delete(cacheKey));
    keyCache.set(cacheKey, pending);
  }
  return pending;
}

/** Serialize + sign `value` with `secret`. */
export async function encodeSigned(value: unknown, secret: string): Promise<string> {
  const payload = enc.encode(JSON.stringify(value));
  const key = await hmacKey(secret, "sign");
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, payload));
  return `${toBase64Url(payload)}.${toBase64Url(sig)}`;
}

/**
 * The payload of a value shaped like `encodeSigned` output, WITHOUT checking the
 * signature. Only for callers that confirm the contents some other way (e.g. with
 * Bungie) before trusting them.
 */
export function readUnverified<T = unknown>(raw: string | undefined): T | null {
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  const payload = fromBase64Url(dot > 0 ? raw.slice(0, dot) : raw);
  if (!payload) return null;
  try {
    return JSON.parse(new TextDecoder().decode(payload)) as T;
  } catch {
    return null;
  }
}

/**
 * Verify + parse a value produced by `encodeSigned`. Returns null for anything that
 * isn't a well-formed, correctly signed payload (including legacy unsigned cookies).
 */
export async function decodeSigned<T = unknown>(
  raw: string | undefined,
  secret: string,
): Promise<T | null> {
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = fromBase64Url(raw.slice(0, dot));
  const sig = fromBase64Url(raw.slice(dot + 1));
  if (!payload || !sig) return null;
  const key = await hmacKey(secret, "verify");
  // subtle.verify is constant-time; a plain string compare would leak timing.
  const ok = await crypto.subtle.verify("HMAC", key, sig, payload);
  if (!ok) return null;
  try {
    return JSON.parse(new TextDecoder().decode(payload)) as T;
  } catch {
    return null;
  }
}
