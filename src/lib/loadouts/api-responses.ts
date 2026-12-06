import { NextResponse } from "next/server";
import { LoggedStorageError, logStorageError } from "../read-cache";

/**
 * Shared responses for the Neon-backed routes (route files may only export handlers).
 * `what` names the storage in the message and the server log; it defaults to loadouts.
 */

export function notConfigured(what = "Loadout") {
  return NextResponse.json(
    {
      error: `${what} storage isn't configured — set DATABASE_URL (see .env.example)`,
      configured: false,
    },
    { status: 503 },
  );
}

export function storageError(err: unknown, what = "Loadout") {
  if (!(err instanceof LoggedStorageError)) logStorageError(err, what);
  return NextResponse.json({ error: `${what} storage failed — try again` }, { status: 502 });
}

export { isLoadoutId } from "./types";
