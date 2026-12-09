/* Saved cases and their stored results.

   A product keeps its saved cases in products/<key>/fixtures/:

   <case>.json           { request, outputs, responseMeta }: the caller's
                         request, Coherent's response_data.outputs and
                         response_meta, as captured
   <case>.model.json     the whole model for the case, written only by
                         `npx --no-install illustrations approve-fixtures`
   <case>.expected.json  optional, product-specific expected values
   context.json          { "preparedOn": "yyyy-mm-dd" }: the date the cases
                         were captured, used as context.preparedOn

   The runner calls prepare and shape the way the portal does: prepare gets
   workbookVersion null, shape gets the version Coherent reported.

   A runtime contract 2 product's <case>.json is instead
   { request, answers: { <run>: { inputs, outputs, responseMeta } } }: one
   answer for every declared run, each as captured, with the inputs sent
   for it. The runner refuses saved inputs that differ from what prepare
   returns, and an answer without a declared output of its service. prepare and shape get
   { preparedOn } only, and each answer carries its own workbookVersion
   (its responseMeta.version). */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { designAnswers2, designOutputs1, sampleAnswers2, sampleOutputs1, type PlaceholderRules } from "./placeholders.ts";
import { own, runOrderOf, runtimeContractOf } from "./runs.ts";
import type { Answer, AnyLogic, AnyProductDefinition, Context, Context2, Logic, Logic2, Model, ProductDefinition2 } from "./types.ts";
import { isObject } from "./json.ts";

export interface FixtureCase {
  name: string;
  request: unknown;
  outputs: unknown;
  responseMeta: Record<string, unknown>;
}

const CASE_FILE = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.json$/;
const RESERVED = new Set(["context"]);

export const fixturesDir = (productDir: string) => join(productDir, "fixtures");

