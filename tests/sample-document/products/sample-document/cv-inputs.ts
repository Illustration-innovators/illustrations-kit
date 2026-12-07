/* The sample's request, checked, and the workbook inputs for it. */

import type { Context, PrepareResult, RequestProblem } from "@illustrata/illustrations-kit/types";

export const REQUEST_FIELDS = ["Premium", "IssueAge", "OwnerType", "OwnerName", "JointName"] as const;
export const WORKBOOK_INPUTS = ["Premium", "IssueAge"] as const;
export const OWNER_TYPES = ["Individual", "Joint"] as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isName = (v: unknown) => typeof v === "string" && v.trim().length > 0;

export function prepare(request: unknown, _context: Context): PrepareResult {
  const problems: RequestProblem[] = [];
  const r = isObject(request) ? request : {};
  if (typeof r.Premium !== "number" || !(r.Premium > 0)) problems.push({ field: "Premium", message: "must be a number above 0" });
  if (typeof r.IssueAge !== "number" || !Number.isInteger(r.IssueAge) || r.IssueAge < 0 || r.IssueAge > 98) problems.push({ field: "IssueAge", message: "must be a whole number from 0 to 98" });
  if (!(OWNER_TYPES as readonly unknown[]).includes(r.OwnerType)) problems.push({ field: "OwnerType", message: "must be Individual or Joint" });
  if (!isName(r.OwnerName)) problems.push({ field: "OwnerName", message: "is required" });
  if (r.OwnerType === "Joint" && !isName(r.JointName)) problems.push({ field: "JointName", message: "is required for joint owners" });
  if (problems.length) return { ok: false, problems };
  return { ok: true, inputs: { Premium: r.Premium, IssueAge: r.IssueAge } };
}
