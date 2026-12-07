/**
 * Non-blocking + awaited cancel watcher for an in-flight loadout apply.
 *
 * `shouldStop()` kicks off a background poll at most once per `intervalMs` and returns the
 * cached flag immediately so Bungie calls never block on cache/DB RTT. `confirm()` awaits
 * any in-flight poll and performs one synchronous check when not yet cancelled, used right
 * before destructive or state-changing boundaries (`EquipItems`, `SnapshotLoadout`).
 */
export function watchApplyCancel(
  check: (() => Promise<boolean>) | undefined,
  intervalMs = 1000,
) {
  if (!check) {
    const never = async () => false;
    return { shouldStop: never, confirm: never };
  }
  let cancelled = false;
  let lastCheck = 0;
  let inFlight: Promise<void> | undefined;

  const startPoll = () => {
    if (cancelled || inFlight) return;
    lastCheck = Date.now();
    inFlight = check()
      .then((hit) => {
        if (hit) cancelled = true;
      })
      .catch(() => {})
      .finally(() => {
        inFlight = undefined;
      });
  };

  startPoll();

  const shouldStop = async (): Promise<boolean> => {
    if (cancelled) return true;
    if (Date.now() - lastCheck >= intervalMs) startPoll();
    return cancelled;
  };

  const confirm = async (): Promise<boolean> => {
    if (cancelled) return true;
    if (inFlight) await inFlight;
    if (cancelled) return true;
    try {
      if (await check()) cancelled = true;
    } catch {
      // Treat a transient cancel-store read error as not cancelled.
    }
    return cancelled;
  };

  return { shouldStop, confirm };
}