export function listCases(productDir: string): string[] {
  return readdirSync(fixturesDir(productDir))
    .map((f) => CASE_FILE.exec(f)?.[1])
    .filter((n): n is string => !!n && !RESERVED.has(n))
    .sort();
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

export function loadCase(productDir: string, name: string): FixtureCase {
  const raw = readJson(join(fixturesDir(productDir), `${name}.json`)) as Record<string, unknown>;
  const keys = Object.keys(raw).sort().join(",");
  if (keys !== "outputs,request,responseMeta") {
    throw new Error(`fixtures/${name}.json must have exactly the keys request, outputs, responseMeta (has ${keys})`);
  }
  return {
    name,
    request: raw.request,
    outputs: raw.outputs,
    responseMeta: (raw.responseMeta ?? {}) as Record<string, unknown>,
  };
}

export function loadPreparedOn(productDir: string): string {
  const ctx = readJson(join(fixturesDir(productDir), "context.json")) as { preparedOn?: unknown };
  if (typeof ctx.preparedOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(ctx.preparedOn)) {
    throw new Error("fixtures/context.json must hold { \"preparedOn\": \"yyyy-mm-dd\" }");
  }
  return ctx.preparedOn;
}

/** The two contexts the portal would send for this case. */
export function contextsFor(c: FixtureCase, preparedOn: string): { prepare: Context; shape: Context } {
  const version = c.responseMeta.version;
  return {
    prepare: { preparedOn, workbookVersion: null },
    shape: { preparedOn, workbookVersion: typeof version === "string" ? version : null },
  };
}

export interface CaseResult {
  inputs: Record<string, unknown>;
  model: Model;
}

/** Runs prepare then shape for one case. Throws if prepare reports problems. */
export function runCase(logic: Logic, operation: string, c: FixtureCase, preparedOn: string): CaseResult {
  const op = own(logic.operations, operation);
  if (!op) throw new Error(`The logic has no operation "${operation}"`);
  const ctx = contextsFor(c, preparedOn);
  const prepared = op.prepare(c.request, ctx.prepare);
  if (!prepared.ok) {
    throw new Error(`Case ${c.name}: prepare reported problems: ${prepared.problems.map((p) => `${p.field}: ${p.message}`).join("; ")}`);
  }
  // A JSON round trip, as the runtime returns the model across a process boundary.
  const model = JSON.parse(JSON.stringify(op.shape(c.outputs, c.request, ctx.shape))) as Model;
  return { inputs: prepared.inputs, model };
}

export const goldenPath = (productDir: string, name: string) => join(fixturesDir(productDir), `${name}.model.json`);

export function readGolden(productDir: string, name: string): unknown {
  return readJson(goldenPath(productDir, name));
}

/* ---------- runtime contract 2 ---------- */

/** One run's saved answer: the inputs sent to Coherent for it, and
 *  Coherent's response_data.outputs and response_meta, as captured. */
export interface SavedAnswer {
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
  responseMeta: Record<string, unknown>;
}

export interface FixtureCase2 {
  name: string;
  request: unknown;
  /** Keyed by run name, in the order of the declared runs. */
  answers: Record<string, SavedAnswer>;
}

/** The declared runs of a contract 2 product's operation, in declared
 *  order: the order product.ts writes them in, which the build records as
 *  the operation's runOrder. Every ordered use of runs goes through this. */
export function declaredRuns(product: ProductDefinition2, operation: string): string[] {
  const op = own(product.operations, operation);
  if (!op) throw new Error(`The product has no operation "${operation}"`);
  return runOrderOf(op.runs);
}

/** Reads a contract 2 saved case. The file must have exactly the keys
 *  request and answers; answers exactly the declared runs; each answer
 *  exactly inputs, outputs and responseMeta (each an object). */
export function loadCase2(productDir: string, name: string, runs: readonly string[]): FixtureCase2 {
  const raw = readJson(join(fixturesDir(productDir), `${name}.json`));
  const where = `fixtures/${name}.json`;
  if (!isObject(raw)) throw new Error(`${where} must be an object with the keys request, answers`);
  const keys = Object.keys(raw).sort().join(",");
  if (keys !== "answers,request") throw new Error(`${where} must have exactly the keys request, answers (has ${Object.keys(raw).join(", ")})`);
  if (!isObject(raw.answers)) throw new Error(`${where}: answers must be an object keyed by run`);
  const given = Object.keys(raw.answers);
  const missing = runs.filter((r) => !given.includes(r));
  const extra = given.filter((r) => !runs.includes(r));
  if (missing.length || extra.length) {
    throw new Error(`${where}: answers must have exactly the declared runs ${runs.join(", ")}${missing.length ? `; missing ${missing.join(", ")}` : ""}${extra.length ? `; not declared ${extra.join(", ")}` : ""}`);
  }
  const answers: Record<string, SavedAnswer> = {};
  for (const run of runs) {
    const a = own(raw.answers, run);
    if (!isObject(a) || Object.keys(a).sort().join(",") !== "inputs,outputs,responseMeta") {
      throw new Error(`${where}: answers.${run} must have exactly the keys inputs, outputs, responseMeta`);
    }
    if (!isObject(a.inputs)) throw new Error(`${where}: answers.${run}.inputs must be an object`);
    if (!isObject(a.outputs)) throw new Error(`${where}: answers.${run}.outputs must be an object`);
    if (!isObject(a.responseMeta)) throw new Error(`${where}: answers.${run}.responseMeta must be an object`);
    answers[run] = { inputs: a.inputs, outputs: a.outputs, responseMeta: a.responseMeta };
  }
  return { name, request: raw.request, answers };
}

/** The answers shape gets for a case, in the declared run order, each
 *  with its own workbookVersion, as the portal sends them. */
export function answersFor(c: FixtureCase2, runOrder: readonly string[]): Record<string, Answer> {
  const out: Record<string, Answer> = {};
  for (const run of runOrder) {
    const a = own(c.answers, run);
    if (!a) throw new Error(`Case ${c.name} has no answer for run ${run}`);
    const version = a.responseMeta.version;
    out[run] = { outputs: a.outputs, workbookVersion: typeof version === "string" ? version : null };
  }
  return out;
}

/** Fields of response_meta that must agree between two runs of one
 *  service: one illustration comes from one workbook version per service
 *  (the portal refuses the request otherwise). */
const SAME_SERVICE_FIELDS = ["version_id", "version", "compiler_version"] as const;

/** Runs of one service whose saved answers report different workbook
 *  versions. */
export function serviceVersionProblems(product: ProductDefinition2, operation: string, c: FixtureCase2): string[] {
  const out: string[] = [];
  const first = new Map<string, string>();
  const runs = own(product.operations, operation)?.runs ?? {};
  for (const run of runOrderOf(runs)) {
    const service = runs[run]!.service;
    const earlier = first.get(service);
    if (earlier === undefined) {
      first.set(service, run);
      continue;
    }
    for (const field of SAME_SERVICE_FIELDS) {
      const a = own(own(c.answers, earlier)?.responseMeta, field);
      const b = own(own(c.answers, run)?.responseMeta, field);
      if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`runs ${earlier} and ${run} use service ${service} but report different ${field} (${JSON.stringify(a)}, ${JSON.stringify(b)})`);
    }
  }
  return out;
}

/** Problems with what a contract 2 prepare returned, on success: exactly
 *  the declared runs, each exactly { inputs } (an object), and each run's
 *  inputs only its service's declared inputs. The portal checks the same. */
