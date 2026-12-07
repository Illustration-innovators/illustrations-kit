/* Small helpers for reading parsed JSON, shared by the kit's build-time
   files. Not mapping code: no product imports it, and nothing under it is
   bundled into logic.mjs. */

/** True for a JSON object: not null and not an array. */
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
