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

test("reads can recover from a transient 5xx", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn().mockResolvedValueOnce(new Response("offline", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ErrorCode: 1, Response: {} }));
    vi.stubGlobal("fetch", fetch);
    const pending = createBungieHttp()({ method: "GET", url: "https://example.invalid/" });
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ErrorCode: 1 });
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("a successful action can have a zero-valued receipt", async () => {
  const receipt = { ErrorCode: 1, Response: 0 };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(receipt)));
  expect(await createBungieHttp()({ method: "POST", url: "https://example.invalid/" })).toEqual(receipt);
});