export function preparedRunsProblems(product: ProductDefinition2, operation: string, runs: unknown): string[] {
  const op = own(product.operations, operation);
  if (!op) return [`unknown operation ${operation}`];
  if (!isObject(runs)) return ["prepare returned runs that are not an object"];
  const out: string[] = [];
  const declared = Object.keys(op.runs);
  for (const run of declared) if (!Object.hasOwn(runs, run)) out.push(`prepare returned no run ${run}`);
  for (const run of Object.keys(runs)) {
    const decl = own(op.runs, run);
    if (!decl) {
      out.push(`prepare returned run ${run}, which is not declared`);
      continue;
    }
    const r = runs[run];
    if (!isObject(r) || Object.keys(r).join(",") !== "inputs" || !isObject(r.inputs)) {
      out.push(`run ${run}: prepare must return exactly { inputs } with inputs an object`);
      continue;
    }
    const allowed = new Set(own(product.services, decl.service)?.workbook.inputs ?? []);
    const undeclared = Object.keys(r.inputs).filter((k) => !allowed.has(k));
    if (undeclared.length) out.push(`run ${run}: inputs ${undeclared.join(", ")} are not declared inputs of service ${decl.service}`);
  }
  return out;
}

export interface CaseResult2 {
  runs: Record<string, { inputs: Record<string, unknown> }>;
  model: Model;
}

/** JSON text with every object's keys sorted: equal for deeply equal JSON
 *  values whatever their key order. */
