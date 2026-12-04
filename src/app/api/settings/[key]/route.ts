import { after, NextResponse } from "next/server";
import { readUser } from "@/lib/bungie/session";
import { isSettingKey, MAX_SETTING_BODY_LENGTH, parseSettingValue } from "@/lib/settings/keys";
import { getServerSettingsStore } from "@/lib/settings/neon-store";
import { notConfigured, storageError } from "@/lib/loadouts/api-responses";
import { rejectCrossSite } from "@/lib/http/same-origin";
import { referencedLoadoutIds, type ActivitySet } from "@/lib/loadouts/activity-sets";
import { getServerLoadoutStore } from "@/lib/loadouts/neon-store";

type Ctx = { params: Promise<{ key: string }> };

/** Replace one synced setting. Body: `{ value }`. Answers `{ value, updatedAt }`. */
export async function PUT(request: Request, { params }: Ctx) {
  const refused = rejectCrossSite(request);
  if (refused) return refused;
  const user = await readUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const store = getServerSettingsStore();
  if (!store) return notConfigured();

  const { key } = await params;
  if (!isSettingKey(key)) {
    return NextResponse.json({ error: "Unknown setting" }, { status: 404 });
  }
  const text = await request.text().catch(() => "");
  // Settings are small lists; anything bigger is not something this app wrote.
  if (text.length > MAX_SETTING_BODY_LENGTH) {
    return NextResponse.json({ error: "Setting too large" }, { status: 413 });
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const value =
    body && typeof body === "object"
      ? parseSettingValue(key, (body as { value?: unknown }).value)
      : null;
  if (!value) return NextResponse.json({ error: "Invalid setting" }, { status: 400 });

  try {
    const stored = await store.put(user.membershipId, key, value);
    if (key === "activitySets") {
      // The account's list has changed, so its private copies follow it after the response
      // lands. A failure here doesn't fail the save; the next sync tries again.
      const loadoutStore = getServerLoadoutStore();
      if (loadoutStore) {
        const referenced = referencedLoadoutIds(value as ActivitySet[]);
        after(() =>
          loadoutStore
            .reconcileSetCopies(user.membershipId, referenced)
            .catch((err: unknown) => console.error("Reconciling activity set copies failed", err)),
        );
      }
    }
    return NextResponse.json(stored);
  } catch (err) {
    return storageError(err, "Settings");
  }
}
