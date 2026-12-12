import { afterEach, expect, test, vi } from "vitest";
import { createBungieHttp } from "./http";

vi.mock("./constants", () => ({ BUNGIE_API_KEY: "test" }));
afterEach(() => vi.unstubAllGlobals());

test.each([200, 503])("a malformed mutation response (%i) fails without replay", async status => {
  const fetch = vi.fn(async () => new Response("offline", { status }));
  vi.stubGlobal("fetch", fetch);
  await expect(createBungieHttp()({ method: "POST", url: "https://example.invalid/" })).rejects.toThrow();
  expect(fetch).toHaveBeenCalledOnce();
});
