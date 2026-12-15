import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { SavedLoadout } from "./types";
import { createWithPreview, deleteLoadouts, LOADOUTS_QUERY_KEY, loadoutNames, projectLoadouts, saveEdit, withLoadoutToast } from "./use-loadouts";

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
  const visible = () =>
    projectLoadouts(client.getQueryData<SavedLoadout[]>(LOADOUTS_QUERY_KEY)!).map((l) => l.loadout.name);
  const committedCopies = () =>
    client.getQueryData<SavedLoadout[]>(copies)!.map((l) => l.loadout.name);
  const replies: ((res: Response) => void)[] = [];
  const fetch = vi.fn(() => new Promise<Response>((resolve) => replies.push(resolve)));
  vi.stubGlobal("fetch", fetch);
  return { client, visible, committedCopies, replies, fetch };
}
afterEach(() => {
  vi.unstubAllGlobals();
  error.mockClear();
});

test("rapid deletes hide both rows before either reply, then restore only the failure and toast", async () => {
  const { client, visible, committedCopies, replies, fetch } = setup();
  const first = withLoadoutToast("Deleting", () => deleteLoadouts(client, "B"), () => "Deleted");
  const second = deleteLoadouts(client, "A");
  expect(visible()).toEqual(["C", "D"]);
  expect(committedCopies()).toEqual(["A", "B", "C", "D", "private"]);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  replies[1](Response.json({ ok: true }));
  await second;
  expect(visible()).toEqual(["C", "D"]);
  replies[0](Response.json({ error: "Storage unavailable" }, { status: 500 }));
  expect(await first).toBe(false);
  expect(error).toHaveBeenCalledWith("Storage unavailable");
  expect(visible()).toEqual(["B", "C", "D"]);
  expect(committedCopies()).toEqual(["B", "C", "D", "private"]);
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
  const { client, visible, committedCopies, replies } = setup();
  const data = { ...row("A"), loadout: { ...row("A").loadout, name: "Renamed" } };
  const saving = saveEdit(client, { id: "A", data });
  expect(visible()[0]).toBe("Renamed");
  expect(committedCopies()[0]).toBe("A");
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

test("a duplicate reserves names through pending creates and a failed delete", async () => {
  const { client, replies } = setup();
  const removing = deleteLoadouts(client, "A");
  const creating = createWithPreview(async () => row("A (copy)"), row("A (copy)"));
  expect(loadoutNames(client)).toEqual(expect.arrayContaining(["A", "A (copy)"]));
  await creating;
  await vi.waitFor(() => expect(replies).toHaveLength(1));
  replies[0](Response.json({ error: "Failed" }, { status: 500 }));
  await expect(removing).rejects.toThrow("Failed");
  expect(loadoutNames(client)).not.toContain("A (copy)");
});

test("an interrupted active sync resumes and picks up changes from another device", async () => {
  const { client, visible, replies } = setup();
  const fetchRows = vi.fn<() => Promise<SavedLoadout[]>>()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce([row("B"), row("Other device")]);
  const observer = new QueryObserver(client, { queryKey: LOADOUTS_QUERY_KEY, queryFn: fetchRows });
  const unsubscribe = observer.subscribe(() => {});
  try {
    const removing = deleteLoadouts(client, "A");
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    replies[0](Response.json({ ok: true }));
    await removing;
    await vi.waitFor(() => expect(visible()).toEqual(["B", "Other device"]));
    expect(fetchRows).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
  }
});
