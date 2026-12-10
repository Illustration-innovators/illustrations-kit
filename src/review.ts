/* The PDF design review's file: a product's optional review.ts, written
   into the release as review.json (docs/FORMAT.md, "review.json").

   review.ts exports one value, `review` (ReviewFileV1): which request
   fields the review tool shows, in which sections and with which controls,
   the saved case each request starts from (`bases`), and the placeholder
   rules design mode applies to that case's answers (src/placeholders.ts).
   The admin builds its form from it and the backend its design renders.

   Like response.ts it is data read at build time: it is never bundled into
   logic.mjs, and the build refuses a logic.mjs that reaches it
   (src/release.ts, bundleLogic). It is listed in the release's files like
   contract.json, so it is part of the release ID; a release without it
   cannot be opened in the tool.

   The build checks it (reviewProblems): every field is a property of the
   operation's request schema; controls are from the fixed set; sections
   and groups referenced exist; every case is a saved case shipped in the
   release; conditions are well formed; placeholder rules name declared
   outputs (and runs, for runtime contract 2); the size limits
   (REVIEW_LIMITS). It then checks keepColumns against the saved cases and
   runs design mode on every saved case, on its own and on its base
   case's answers (src/release.ts, keepColumnProblems and
   designModelsFor) and, from the command line, prints each
   (src/design-check.ts). docs/WORKBENCH.md has the checklist. */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { conditionMatches, type Condition, type PlaceholderRules, type Scalar } from "./placeholders.ts";
import { traceProblems, type TraceRule } from "./trace.ts";

export type { Condition, Scalar, PlaceholderRules, SetRule } from "./placeholders.ts";
export type { TraceRule } from "./trace.ts";

/** The product file that holds the review definition. */
export const REVIEW_FILE = "review.ts";
/** The release file it is written to. */
export const REVIEW_JSON = "review.json";

/** The controls the portal's review form supports. A new kind is an
 *  engine-level change (the admin must know it first). */
export const REVIEW_CONTROLS = ["select", "number", "toggle", "date", "text"] as const;
export type ReviewControl = (typeof REVIEW_CONTROLS)[number];

export interface ReviewSection {
  /** [a-z][a-z0-9-]*, unique. */
  id: string;
  label: string;
  description?: string;
  showWhen?: Condition;
}

export interface ReviewInput {
  /** A property of the operation's request schema in contract.json. */
  field: string;
  /** A section id. */
  section: string;
  control: ReviewControl;
  /** Default: the schema's title, else the field name. */
  label?: string;
  /** Default: the schema's description. */
  help?: string;
  /** Default: the schema's enum, labelled by value. */
  options?: { value: Scalar; label: string }[];
  /** Number controls; default from the schema. */
  min?: number;
  max?: number;
  step?: number;
  /** Shown after the value: "%", "$", "years". */
  unit?: string;
  /** A group id. */
  group?: string;
  showWhen?: Condition;
  /** The value the review tool fills in when a change shows this input
   *  while it is empty (fillRevealedSamples). Not null; a select's sample is
   *  one of its options. */
  sample?: Scalar;
}

export interface ReviewGroup {
  id: string;
  label: string;
  /** The members are number inputs, applied only when they sum to `equals`. */
  rule: { kind: "sum"; equals: number };
}

/** review.json, version 1.
 *
 *  How it may change: reviewVersion is a major version. The
 *  portal's readers ignore keys they do not know within a version they
 *  read, and refuse a version they do not read ("review_version_unsupported":
 *  the release cannot be reviewed until the portal is updated). So:
 *  - a key that only changes how the form looks (help, labels, a sample)
 *    may be added as an optional key within version 1, once the portal
 *    knows it (an older portal ignores it);
 *  - anything that changes what a design render prints (bases, placeholder
 *    behaviour, conditions) needs a new reviewVersion, and a portal that
 *    reads it before the first release that uses it is published.
 *  The kit stays strict for authors: it refuses any key it does not know,
 *  so a new key is added here (and to reviewJson) first. */
