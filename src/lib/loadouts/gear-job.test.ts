import { beforeEach, expect, test, vi } from "vitest";

const info = vi.fn();
vi.mock("@/lib/toast", () => ({ toast: { info: (...args: unknown[]) => info(...args) } }));

const { runGearJob } = await import("./gear-job");
type Job = Parameters<typeof runGearJob>[0];

const move: Job = { kind: "move", target: { kind: "set", setId: "s" } };
const setRun: Job = { kind: "set-run", setId: "s", setName: "Raid", position: 0, total: 1, slots: [], stopping: false };

/** Whether `second` gets to run while `first` is going. */
async function overlaps(first: Job, second: Job) {
  let finish = () => {};
  const running = runGearJob(first, () => new Promise<void>((resolve) => (finish = resolve)));
  const ran = await runGearJob(second, async () => true);
  finish();
  await running;
  return ran === true;
}

beforeEach(() => info.mockReset());

test("gear jobs keep each other out, whichever starts first", async () => {
  const jobs: Job[] = [{ kind: "items" }, { kind: "equip" }, { kind: "piece" }, move, setRun];
  for (const first of jobs) {
    for (const second of jobs) {
      const bothPieces = (first.kind === "piece" || first.kind === "items") && second.kind === first.kind;
      expect([first.kind, second.kind, await overlaps(first, second)]).toEqual([first.kind, second.kind, bothPieces]);
    }
  }
});

test("a refused job says what to wait for", async () => {
  await overlaps(setRun, move);
  expect(info).toHaveBeenCalledWith("Wait for the activity set to finish");
});

test("a job that throws lets go", async () => {
  await expect(runGearJob(move, () => Promise.reject(new Error("no")))).rejects.toThrow("no");
  expect(await runGearJob({ kind: "equip" }, async () => true)).toBe(true);
});
