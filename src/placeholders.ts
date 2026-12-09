/* Placeholder answers for design mode (docs/FORMAT.md, "Design mode").

   Design mode runs a product's real prepare and shape on a saved case's
   captured answers with every number blanked to 0, except the columns the
   product's review.ts keeps (years, ages, segment names) and the values its
   `set` rules put back so that the pages branch as they do for a real
   answer. The portal implements the same algorithm, and both are
   tested against the same vectors (tests/design-review-vectors.json, a
   byte-identical copy of the portal's file), so they must stay identical:
   change one only with the other, and the portal first.

   Build-time and portal code only: never bundled into logic.mjs. */

import type { Answer, Context } from "./types.ts";
import { DESIGN_WORKBOOK_VERSION, SAMPLE_WORKBOOK_VERSION } from "./design.ts";

export type Scalar = string | number | boolean | null;

export type Condition =
  | { field: string; equals: Scalar }
  | { field: string; notEquals: Scalar }
  | { field: string; in: Scalar[] }
  | { all: Condition[] }
  | { any: Condition[] };

export interface SetRule {
  /** Evaluated against the full request. */
  when?: Condition;
  /** Runtime contract 2 only: the run; absent means every run. */
  run?: string;
  output: string;
  /** Table outputs: the rows whose keys equal all of these. */
  match?: Record<string, Scalar>;
  /** Table outputs: the key to set. */
  column?: string;
  value: Scalar;
}

export interface PlaceholderRules {
  /** Output name to the keys left as captured; ["*"] keeps the whole output. */
  keepColumns: Record<string, string[]>;
  set: SetRule[];
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** The request's value of a field: a missing field is undefined, which
 *  equals nothing (so `notEquals` holds for it). */
const fieldOf = (request: unknown, field: string): unknown =>
  isPlainObject(request) && Object.hasOwn(request, field) ? request[field] : undefined;

/** Whether a condition holds for a request, by strict equality. */
export function conditionMatches(condition: Condition, request: unknown): boolean {
  if ("all" in condition) return condition.all.every((c) => conditionMatches(c, request));
  if ("any" in condition) return condition.any.some((c) => conditionMatches(c, request));
  const value = fieldOf(request, condition.field);
  if ("equals" in condition) return value === condition.equals;
  if ("notEquals" in condition) return value !== condition.notEquals;
  if ("in" in condition) return condition.in.some((v) => v === value);
  return false;
}

/** blank(v, keep): numbers to 0, arrays and plain objects walked,
 *  keys in `keep` left unchanged, everything else unchanged. `to` is for
 *  the kit's build trace only (src/release.ts, designTraceProblems); the
 *  contract's value, and the portal's, is 0. */
function blankValue(v: unknown, keep: readonly string[], to: number): unknown {
  if (typeof v === "number") return to;
  if (Array.isArray(v)) return v.map((x) => blankValue(x, keep, to));
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = keep.includes(k) ? x : blankValue(x, keep, to);
    return out;
  }
  return v;
}

/** The placeholder outputs. `runName` is null for runtime contract 1,
 *  where a rule with `run` never applies. `blankTo` is the kit's build
 *  trace only (left out, 0, as the contract says). Throws "placeholder: ..." when a
 *  rule names an output that is absent or a table row that does not
 *  exist. */
export function placeholderOutputs(outputs: Record<string, unknown>, rules: PlaceholderRules, request: unknown, runName: string | null, blankTo = 0): Record<string, unknown> {
  const out = JSON.parse(JSON.stringify(outputs)) as Record<string, unknown>;
  for (const name of Object.keys(out)) {
    const keep = Object.hasOwn(rules.keepColumns, name) ? rules.keepColumns[name]! : [];
    if (keep.includes("*")) continue;
    out[name] = blankValue(out[name], keep, blankTo);
  }
  return applySetRules(out, rules, request, runName);
}

/** Sample mode's outputs (docs/WORKBENCH.md, "Sample values"): the saved
 *  case's captured outputs, unblanked, with the `set` rules applied, so
 *  the pages branch for the request as in design mode. Throws as
 *  placeholderOutputs does. */
