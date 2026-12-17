import { afterEach, expect, test, vi } from "vitest";
import { POST } from "./route";

vi.mock("@/lib/bungie/constants", () => ({ BUNGIE_API_KEY: "test" }));
vi.mock("@/lib/bungie/session", () => ({
  readUser: async () => ({ destinyMembershipId: "987654321", destinyMembershipType: 3 }),
  getValidAccessToken: async () => "fake-token",
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("apply timing counts attempts and energy-only reads without logging identifiers", async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  const characterId = "123456789", itemInstanceId = "345678912";
  const sockets = (plugHash: number) => ({ data: { sockets: [{ plugHash }] } });
  let reads = 0, inserts = 0;
  const fetch = vi.fn(async (url: string) => {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (url.includes("/Item/")) {
      if (++reads === 1) return new Response("offline", { status: 503 });
      return Response.json({ ErrorCode: 1, Response: {
        characterId, sockets: sockets(reads === 2 ? 10 : 11),
        instance: { data: { isEquipped: true, energy: { energyUsed: 1, energyCapacity: 10 } } },
      } });
    }
    if (url.endsWith("/InsertSocketPlugFree/")) {
      if (++inserts === 1) return Response.json({ ErrorCode: 1672, ThrottleSeconds: 1 });
      return Response.json({ ErrorCode: 1, Response: { item: { sockets: sockets(11) } } });
    }
    if (url.endsWith("/SnapshotLoadout/")) return Response.json({ ErrorCode: 1, Response: 1 });
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetch);
  const response = await POST(new Request("https://example.invalid/api/bungie/apply-loadout", {
    method: "POST",
    body: JSON.stringify({
      characterId,
      items: [{ itemInstanceId, itemHash: 9, location: "equipped", characterId, slot: "helmet" }],
      targets: { items: [{ kind: "armor", itemInstanceId, sockets: [{ index: 0, plug: 11 }] }] },
      snapshot: { characterId, loadoutIndex: 0, nameHash: 1, iconHash: 2, colorHash: 3 },
    }),
  }));
  const body = response.text();
  await vi.runAllTimersAsync();
  expect(JSON.parse((await body).trim().split("\n").at(-1)!)).toMatchObject({ type: "done", snapshot: { ok: true } });
  expect(fetch).toHaveBeenCalledTimes(6);
  const line = log.mock.calls[0][0] as string;
  expect(line).not.toMatch(/987654321|123456789|345678912|fake-token/);
  expect(JSON.parse(line.slice("[apply-loadout] ".length))).toMatchObject({
    kind: "save", ms: 3200,
    timing: {
      prepareMs: 800, plugsMs: 1300, snapshotMs: 1100, readRetries: 1, retryableThrottles: 1, energyRereads: 1,
      requests: { item: { count: 3, ms: 300 }, insert: { count: 2, ms: 200 }, snapshot: { count: 1, ms: 100 } },
    },
  });
});
