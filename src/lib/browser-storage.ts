/**
 * Best-effort access to `localStorage`: returns undefined on the server, in
 * private/blocked storage modes, or in tests without a window global.
 */
export function browserStorage(): Storage | undefined {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage;
  } catch {
    return undefined;
  }
}