export function sampleOutputs(outputs: Record<string, unknown>, rules: PlaceholderRules, request: unknown, runName: string | null): Record<string, unknown> {
  return applySetRules(JSON.parse(JSON.stringify(outputs)) as Record<string, unknown>, rules, request, runName);
}

/** Applies the `set` rules to a copy of the outputs, in place. */
function applySetRules(out: Record<string, unknown>, rules: PlaceholderRules, request: unknown, runName: string | null): Record<string, unknown> {
  for (const rule of rules.set) {
    if (rule.when !== undefined && !conditionMatches(rule.when, request)) continue;
    if (rule.run !== undefined && rule.run !== runName) continue;
    if (!Object.hasOwn(out, rule.output)) throw new Error(`placeholder: no output ${rule.output}`);
    const target = out[rule.output];
    if (Array.isArray(target)) {
      const match = rule.match ?? {};
      const rows = target.filter((row): row is Record<string, unknown> => isPlainObject(row) && Object.entries(match).every(([k, v]) => row[k] === v));
      if (rows.length === 0) throw new Error(`placeholder: no row of ${rule.output} matches`);
      if (rule.column === undefined) throw new Error(`placeholder: column required for table ${rule.output}`);
      for (const row of rows) row[rule.column] = rule.value;
    } else {
      if (rule.match !== undefined || rule.column !== undefined) throw new Error(`placeholder: ${rule.output} is not a table; match and column are only for table outputs`);
      out[rule.output] = rule.value;
    }
  }
  return out;
}

/** The base case for a request: the first `bases` entry whose condition
 *  matches, else defaultCase. */
export function caseFor(review: { bases: { when: Condition; case: string }[]; defaultCase: string }, request: unknown): string {
  for (const b of review.bases) if (conditionMatches(b.when, request)) return b.case;
  return review.defaultCase;
}

/** Design-mode input for runtime contract 1: the placeholder outputs and
 *  the context shape gets (workbook version "design"). */
export function designOutputs1(outputs: Record<string, unknown>, rules: PlaceholderRules, request: unknown, preparedOn: string, blankTo = 0): { outputs: Record<string, unknown>; context: Context } {
  return { outputs: placeholderOutputs(outputs, rules, request, null, blankTo), context: { preparedOn, workbookVersion: DESIGN_WORKBOOK_VERSION } };
}

/** Sample-mode input for runtime contract 1: sampleOutputs and the
 *  workbook version "sample". */
export function sampleOutputs1(outputs: Record<string, unknown>, rules: PlaceholderRules, request: unknown, preparedOn: string): { outputs: Record<string, unknown>; context: Context } {
  return { outputs: sampleOutputs(outputs, rules, request, null), context: { preparedOn, workbookVersion: SAMPLE_WORKBOOK_VERSION } };
}

/** Sample-mode answers for runtime contract 2: each run's sampleOutputs,
 *  with workbook version "sample". */
export function sampleAnswers2(answers: Record<string, { outputs: Record<string, unknown> }>, runOrder: readonly string[], rules: PlaceholderRules, request: unknown): Record<string, Answer> {
  const out: Record<string, Answer> = {};
  for (const run of runOrder) {
    const a = answers[run];
    if (!a) throw new Error(`placeholder: the base case has no answer for run ${run}`);
    out[run] = { outputs: sampleOutputs(a.outputs, rules, request, run), workbookVersion: SAMPLE_WORKBOOK_VERSION };
  }
  return out;
}

/** Design-mode answers for runtime contract 2, in the given run order:
 *  each run's placeholder outputs, with workbook version "design". */
export function designAnswers2(
  answers: Record<string, { outputs: Record<string, unknown> }>,
  runOrder: readonly string[],
  rules: PlaceholderRules,
  request: unknown,
  blankTo = 0,
): Record<string, Answer> {
  const out: Record<string, Answer> = {};
  for (const run of runOrder) {
    const a = answers[run];
    if (!a) throw new Error(`placeholder: the base case has no answer for run ${run}`);
    out[run] = { outputs: placeholderOutputs(a.outputs, rules, request, run, blankTo), workbookVersion: DESIGN_WORKBOOK_VERSION };
  }
  return out;
}