export interface ReviewFileV1 {
  reviewVersion: 1;
  /** A document name in release.json documents. */
  document: string;
  /** An operation name, e.g. "illustrate". */
  operation: string;
  sections: ReviewSection[];
  /** In the order shown, within sections in `sections` order. */
  inputs: ReviewInput[];
  groups?: ReviewGroup[];
  /** First match wins. */
  bases: { when: Condition; case: string }[];
  /** Used when no `bases` entry matches. */
  defaultCase: string;
  placeholder: PlaceholderRules;
  /** The portal may offer "Show sample values" in design mode: shape runs
   *  on the saved case's numbers, unblanked, with the workbook version
   *  "sample" (src/design.ts, isSamplePreview). Set only when the
   *  product's shape handles sample mode and its pages print the sample
   *  mark (lib/review.typ design-mark). Within version 1: it changes no
   *  design render, and an older portal ignores it. */
  sampleValues?: true;
  /** The PDF trace map (src/trace.ts): which model values each labelled
   *  element prints, for the portal's PDF trace of a logged call. Within
   *  version 1: it changes no render, and an older portal ignores it. */
  trace?: TraceRule[];
}

/** What review.ts exports. */
export type Review = ReviewFileV1;

/** The size limits review.json must keep. The portal's readers refuse a
 *  file that breaks one, so the kit refuses it first; the kit is stricter
 *  elsewhere (unknown keys, references, text with a space at either end). */
export const REVIEW_LIMITS = {
  /** Section and group ids. */
  idPattern: /^[a-z][a-z0-9-]*$/,
  idMax: 100,
  /** Request field names, output names, columns and keys. */
  fieldMax: 200,
  /** Section, group, input and option labels. */
  labelMax: 200,
  unitMax: 40,
  /** Descriptions and help. */
  textMax: 2000,
  /** Document, operation and run names. */
  nameMax: 100,
  /** Every list, and every object used as a table (keepColumns, match). */
  listMax: 1000,
  /** Levels of all/any, the top condition included. */
  conditionDepth: 8,
  /** Saved case names (bases[].case, defaultCase). */
  casePattern: /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/,
} as const;
const L = REVIEW_LIMITS;
const ID = L.idPattern;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

const isScalar = (v: unknown): v is Scalar =>
  v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));

/** Reads `review` from products/<key>/review.ts; null when the product has
 *  no review.ts. Refuses any other export. */
export async function loadReviewExport(productDir: string): Promise<unknown | null> {
  const file = join(productDir, REVIEW_FILE);
  if (!existsSync(file)) return null;
  const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  const others = Object.keys(mod).filter((n) => n !== "review").sort();
  if (others.length) throw new Error(`${REVIEW_FILE} must export only review; it also exports ${others.join(", ")}`);
  if (!Object.hasOwn(mod, "review")) throw new Error(`${REVIEW_FILE} must export review`);
  return mod.review;
}

/** What a review definition is checked against: taken from the product at
 *  build time, or from a built release folder (src/release.ts,
 *  verifyReleaseDir). */
export interface ReviewTarget {
  /** Declared document names. */
  documents: readonly string[];
  /** Operation name to its request schema's properties and the outputs its
   *  placeholder rules may name; `runs` for runtime contract 2, else null. */
  operations: Record<string, { requestProperties: Record<string, unknown>; outputs: readonly string[]; runs: readonly string[] | null }>;
  /** The saved cases shipped in the release. */
  cases: readonly string[];
}

/** Problems with an object's keys: unknown keys and missing required ones. */
function keyProblems(where: string, v: Record<string, unknown>, required: readonly string[], optional: readonly string[]): string[] {
  const out: string[] = [];
  for (const k of required) if (!Object.hasOwn(v, k)) out.push(`${where}: missing ${k}`);
  for (const k of Object.keys(v)) if (!required.includes(k) && !optional.includes(k)) out.push(`${where}: unknown key ${JSON.stringify(k)}`);
  return out;
}

const textProblem = (where: string, v: unknown, optional = false, max: number = L.labelMax): string[] => {
  if (optional && v === undefined) return [];
  if (!(typeof v === "string" && v.trim().length > 0 && v === v.trim())) return [`${where} must be text, not empty, with no space at either end`];
  return v.length > max ? [`${where} must be at most ${max} characters`] : [];
};

