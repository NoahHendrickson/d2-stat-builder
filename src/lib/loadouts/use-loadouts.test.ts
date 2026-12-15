import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { SavedLoadout } from "./types";
import { deleteLoadouts, LOADOUTS_QUERY_KEY, projectLoadouts, saveEdit, withLoadoutToast } from "./use-loadouts";

const error = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({
  toast: { loading: () => ({ error, success: vi.fn() }) },
}));

const row = (id: string): SavedLoadout => ({
  id, createdAt: 1, updatedAt: 1, version: 1,
  loadout: { id, name: id, classType: 1, equipped: [], unequipped: [], parameters: { mods: [], assumeArmorMasterwork: 3 } },
});
const copies = [...LOADOUTS_QUERY_KEY, "with-set-copies"];
function setup() {
  const client = new QueryClient();
  const rows = ["A", "B", "C", "D"].map(row);
  client.setQueryData(LOADOUTS_QUERY_KEY, rows);
  client.setQueryData(copies, [...rows, { ...row("private"), setOnly: true }]);
  const visible = (key: readonly string[] = LOADOUTS_QUERY_KEY) =>
    projectLoadouts(client.getQueryData<SavedLoadout[]>(key)!).map((l) => l.loadout.name);
  const replies: ((res: Response) => void)[] = [];
  const fetch = vi.fn(() => new Promise<Response>((resolve) => replies.push(resolve)));
  vi.stubGlobal("fetch", fetch);
  return { client, visible, replies, fetch };
}
afterEach(() => {
  vi.unstubAllGlobals();
  error.mockClear();
});

test("rapid deletes hide both rows before either reply, then restore only the failure and toast", async () => {
  const { client, visible, replies, fetch } = setup();
  const first = withLoadoutToast("Deleting", () => deleteLoadouts(client, "B"), () => "Deleted");
  const second = deleteLoadouts(client, "A");
  expect(visible()).toEqual(["C", "D"]);
  expect(visible(copies)).toEqual(["C", "D", "private"]);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  replies[1](Response.json({ ok: true }));
  await second;
  expect(visible()).toEqual(["C", "D"]);
  replies[0](Response.json({ error: "Storage unavailable" }, { status: 500 }));
  expect(await first).toBe(false);
  expect(error).toHaveBeenCalledWith("Storage unavailable");
  expect(visible()).toEqual(["B", "C", "D"]);
  expect(visible(copies)).toEqual(["B", "C", "D", "private"]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("partial bulk success restores omitted ids and a slow refetch cannot undo the delete", async () => {
  const { client, visible, replies } = setup();
  let finish!: (rows: SavedLoadout[]) => void;
  const read = client.fetchQuery({
    queryKey: LOADOUTS_QUERY_KEY,
    queryFn: () => new Promise<SavedLoadout[]>((resolve) => { finish = resolve; }),
  }).catch(() => {});
  const deletion = deleteLoadouts(client, ["A", "C"]);
  expect(visible()).toEqual(["B", "D"]);
  await vi.waitFor(() => expect(replies).toHaveLength(1));
  replies[0](Response.json({ deleted: ["C"] }));
  await deletion;
  finish(["A", "B", "C", "D"].map(row));
  await read;
  expect(visible()).toEqual(["A", "B", "D"]);
});

test("a failed delete reveals the edit that landed while its card was hidden", async () => {
  const { client, visible, replies } = setup();
  const data = { ...row("A"), loadout: { ...row("A").loadout, name: "Renamed" } };
  const saving = saveEdit(client, { id: "A", data });
  expect(visible()[0]).toBe("Renamed");
  const deleting = deleteLoadouts(client, "A");
  await vi.waitFor(() => expect(replies).toHaveLength(1));
  replies[0](Response.json({ loadout: data }));
  await saving;
  expect(visible()).toEqual(["B", "C", "D"]);
  await vi.waitFor(() => expect(replies).toHaveLength(2));
  replies[1](Response.json({ error: "Failed" }, { status: 500 }));
  await expect(deleting).rejects.toThrow("Failed");
  expect(visible()).toEqual(["Renamed", "B", "C", "D"]);
});