const sortedJson = (v: unknown): string => {
  const sort = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(sort) : isObject(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x;
  return JSON.stringify(sort(v)) ?? "undefined";
};

/** Problems tying a contract 2 case's answers to the runs that produced
 *  them: each run's saved inputs must be deeply equal to the inputs prepare
 *  returns for it now, and each answer must hold every output its run's
 *  service declares. So answers saved under the wrong run, or captured for
 *  another request, fail. */
export function savedAnswerProblems(product: ProductDefinition2, operation: string, c: FixtureCase2, runs: Record<string, { inputs: Record<string, unknown> }>): string[] {
  const out: string[] = [];
  const declared = own(product.operations, operation)?.runs ?? {};
  for (const run of runOrderOf(declared)) {
    const saved = own(c.answers, run);
    if (!saved) continue;
    const prepared = own(runs, run)?.inputs ?? {};
    if (sortedJson(saved.inputs) !== sortedJson(prepared)) {
      const names = [...new Set([...Object.keys(saved.inputs), ...Object.keys(prepared)])].filter((k) => sortedJson(own(saved.inputs, k)) !== sortedJson(own(prepared, k)));
      out.push(`run ${run}: the saved inputs differ from what prepare returns for this request (${names.map((k) => `${k}: saved ${sortedJson(own(saved.inputs, k))}, prepare ${sortedJson(own(prepared, k))}`).join("; ")})`);
    }
    const service = own(product.services, declared[run]!.service);
    const missing = (service?.workbook.outputs ?? []).filter((name) => !Object.hasOwn(saved.outputs, name));
    if (missing.length) out.push(`run ${run}: the answer has no ${missing.join(", ")}, declared outputs of service ${declared[run]!.service}`);
  }
  return out;
}

/** Runs prepare then shape for one contract 2 case. Throws if prepare
 *  reports problems, returns other than the declared runs and inputs, a
 *  run's saved inputs differ from what prepare returns or its answer lacks
 *  a declared output, or two runs of one service were answered by
 *  different workbook versions. */
export function runCase2(logic: Logic2, product: ProductDefinition2, operation: string, c: FixtureCase2, preparedOn: string): CaseResult2 {
  const op = own(logic.operations, operation);
  if (!op) throw new Error(`The logic has no operation "${operation}"`);
  const context: Context2 = { preparedOn };
  const prepared = op.prepare(c.request, context);
  if (!prepared.ok) {
    throw new Error(`Case ${c.name}: prepare reported problems: ${prepared.problems.map((p) => `${p.field}: ${p.message}`).join("; ")}`);
  }
  const runProblems = preparedRunsProblems(product, operation, prepared.runs);
  if (runProblems.length) throw new Error(`Case ${c.name}: ${runProblems.join("; ")}`);
  const saved = savedAnswerProblems(product, operation, c, prepared.runs);
  if (saved.length) throw new Error(`Case ${c.name}: ${saved.join("; ")}`);
  const versions = serviceVersionProblems(product, operation, c);
  if (versions.length) throw new Error(`Case ${c.name}: ${versions.join("; ")}`);
  const model = JSON.parse(JSON.stringify(op.shape(answersFor(c, declaredRuns(product, operation)), c.request, context))) as Model;
  return { runs: prepared.runs, model };
}

/** The model of a saved case, for either runtime contract. */
export function runSavedCase(product: AnyProductDefinition, logic: AnyLogic, operation: string, productDir: string, name: string, preparedOn: string): Model {
  if (runtimeContractOf(product) === 2) {
    if (logic.runtimeContract !== 2) throw new Error("The product declares runtime contract 2 but its logic is not contract 2");
    const p = product as ProductDefinition2;
    return runCase2(logic, p, operation, loadCase2(productDir, name, declaredRuns(p, operation)), preparedOn).model;
  }
  if (logic.runtimeContract !== 1) throw new Error("The product declares runtime contract 1 but its logic is not contract 1");
  return runCase(logic, operation, loadCase(productDir, name), preparedOn).model;
}

/** Canonical JSON text: two-space indent and a trailing newline. */
export const jsonText = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/** Writes <case>.model.json for every case, for either runtime contract.
 *  Used only by `illustrations approve-fixtures`. Every case is run and checked before any
 *  file is written. */
export function approveFixtures(
  productDir: string,
  product: AnyProductDefinition,
  logic: AnyLogic,
  operation: string,
  check: (model: Model) => string[],
): string[] {
  const preparedOn = loadPreparedOn(productDir);
  const models = listCases(productDir).map((name) => {
    const model = runSavedCase(product, logic, operation, productDir, name, preparedOn);
    const problems = check(model);
    if (problems.length) throw new Error(`Case ${name}: the model fails its checks:\n${problems.join("\n")}`);
    return { name, model };
  });
  for (const { name, model } of models) writeFileSync(goldenPath(productDir, name), jsonText(model));
  return models.map(({ name }) => `${name}.model.json`);
}

/* ---------- design mode ---------- */

/** Where a design-mode render's request and answers come from. The portal
 *  renders a request edited in the review tool on the captured answers of
 *  its base case (caseFor in src/placeholders.ts), so `base` names the
 *  saved case whose answers are used; left out, the case's own. `blankTo`
 *  is for the build's trace only (src/release.ts, designTraceProblems):
 *  the number every blanked value becomes, 0 as the portal does. */
export interface DesignCaseOptions {
  base?: string;
  blankTo?: number;
  /** Sample mode: the answers unblanked, workbook version "sample". */
  sample?: boolean;
}

/** The model of a saved case in design mode (src/placeholders.ts): the
 *  case's request, prepare run as the portal runs it, and shape on the
 *  base case's answers (by default the case's own) with every number
 *  blanked as `rules` say and the workbook version "design". Throws if
 *  prepare reports problems or returns other runs than declared. */
export function runDesignCase(
  product: AnyProductDefinition,
  logic: AnyLogic,
  operation: string,
  productDir: string,
  name: string,
  preparedOn: string,
  rules: PlaceholderRules,
  options: DesignCaseOptions = {},
): Model {
  const base = options.base ?? name;
  const blankTo = options.blankTo ?? 0;
  if (runtimeContractOf(product) === 2) {
    if (logic.runtimeContract !== 2) throw new Error("The product declares runtime contract 2 but its logic is not contract 2");
    const p = product as ProductDefinition2;
    const runOrder = declaredRuns(p, operation);
    const request = loadCase2(productDir, name, runOrder).request;
    const answers = base === name ? loadCase2(productDir, name, runOrder).answers : loadCase2(productDir, base, runOrder).answers;
    const op = own(logic.operations, operation);
    if (!op) throw new Error(`The logic has no operation "${operation}"`);
    const context: Context2 = { preparedOn };
    const prepared = op.prepare(request, context);
    if (!prepared.ok) throw new Error(`Case ${name}: prepare reported problems: ${prepared.problems.map((x) => `${x.field}: ${x.message}`).join("; ")}`);
    const runProblems = preparedRunsProblems(p, operation, prepared.runs);
    if (runProblems.length) throw new Error(`Case ${name}: ${runProblems.join("; ")}`);
    const shaped = options.sample ? sampleAnswers2(answers, runOrder, rules, request) : designAnswers2(answers, runOrder, rules, request, blankTo);
    return JSON.parse(JSON.stringify(op.shape(shaped, request, context))) as Model;
  }
  if (logic.runtimeContract !== 1) throw new Error("The product declares runtime contract 1 but its logic is not contract 1");
  const request = loadCase(productDir, name).request;
  const outputs = loadCase(productDir, base).outputs;
  const op = own(logic.operations, operation);
  if (!op) throw new Error(`The logic has no operation "${operation}"`);
  const prepared = op.prepare(request, { preparedOn, workbookVersion: null });
  if (!prepared.ok) throw new Error(`Case ${name}: prepare reported problems: ${prepared.problems.map((x) => `${x.field}: ${x.message}`).join("; ")}`);
  const design = options.sample ? sampleOutputs1(outputs as Record<string, unknown>, rules, request, preparedOn) : designOutputs1(outputs as Record<string, unknown>, rules, request, preparedOn, blankTo);
  return JSON.parse(JSON.stringify(op.shape(design.outputs, request, design.context))) as Model;
}