/** A name's length (a field, output, column or run). */
const lengthProblem = (where: string, v: unknown, max: number): string[] => (typeof v === "string" && v.length > max ? [`${where} must be at most ${max} characters`] : []);

/** A request field name: 1 to fieldMax characters. */
const fieldProblem = (where: string, v: unknown): string[] => (v === "" ? [`${where} must not be empty`] : lengthProblem(where, v, L.fieldMax));

/** A list's or table's size. */
const sizeProblem = (where: string, v: unknown): string[] => {
  const n = Array.isArray(v) ? v.length : isPlainObject(v) ? Object.keys(v).length : 0;
  return n > L.listMax ? [`${where} must have at most ${L.listMax} entries`] : [];
};

/** An id: the pattern and its length. */
const idProblem = (where: string, v: unknown): string[] =>
  typeof v === "string" && ID.test(v) && v.length <= L.idMax ? [] : [`${where} must match ${ID.source} and be at most ${L.idMax} characters`];

/** Problems with a condition: well formed, and every field a request
 *  property. */
export function conditionProblems(where: string, c: unknown, properties: Record<string, unknown>, depth = 0): string[] {
  if (depth > L.conditionDepth) return [`${where} is nested more than ${L.conditionDepth} levels`];
  if (!isPlainObject(c)) return [`${where} must be a condition object`];
  const keys = Object.keys(c).sort().join(",");
  if (keys === "all" || keys === "any") {
    const list = (c as Record<string, unknown>)[keys];
    if (!Array.isArray(list) || list.length === 0) return [`${where}.${keys} must be a list of at least one condition`];
    return [...sizeProblem(`${where}.${keys}`, list), ...list.flatMap((x, i) => conditionProblems(`${where}.${keys}[${i}]`, x, properties, depth + 1))];
  }
  const out: string[] = [];
  if (keys !== "equals,field" && keys !== "field,notEquals" && keys !== "field,in") {
    return [`${where} must be { field, equals }, { field, notEquals }, { field, in }, { all } or { any } (has ${keys || "no keys"})`];
  }
  const field = c.field;
  if (typeof field !== "string" || !Object.hasOwn(properties, field)) out.push(`${where}: field ${JSON.stringify(field)} is not a property of the request schema`);
  out.push(...fieldProblem(`${where}.field`, field));
  if (Object.hasOwn(c, "in")) {
    if (!Array.isArray(c.in) || c.in.length === 0 || !c.in.every(isScalar)) out.push(`${where}.in must be a list of at least one text, number, boolean or null`);
    else out.push(...sizeProblem(`${where}.in`, c.in));
  } else {
    const v = Object.hasOwn(c, "equals") ? c.equals : c.notEquals;
    if (!isScalar(v)) out.push(`${where}: the value must be text, a number, a boolean or null`);
  }
  return out;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Problems with an input's sample: it must suit the control (an option of
 *  a select, a number within min and max, a boolean, a yyyy-mm-dd date, or
 *  text) and is never null. */
function sampleProblems(where: string, input: Record<string, unknown>, schema: Record<string, unknown>): string[] {
  const v = input.sample;
  const at = `${where}.sample`;
  if (!isScalar(v) || v === null) return [`${at} must be text, a number or a boolean (not null)`];
  switch (input.control) {
    case "select": {
      const options = Array.isArray(input.options) ? input.options.map((o) => (isPlainObject(o) ? o.value : undefined)) : Array.isArray(schema.enum) ? schema.enum : [];
      return options.some((o) => o === v) ? [] : [`${at} ${JSON.stringify(v)} is not one of the select's options`];
    }
    case "number": {
      if (typeof v !== "number") return [`${at} must be a number`];
      const out: string[] = [];
      if (typeof input.min === "number" && v < input.min) out.push(`${at} is below min`);
      if (typeof input.max === "number" && v > input.max) out.push(`${at} is above max`);
      return out;
    }
    case "toggle":
      return typeof v === "boolean" ? [] : [`${at} must be true or false`];
    case "date":
      return typeof v === "string" && DATE.test(v) ? [] : [`${at} must be a date as yyyy-mm-dd`];
    default:
      return typeof v === "string" && v.trim().length > 0 ? [] : [`${at} must be text, not empty`];
  }
}

