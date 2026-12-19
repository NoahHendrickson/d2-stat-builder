import { afterEach, expect, test, vi } from "vitest";
import { PATCH } from "./route";

vi.mock("@/lib/bungie/constants", () => ({ BUNGIE_API_KEY: "test" }));
vi.mock("@/lib/bungie/session", () => ({
  readUser: async () => ({ destinyMembershipId: "987654321", destinyMembershipType: 3 }),
  getValidAccessToken: async () => "fake-token",
  clearSession: async () => {},
}));

afterEach(() => vi.unstubAllGlobals());

test.each([
  [1663, 409],
  [1634, 409],
  [1643, 502],
  [undefined, 502],
])("a slot write Bungie answers with a 500 and code %s becomes a %i", async (code, status) => {
  vi.stubGlobal("fetch", async () => Response.json({ ErrorCode: code, ErrorStatus: "No" }, { status: 500 }));
  const response = await PATCH(new Request("https://example.invalid/api/bungie/ingame-loadouts", {
    method: "PATCH",
    body: JSON.stringify({ characterId: "123456789", loadoutIndex: 0, nameHash: 1, iconHash: 2, colorHash: 3 }),
  }));
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ ok: false, ...(code ? { code } : {}), ...(status === 502 ? { unknown: true } : {}) });
});
