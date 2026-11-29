import { beforeEach, expect, test, vi } from "vitest";
import type { HttpClient } from "bungie-api-ts/http";

const getCommonSettings = vi.fn();
vi.mock("bungie-api-ts/core", () => ({ getCommonSettings: (...args: unknown[]) => getCommonSettings(...args) }));
const { KNOWN_PROTECTED_PLUGS, protectedPlugHashes, resetProtectedPlugCache } = await import("./protected-plugs");
const http = (() => Promise.resolve({})) as unknown as HttpClient;

beforeEach(() => {
  resetProtectedPlugCache();
  getCommonSettings.mockReset();
});

test("Bungie's list joins the known one and is cached", async () => {
  getCommonSettings.mockResolvedValue({ Response: { destiny2CoreSettings: { insertPlugFreeProtectedPlugItemHashes: [42] } } });
  const first = await protectedPlugHashes(http, 0);
  expect(first.has(42)).toBe(true);
  expect(first.has(3110332187)).toBe(true);
  await protectedPlugHashes(http, 1000);
  expect(getCommonSettings).toHaveBeenCalledTimes(1);
});

test("a failed read falls back to the known list, and tries again next time", async () => {
  getCommonSettings.mockRejectedValue(new Error("down"));
  expect([...(await protectedPlugHashes(http, 0))].sort()).toEqual([...KNOWN_PROTECTED_PLUGS].sort());
  getCommonSettings.mockResolvedValue({ Response: { destiny2CoreSettings: { insertPlugFreeProtectedPlugItemHashes: [7] } } });
  expect((await protectedPlugHashes(http, 1)).has(7)).toBe(true);
});
