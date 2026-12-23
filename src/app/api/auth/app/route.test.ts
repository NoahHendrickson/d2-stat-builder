import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET as callback } from "../callback/route";
import { GET as login } from "../login/route";
import { POST as finish } from "./route";

// One jar per device: the browser's sign-in window, then the app, which starts empty.
let jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    has: (name: string) => jar.has(name),
    set: (name: string, value: string) => jar.set(name, value),
    delete: ({ name }: { name: string }) => jar.delete(name),
  }),
}));

vi.mock("@/lib/bungie/constants", async (original) => ({ ...(await original<object>()), BUNGIE_API_KEY: "test" }));

const verifier = "a-long-random-verifier-from-the-app";
const challenge = createHash("sha256").update(verifier).digest("base64url");
const WEB_STATE = "__Host-d2_oauth_state";
const APP_STATE = "__Host-d2_app_oauth_state";
const REFUSED = "com.d2conflux.app:/auth?error=refused";
let usedCodes: string[] = [];

beforeEach(() => {
  jar = new Map();
  usedCodes = [];
  vi.stubEnv("BUNGIE_CLIENT_ID", "1");
  vi.stubEnv("BUNGIE_CLIENT_SECRET", "client-secret");
  vi.stubEnv("SESSION_SECRET", "session-secret");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/oauth/token")) {
      const code = new URLSearchParams(String(init?.body)).get("code")!;
      // Bungie takes a code once.
      if (usedCodes.includes(code)) return new Response("invalid_grant", { status: 400 });
      usedCodes.push(code);
      return Response.json({
        access_token: "access", expires_in: 3600, refresh_token: "refresh", refresh_expires_in: 7_776_000, membership_id: "42",
      });
    }
    if (url.includes("LinkedProfiles")) return Response.json({ ErrorCode: 1, Response: { profiles: [{ membershipId: "99", membershipType: 3 }] } });
    return Response.json({ ErrorCode: 1, Response: { bungieNetUser: { uniqueName: "Guardian#1234" }, destinyMemberships: [] } });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const get = (path: string) => new NextRequest(`https://localhost:4321${path}`);
const post = (body: unknown, headers?: HeadersInit) =>
  new Request("https://localhost:4321/api/auth/app", { method: "POST", body: JSON.stringify(body), headers });

async function signInToBungie(query = `?app_challenge=${challenge}`) {
  const toBungie = new URL((await login(get(`/api/auth/login${query}`))).headers.get("location")!);
  return toBungie.searchParams.get("state")!;
}

async function sealedCode(bungieCode = "bungie-code") {
  const state = await signInToBungie();
  const back = await callback(get(`/api/auth/callback?code=${bungieCode}&state=${state}`));
  // Nothing leaves for the app until someone taps the page's button.
  expect(back.status).toBe(200);
  expect(back.headers.get("location")).toBeNull();
  return new URL((await back.text()).match(/<a href="([^"]+)"/)![1]);
}

test("the app gets a session and the browser it signed in through doesn't", async () => {
  const back = await sealedCode();
  expect(back.href).toMatch(/^com\.d2conflux\.app:\/auth\?code=/);
  expect(back.href).not.toContain("bungie-code");
  expect([...jar.keys()]).toEqual([]);

  const res = await finish(post({ code: back.searchParams.get("code"), verifier }));
  expect(await res.json()).toEqual({
    authenticated: true,
    user: { membershipId: "42", destinyMembershipId: "99", destinyMembershipType: 3, displayName: "Guardian#1234" },
  });
  expect([...jar.keys()].sort()).toEqual(["__Host-d2_access", "__Host-d2_refresh", "__Host-d2_user"]);
});

test("a caught code is no use without the verifier", async () => {
  const code = (await sealedCode()).searchParams.get("code");
  expect((await finish(post({ code, verifier: "someone-else" }))).status).toBe(400);
  expect((await finish(post({ code }))).status).toBe(400);
  expect((await finish(post(null))).status).toBe(400);
  expect(usedCodes).toEqual([]);
  expect(jar.size).toBe(0);
});

test("a code works once, unaltered, for two minutes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const code = (await sealedCode()).searchParams.get("code")!;
  const altered = (code[0] === "A" ? "B" : "A") + code.slice(1);
  expect((await finish(post({ code: altered, verifier }))).status).toBe(400);
  expect((await finish(post({ code, verifier }))).status).toBe(200);
  expect((await finish(post({ code, verifier }))).status).toBe(502);

  const late = (await sealedCode("second")).searchParams.get("code");
  vi.setSystemTime(Date.now() + 2 * 60_000);
  expect((await finish(post({ code: late, verifier }))).status).toBe(400);
});

test("a wrong state or a refusal at Bungie returns to the app with an error, once", async () => {
  await signInToBungie();
  const wrong = await callback(get("/api/auth/callback?code=x&state=app-other"));
  expect(wrong.headers.get("location")).toBe(REFUSED);
  expect(jar.has(APP_STATE)).toBe(false);

  const state = await signInToBungie();
  const denied = await callback(get(`/api/auth/callback?error=access_denied&state=${state}`));
  expect(denied.headers.get("location")).toBe(REFUSED);
});

test("an app sign-in whose cookie is gone still returns to the app", async () => {
  const state = await signInToBungie();
  jar.clear();
  const late = await callback(get(`/api/auth/callback?code=x&state=${state}`));
  expect(late.headers.get("location")).toBe(REFUSED);
});

test("app and website sign-ins started together both finish where they began", async () => {
  const web = await signInToBungie("");
  const app = await signInToBungie();
  expect((await callback(get(`/api/auth/callback?code=web&state=${web}`))).headers.get("location")).toMatch(/auth=success$/);
  expect((await callback(get(`/api/auth/callback?code=app&state=${app}`))).status).toBe(200);
});

test("only a `__Host-` cookie can say where a code goes", async () => {
  // Any sibling subdomain can set the name from before the rename.
  jar.set("d2_oauth_state", `app-planted.${challenge}`);
  const planted = await callback(get("/api/auth/callback?code=x&state=app-planted"));
  expect(planted.headers.get("location")).toBe(REFUSED);
  // Nor can the website's own cookie send one to the app.
  jar.set(WEB_STATE, `app-planted.${challenge}`);
  const crossed = await callback(get("/api/auth/callback?code=x&state=app-planted"));
  expect(crossed.headers.get("location")).toBe(REFUSED);
});

test("signing in on the website is unchanged", async () => {
  const state = await signInToBungie("");
  expect(jar.get(WEB_STATE)).toBe(state);
  const back = await callback(get(`/api/auth/callback?code=web&state=${state}`));
  expect(back.headers.get("location")).toMatch(/\/\?auth=success$/);
  expect(jar.has("__Host-d2_access")).toBe(true);

  jar.clear();
  const bad = await callback(get("/api/auth/callback?code=web&state=nope"));
  expect(bad.headers.get("location")).toMatch(/\/\?auth=error$/);
  expect(jar.size).toBe(0);
});

test("bad challenges and other sites are refused", async () => {
  expect((await login(get("/api/auth/login?app_challenge=short"))).status).toBe(400);
  expect((await login(get("/api/auth/login?app_challenge="))).status).toBe(400);
  expect((await finish(post({}, { "sec-fetch-site": "cross-site" }))).status).toBe(403);
});
