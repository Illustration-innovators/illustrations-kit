/* The sample contract 2 product's cv inputs: the request checked and the
   inputs of each run (as a product's cv-inputs.ts; "cv" is contract values,
   what is sent to the contract values calc). */

import type { Context2, PrepareResult2, RequestProblem } from "@illustrata/illustrations-kit/types";

export const REQUEST_FIELDS = ["Premium", "Years"] as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function prepare(request: unknown, _context: Context2): PrepareResult2 {
  const problems: RequestProblem[] = [];
  const r = isObject(request) ? request : {};
  if (!isObject(request)) problems.push({ field: "$", message: "must be an object" });
  const premium = r.Premium;
  const years = r.Years;
  if (typeof premium !== "number" || !Number.isFinite(premium) || premium <= 0) problems.push({ field: "Premium", message: "must be a number above 0" });
  if (typeof years !== "number" || !Number.isInteger(years) || years < 1 || years > 10) problems.push({ field: "Years", message: "must be a whole number from 1 to 10" });
  for (const k of Object.keys(r)) if (!(REQUEST_FIELDS as readonly string[]).includes(k)) problems.push({ field: k, message: "is not a field of this request" });
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    runs: {
      current: { inputs: { Premium: premium, Years: years, Scenario: 1 } },
      guaranteed: { inputs: { Premium: premium, Years: years, Scenario: 0 } },
      rates: { inputs: { Years: years } },
    },
  };
}
