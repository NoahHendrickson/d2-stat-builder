import { beforeEach, expect, test, vi } from "vitest";
import { memoryStorage } from "@/lib/test/memory-storage";
import { getSetting, resetSyncedSettingsForTests, setSetting } from "../settings/synced-settings";
import { moveLink } from "./use-links";

const link = (id: string) => ({ id, name: id, url: `https://${id}.com/` });
const order = () => getSetting("links").map((l) => l.id).join("");

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  resetSyncedSettingsForTests();
  setSetting("links", ["a", "b", "c", "d"].map(link));
  return () => vi.unstubAllGlobals();
});

test("a moved link lands at its new spot and the rest shift, also after a reload", () => {
  moveLink("a", 2);
  expect(order()).toBe("bcad");
  moveLink("d", 0);
  resetSyncedSettingsForTests();
  expect(order()).toBe("dbca");
});

test("moving past either end, or a link that's gone, saves nothing", () => {
  const before = getSetting("links");
  moveLink("a", -1);
  moveLink("d", 4);
  moveLink("gone", 1);
  expect(getSetting("links")).toBe(before);
});
