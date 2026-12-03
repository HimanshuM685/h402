import { createHash } from "node:crypto";

// Canonical JSON: sorted keys, no whitespace. Used for metadataHash, eventId, purchaseId.
export const canonical = (v: unknown): string =>
  v === null || typeof v !== "object"
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(canonical).join(",")}]`
      : `{${Object.keys(v).sort().filter(k => (v as any)[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(",")}}`;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