/** Whether an input is shown for a request: its section's and its own
 *  showWhen both hold (a missing showWhen holds). */
export function inputShown(review: ReviewFileV1, input: ReviewInput, request: Record<string, unknown>): boolean {
  const section = review.sections.find((s) => s.id === input.section);
  return (!section?.showWhen || conditionMatches(section.showWhen, request)) && (!input.showWhen || conditionMatches(input.showWhen, request));
}

const isEmptyValue = (v: unknown) => v === undefined || v === null || v === "";

/** The review tool's sample fill: after a change
 *  from `before` to `after`, every input shown for `after` but not for
 *  `before`, whose value is empty (missing, null or ""), and that has a
 *  sample, takes its sample. Repeats while a filled sample shows more
 *  inputs. Returns the new request and the fields filled. The portal
 *  implements the same rule; the shared vectors
 *  (tests/design-review-vectors.json) hold both to it. */
export function fillRevealedSamples(review: ReviewFileV1, before: Record<string, unknown>, after: Record<string, unknown>): { request: Record<string, unknown>; filled: string[] } {
  const shownBefore = new Set(review.inputs.filter((i) => inputShown(review, i, before)).map((i) => i.field));
  const request = { ...after };
  const filled: string[] = [];
  for (let pass = 0; pass < 5; pass++) {
    let changed = false;
    for (const input of review.inputs) {
      if (input.sample === undefined || shownBefore.has(input.field) || filled.includes(input.field)) continue;
      if (!inputShown(review, input, request) || !isEmptyValue(request[input.field])) continue;
      request[input.field] = input.sample;
      filled.push(input.field);
      changed = true;
    }
    if (!changed) break;
  }
  return { request, filled };
}

/** Every problem with a review definition, against its target. Empty when
 *  it can be written as review.json. */
