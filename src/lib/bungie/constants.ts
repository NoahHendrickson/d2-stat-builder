/** Public Bungie endpoints + keys (safe to reference from server and browser). */

export const BUNGIE_AUTHORIZE_URL = "https://www.bungie.net/en/oauth/authorize";
export const BUNGIE_TOKEN_URL = "https://www.bungie.net/platform/app/oauth/token/";

/** Base URL for Bungie-hosted images. Manifest icon paths are relative (e.g. `/common/...`). */
export const BUNGIE_IMAGE_BASE = "https://www.bungie.net";

/** Sent as X-API-Key on every Bungie API request. Public by design. */
export const BUNGIE_API_KEY = process.env.NEXT_PUBLIC_BUNGIE_API_KEY ?? "";

/** This app's base URL; used to construct the OAuth redirect URI. */
export const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://localhost:4321";

/** Lost Items (Postmaster) inventory bucket hash. */
export const POSTMASTER_BUCKET = 215593132;
