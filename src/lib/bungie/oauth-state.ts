import { cookies } from "next/headers";
import { deleteCookie } from "./session";

/**
 * The single-use `state` that ties Bungie's answer to the browser that asked.
 *
 * The website and the iPhone app (see app-sign-in.ts) keep theirs in separate cookies, so
 * one sign-in can't replace the other. The app's `state` is also marked, so its answer
 * goes back to the app even when the cookie is gone.
 */
const WEB_COOKIE = "__Host-d2_oauth_state";
/** `<state>.<challenge>` */
const APP_COOKIE = "__Host-d2_app_oauth_state";
const APP_MARK = "app-";

export function isAppState(state: string | null): state is string {
  return state?.startsWith(APP_MARK) ?? false;
}

/** Remember a sign-in and return its `state`. Only the app has a challenge. */
export async function beginSignIn(challenge: string | null): Promise<string> {
  const id = crypto.randomUUID();
  const state = challenge ? `${APP_MARK}${id}` : id;
  const jar = await cookies();
  jar.set(challenge ? APP_COOKIE : WEB_COOKIE, challenge ? `${state}.${challenge}` : state, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 600, // 10 minutes to complete the round trip
  });
  return state;
}

/**
 * The sign-in `state` belongs to, or null when this browser didn't start it. It is
 * forgotten either way: a state gets one try, right or wrong.
 */
export async function takeSignIn(state: string | null): Promise<{ challenge: string | null } | null> {
  const name = isAppState(state) ? APP_COOKIE : WEB_COOKIE;
  const jar = await cookies();
  const [expected, challenge = null] = jar.get(name)?.value.split(".") ?? [];
  deleteCookie(jar, name);
  return state && state === expected ? { challenge } : null;
}