export function reviewProblems(review: unknown, target: ReviewTarget): string[] {
  if (!isPlainObject(review)) return ["review must be an object"];
  const out = keyProblems("review", review, ["reviewVersion", "document", "operation", "sections", "inputs", "bases", "defaultCase", "placeholder"], ["groups", "sampleValues", "trace"]);
  if (review.reviewVersion !== 1) out.push("review.reviewVersion must be 1");
  if (Object.hasOwn(review, "sampleValues") && review.sampleValues !== true) out.push("review.sampleValues must be true when present");
  if (Object.hasOwn(review, "trace")) out.push(...traceProblems(review.trace));
  out.push(...lengthProblem("review.document", review.document, L.nameMax), ...lengthProblem("review.operation", review.operation, L.nameMax));
  if (typeof review.document !== "string" || !target.documents.includes(review.document)) {
    out.push(`review.document ${JSON.stringify(review.document)} is not a declared document (${target.documents.join(", ") || "none"})`);
  }
  const op = typeof review.operation === "string" && Object.hasOwn(target.operations, review.operation) ? target.operations[review.operation]! : null;
  if (!op) out.push(`review.operation ${JSON.stringify(review.operation)} is not a declared operation (${Object.keys(target.operations).join(", ")})`);
  const properties = op?.requestProperties ?? {};

  // Sections.
  const sectionIds = new Set<string>();
  if (!Array.isArray(review.sections) || review.sections.length === 0) out.push("review.sections must be a list of at least one section");
  else {
    out.push(...sizeProblem("review.sections", review.sections));
    review.sections.forEach((s, i) => {
      const where = `review.sections[${i}]`;
      if (!isPlainObject(s)) return out.push(`${where} must be an object`);
      out.push(...keyProblems(where, s, ["id", "label"], ["description", "showWhen"]));
      const idProblems = idProblem(`${where}.id`, s.id);
      if (idProblems.length) out.push(...idProblems);
      else if (sectionIds.has(s.id as string)) out.push(`${where}.id ${String(s.id)} is used twice`);
      else sectionIds.add(s.id as string);
      out.push(...textProblem(`${where}.label`, s.label), ...textProblem(`${where}.description`, s.description, true, L.textMax));
      if (Object.hasOwn(s, "showWhen")) out.push(...conditionProblems(`${where}.showWhen`, s.showWhen, properties));
    });
  }

  // Groups.
  const groupIds = new Set<string>();
  if (Object.hasOwn(review, "groups")) {
    if (!Array.isArray(review.groups)) out.push("review.groups must be a list");
    else {
      out.push(...sizeProblem("review.groups", review.groups));
      review.groups.forEach((g, i) => {
        const where = `review.groups[${i}]`;
        if (!isPlainObject(g)) return out.push(`${where} must be an object`);
        out.push(...keyProblems(where, g, ["id", "label", "rule"], []));
        const idProblems = idProblem(`${where}.id`, g.id);
        if (idProblems.length) out.push(...idProblems);
        else if (groupIds.has(g.id as string)) out.push(`${where}.id ${String(g.id)} is used twice`);
        else groupIds.add(g.id as string);
        out.push(...textProblem(`${where}.label`, g.label));
        const rule = g.rule;
        if (!isPlainObject(rule) || Object.keys(rule).sort().join(",") !== "equals,kind" || rule.kind !== "sum" || typeof rule.equals !== "number" || !Number.isFinite(rule.equals)) {
          out.push(`${where}.rule must be { kind: "sum", equals: <number> }`);
        }
      });
    }
  }

  // Inputs.
  const fields = new Set<string>();
  const groupMembers = new Map<string, number>();
  if (!Array.isArray(review.inputs) || review.inputs.length === 0) out.push("review.inputs must be a list of at least one input");
  else {
    out.push(...sizeProblem("review.inputs", review.inputs));
    review.inputs.forEach((input, i) => {
      const where = `review.inputs[${i}]`;
      if (!isPlainObject(input)) return out.push(`${where} must be an object`);
      out.push(...keyProblems(where, input, ["field", "section", "control"], ["label", "help", "options", "min", "max", "step", "unit", "group", "showWhen", "sample"]));
      const field = input.field;
      out.push(...fieldProblem(`${where}.field`, field));
      if (typeof field !== "string" || !Object.hasOwn(properties, field)) out.push(`${where}: field ${JSON.stringify(field)} is not a property of the operation's request schema`);
      else if (fields.has(field)) out.push(`${where}: field ${field} is shown twice`);
      else fields.add(field);
      if (typeof input.section !== "string" || !sectionIds.has(input.section)) out.push(`${where}: section ${JSON.stringify(input.section)} is not declared in review.sections`);
      if (!(REVIEW_CONTROLS as readonly unknown[]).includes(input.control)) out.push(`${where}: control ${JSON.stringify(input.control)} must be one of ${REVIEW_CONTROLS.join(", ")}`);
      out.push(...textProblem(`${where}.label`, input.label, true), ...textProblem(`${where}.help`, input.help, true, L.textMax), ...textProblem(`${where}.unit`, input.unit, true, L.unitMax));
      for (const k of ["min", "max", "step"] as const) {
        if (!Object.hasOwn(input, k)) continue;
        if (input.control !== "number") out.push(`${where}.${k} is only for number controls`);
        if (typeof input[k] !== "number" || !Number.isFinite(input[k])) out.push(`${where}.${k} must be a number`);
      }
      if (typeof input.step === "number" && !(input.step > 0)) out.push(`${where}.step must be above 0`);
      if (typeof input.min === "number" && typeof input.max === "number" && input.min > input.max) out.push(`${where}: min is above max`);
      const schema = typeof field === "string" && isPlainObject(properties[field]) ? (properties[field] as Record<string, unknown>) : {};
      if (Object.hasOwn(input, "options")) {
        const options = input.options;
        if (!Array.isArray(options) || options.length === 0) out.push(`${where}.options must be a list of at least one option`);
        else {
          out.push(...sizeProblem(`${where}.options`, options));
          const seen = new Set<string>();
          options.forEach((o, j) => {
            if (!isPlainObject(o) || Object.keys(o).sort().join(",") !== "label,value" || !isScalar(o.value)) {
              out.push(`${where}.options[${j}] must be { value, label } with a text, number, boolean or null value`);
              return;
            }
            out.push(...textProblem(`${where}.options[${j}].label`, o.label));
            const key = JSON.stringify(o.value);
            if (seen.has(key)) out.push(`${where}.options[${j}]: value ${key} is listed twice`);
            seen.add(key);
            if (Array.isArray(schema.enum) && !schema.enum.some((e) => e === o.value)) out.push(`${where}.options[${j}]: value ${key} is not in the schema's enum for ${String(field)}`);
          });
        }
        if (input.control !== "select") out.push(`${where}.options is only for select controls`);
      } else if (input.control === "select" && !Array.isArray(schema.enum)) {
        out.push(`${where}: a select needs options, or a schema enum for ${String(field)}`);
      }
      if (Object.hasOwn(input, "group")) {
        if (typeof input.group !== "string" || !groupIds.has(input.group)) out.push(`${where}: group ${JSON.stringify(input.group)} is not declared in review.groups`);
        else groupMembers.set(input.group, (groupMembers.get(input.group) ?? 0) + 1);
        if (input.control !== "number") out.push(`${where}: a group member must be a number control (a sum rule adds them)`);
      }
      if (Object.hasOwn(input, "showWhen")) out.push(...conditionProblems(`${where}.showWhen`, input.showWhen, properties));
      if (Object.hasOwn(input, "sample")) out.push(...sampleProblems(where, input, schema));
    });
  }
  for (const id of groupIds) if ((groupMembers.get(id) ?? 0) < 2) out.push(`review.groups: group ${id} needs at least two inputs`);
  if (Array.isArray(review.sections)) {
    for (const s of review.sections) {
      if (isPlainObject(s) && typeof s.id === "string" && Array.isArray(review.inputs) && !review.inputs.some((x) => isPlainObject(x) && x.section === s.id)) {
        out.push(`review.sections: section ${s.id} has no inputs`);
      }
    }
  }

  // Base cases.
  const caseProblem = (where: string, name: unknown) =>
    typeof name === "string" && L.casePattern.test(name) && target.cases.includes(name)
      ? []
      : [`${where} ${JSON.stringify(name)} is not a saved case shipped in the release (${target.cases.join(", ") || "none"}), named by ${L.casePattern.source}`];
  if (!Array.isArray(review.bases)) out.push("review.bases must be a list");
  else {
    out.push(...sizeProblem("review.bases", review.bases));
    review.bases.forEach((b, i) => {
      const where = `review.bases[${i}]`;
      if (!isPlainObject(b)) return out.push(`${where} must be an object`);
      out.push(...keyProblems(where, b, ["when", "case"], []));
      out.push(...conditionProblems(`${where}.when`, b.when, properties), ...caseProblem(`${where}.case`, b.case));
    });
  }
  out.push(...caseProblem("review.defaultCase", review.defaultCase));

  // Placeholder rules.
  const p = review.placeholder;
  if (!isPlainObject(p)) out.push("review.placeholder must be { keepColumns, set }");
  else {
    out.push(...keyProblems("review.placeholder", p, ["keepColumns", "set"], []));
    const outputs = op?.outputs ?? [];
    if (!isPlainObject(p.keepColumns)) out.push("review.placeholder.keepColumns must be an object of output name to a list of keys");
    else {
      out.push(...sizeProblem("review.placeholder.keepColumns", p.keepColumns));
      for (const [name, keys] of Object.entries(p.keepColumns)) {
        out.push(...lengthProblem(`review.placeholder.keepColumns: ${name.slice(0, 60)}`, name, L.fieldMax), ...sizeProblem(`review.placeholder.keepColumns.${name}`, keys));
        if (Array.isArray(keys)) keys.forEach((k, j) => out.push(...lengthProblem(`review.placeholder.keepColumns.${name}[${j}]`, k, L.fieldMax)));
        if (!outputs.includes(name)) out.push(`review.placeholder.keepColumns: ${name} is not a declared output (${outputs.join(", ")})`);
        if (!Array.isArray(keys) || keys.length === 0 || !keys.every((k) => typeof k === "string" && k.length > 0) || new Set(keys).size !== keys.length) {
          out.push(`review.placeholder.keepColumns.${name} must be a list of distinct keys ("*" for the whole output)`);
        }
      }
    }
    if (!Array.isArray(p.set)) out.push("review.placeholder.set must be a list");
    else {
      out.push(...sizeProblem("review.placeholder.set", p.set));
      p.set.forEach((rule, i) => {
        const where = `review.placeholder.set[${i}]`;
        if (!isPlainObject(rule)) return out.push(`${where} must be an object`);
        out.push(...keyProblems(where, rule, ["output", "value"], ["when", "run", "match", "column"]));
        if (typeof rule.output !== "string" || !outputs.includes(rule.output)) out.push(`${where}: output ${JSON.stringify(rule.output)} is not a declared output`);
        if (!isScalar(rule.value)) out.push(`${where}.value must be text, a number, a boolean or null`);
        if (Object.hasOwn(rule, "when")) out.push(...conditionProblems(`${where}.when`, rule.when, properties));
        if (Object.hasOwn(rule, "run")) {
          if (op?.runs === null) out.push(`${where}.run is only for runtime contract 2; a contract 1 rule with run never applies`);
          else if (typeof rule.run !== "string" || !(op?.runs ?? []).includes(rule.run)) out.push(`${where}.run ${JSON.stringify(rule.run)} is not a declared run`);
        }
        if (Object.hasOwn(rule, "match") && (!isPlainObject(rule.match) || !Object.values(rule.match).every(isScalar))) {
          out.push(`${where}.match must be an object of column to a text, number, boolean or null value`);
        } else if (Object.hasOwn(rule, "match")) {
          out.push(...sizeProblem(`${where}.match`, rule.match));
          for (const k of Object.keys(rule.match as object)) {
            if (k.length === 0) out.push(`${where}.match has an empty column name`);
            out.push(...lengthProblem(`${where}.match key ${k.slice(0, 60)}`, k, L.fieldMax));
          }
        }
        if (Object.hasOwn(rule, "column") && (typeof rule.column !== "string" || rule.column.length === 0)) out.push(`${where}.column must be a column name`);
        out.push(...lengthProblem(`${where}.output`, rule.output, L.fieldMax), ...lengthProblem(`${where}.column`, rule.column, L.fieldMax), ...lengthProblem(`${where}.run`, rule.run, L.nameMax));
        if (Object.hasOwn(rule, "match") && !Object.hasOwn(rule, "column")) out.push(`${where}: match needs a column to set`);
      });
    }
  }
  return out;
}

