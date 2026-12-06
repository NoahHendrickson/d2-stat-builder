/** Bungie instance / character ids: decimal int64s serialized as strings. */
export const isBungieId = (v: unknown): v is string =>
  typeof v === "string" && /^\d{1,20}$/.test(v);

/** Unsigned 32-bit integer (manifest item / plug / identifier hashes). */
export const isUint32 = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xffffffff;