/** The review definition as review.json holds it: the keys in the order of
 *  docs/FORMAT.md, without any undefined value. */
export function reviewJson(review: ReviewFileV1): ReviewFileV1 {
  const pick = <T extends object>(v: T, keys: readonly string[]): T => {
    const out: Record<string, unknown> = {};
    for (const k of keys) if (Object.hasOwn(v, k) && (v as Record<string, unknown>)[k] !== undefined) out[k] = (v as Record<string, unknown>)[k];
    return out as T;
  };
  const copy = JSON.parse(JSON.stringify(review)) as ReviewFileV1;
  return pick(
    {
      ...copy,
      sections: copy.sections.map((s) => pick(s, ["id", "label", "description", "showWhen"])),
      inputs: copy.inputs.map((x) => pick(x, ["field", "section", "control", "label", "help", "options", "min", "max", "step", "unit", "group", "showWhen", "sample"])),
      ...(copy.groups ? { groups: copy.groups.map((g) => pick(g, ["id", "label", "rule"])) } : {}),
      bases: copy.bases.map((b) => pick(b, ["when", "case"])),
      placeholder: { keepColumns: copy.placeholder.keepColumns, set: copy.placeholder.set.map((r) => pick(r, ["when", "run", "output", "match", "column", "value"])) },
      ...(copy.trace ? { trace: copy.trace.map((r) => pick(r, ["element", "model", "kind", "ref", "note"])) } : {}),
    },
    ["reviewVersion", "document", "operation", "sections", "inputs", "groups", "bases", "defaultCase", "placeholder", "sampleValues", "trace"],
  );
}
