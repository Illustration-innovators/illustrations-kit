/* Checks on a model and on a product's declarations.

   - findUnsourced: no number anywhere in a model except as the value of a
     well-formed Num, and a string modelVersion at the top. This is what the
     logic runtime refuses (error kind "unsourced").
   - checkDeclaredSources: every constant or derivation a Num names is
     declared, every output a Num names is a declared output, and every
     request field is one the contract knows. This is what the backend
     refuses. For runtime contract 2 an output reference names its run
     first, "<run>:<Output><path>" (current:Ledger[7].CV): the run must be
     declared and the output declared for that run's service. A reference
     without the run is refused for contract 2.
   - documentKeyProblems: a top-level "document" key, when present, is an
     object. It is the page-only part of the model: the portal prints from
     it, and response.ts's responseData may never list a path into it.
   - checkDeclarations: the names in release.json "constants" and
     "derivations" are well formed and unique across both lists. */

import type { ProductDefinition } from "./types.ts";
import { isObject } from "./json.ts";

export interface CheckProblem {
  path: string;
  message: string;
}

const SOURCE_KINDS = new Set(["output", "request", "constant", "derivation"]);
const NAME = /^[a-z][A-Za-z0-9]*$/;

/** True for an object that claims to be a Num. The keys value, display and
 *  source are reserved for Nums: any object with one of them is checked as a
 *  Num, so a half-built Num cannot pass as an ordinary object. */
const looksLikeNum = (v: Record<string, unknown>) => "value" in v || "display" in v || "source" in v;

function numProblems(v: Record<string, unknown>, path: string): CheckProblem[] {
  const out: CheckProblem[] = [];
  const keys = Object.keys(v).sort().join(",");
  if (keys !== "display,source,value") {
    out.push({ path, message: `a Num must have exactly the keys value, display, source (has ${Object.keys(v).join(", ")})` });
  }
  if (!Number.isFinite(v.value)) out.push({ path: `${path}.value`, message: "must be a finite number" });
  if (typeof v.display !== "string") out.push({ path: `${path}.display`, message: "must be a string" });
  const s = v.source;
  if (!isObject(s)) {
    out.push({ path: `${path}.source`, message: "must be an object with kind and ref" });
  } else {
    if (Object.keys(s).sort().join(",") !== "kind,ref") {
      out.push({ path: `${path}.source`, message: "must have exactly the keys kind, ref" });
    }
    if (typeof s.kind !== "string" || !SOURCE_KINDS.has(s.kind)) {
      out.push({ path: `${path}.source.kind`, message: "must be one of output, request, constant, derivation" });
    }
    if (typeof s.ref !== "string" || s.ref.length === 0) {
      out.push({ path: `${path}.source.ref`, message: "must be a non-empty string" });
    }
  }
  return out;
}

function walk(v: unknown, path: string, out: CheckProblem[], onNum?: (n: Record<string, unknown>, path: string) => void) {
  if (typeof v === "number") {
    out.push({ path, message: `bare number ${String(v)}: every number must be a Num with a source` });
  } else if (typeof v === "bigint") {
    out.push({ path, message: "bare number: every number must be a Num with a source" });
  } else if (Array.isArray(v)) {
    v.forEach((item, i) => walk(item, `${path}[${i}]`, out, onNum));
  } else if (isObject(v)) {
    if (looksLikeNum(v)) {
      out.push(...numProblems(v, path));
      onNum?.(v, path);
      return;
    }
    for (const [k, item] of Object.entries(v)) walk(item, `${path}.${k}`, out, onNum);
  } else if (v !== null && typeof v !== "string" && typeof v !== "boolean") {
    out.push({ path, message: `a model may hold only strings, booleans, null, arrays, objects and Nums (found ${typeof v})` });
  }
}

/** Every problem the logic runtime would refuse the model for. */
export function findUnsourced(model: unknown): CheckProblem[] {
  const out: CheckProblem[] = [];
  if (!isObject(model)) return [{ path: "$", message: "the model must be a JSON object" }];
  if (typeof model.modelVersion !== "string" || model.modelVersion.length === 0) {
    out.push({ path: "$.modelVersion", message: "the model must have a top-level string modelVersion" });
  }
  walk(model, "$", out);
  return out;
}

/** The model's top-level `document` key, when present, holds page-only
 *  content: the portal prints from it, and the JSON answer never returns
 *  it (responseData may not list a path starting at document;
 *  src/response-data.ts). It must be an object, so page content keeps one
 *  clearly separate place in every model. */
export function documentKeyProblems(model: unknown): CheckProblem[] {
  if (!isObject(model) || !Object.hasOwn(model, "document") || isObject(model.document)) return [];
  return [{ path: "$.document", message: "a model's top-level document key holds page-only content and must be an object" }];
}

/** Every Num in a model, with its path. Assumes findUnsourced found nothing. */
export function collectNums(model: unknown): { path: string; value: number; display: string; kind: string; ref: string }[] {
  const nums: { path: string; value: number; display: string; kind: string; ref: string }[] = [];
  walk(model, "$", [], (n, path) => {
    const s = n.source as { kind: string; ref: string };
    nums.push({ path, value: n.value as number, display: n.display as string, kind: s.kind, ref: s.ref });
  });
  return nums;
}

/** The output name at the start of an output reference, and whether the rest
 *  is a well-formed path: [index] or .column, repeated. */
export function parseOutputRef(ref: string): { name: string; pathOk: boolean } {
  const m = /^([^.[\]]+)(.*)$/.exec(ref);
  if (!m) return { name: "", pathOk: false };
  const rest = m[2] ?? "";
  return { name: m[1] ?? "", pathOk: /^(\[\d+\]|\.[^.[\]]+)*$/.test(rest) };
}

/** The path after "<run>:<Output>" in a contract 2 reference: [index] or
 *  .column parts, a column holding no "[", "]", ":" or control character.
 *  The portal's rule. */
export const RUN_REF_PATH = /^(?:\[[0-9]+\]|\.[^[\]:\p{Cc}]+)*$/u;

/** A contract 2 output reference, "<run>:<Output><path>": the run name
 *  before the first colon, the output name up to the first "." or "[", and
 *  whether the rest matches RUN_REF_PATH. Null when the reference does not
 *  start with a run name and a colon. */
export function parseRunOutputRef(ref: string): { run: string; name: string; pathOk: boolean } | null {
  const m = /^([a-z][A-Za-z0-9]*):([^.[\]]*)(.*)$/su.exec(ref);
  if (!m) return null;
  const name = m[2] ?? "";
  return { run: m[1] ?? "", name, pathOk: name.length > 0 && RUN_REF_PATH.test(m[3] ?? "") };
}

export interface DeclaredNames {
  /** Contract 1: the operation's workbook outputs. */
  outputs?: readonly string[];
  /** Contract 2: for each declared run, its service's outputs. When given,
   *  every output reference must be run-qualified. */
  runs?: Readonly<Record<string, readonly string[]>>;
  constants: readonly string[];
  derivations: readonly string[];
  /** When given, a request source must be one of these field names. */
  requestFields?: readonly string[];
}

/** Every Num whose source the release does not declare. */
export function checkDeclaredSources(model: unknown, declared: DeclaredNames): CheckProblem[] {
  const out: CheckProblem[] = [];
  const outputs = new Set(declared.outputs ?? []);
  const runs = declared.runs ? new Map(Object.entries(declared.runs).map(([run, names]) => [run, new Set(names)])) : null;
  const constants = new Set(declared.constants);
  const derivations = new Set(declared.derivations);
  const fields = declared.requestFields ? new Set(declared.requestFields) : null;
  for (const n of collectNums(model)) {
    switch (n.kind) {
      case "output": {
        if (runs) {
          const parsed = parseRunOutputRef(n.ref);
          if (!parsed) {
            out.push({ path: n.path, message: `output reference "${n.ref}" does not name its run: write <run>:<Output>, for example ${[...runs.keys()][0] ?? "run"}:${n.ref}` });
            break;
          }
          const declaredOutputs = runs.get(parsed.run);
          if (!declaredOutputs) out.push({ path: n.path, message: `run "${parsed.run}" in "${n.ref}" is not a declared run` });
          else if (!declaredOutputs.has(parsed.name)) out.push({ path: n.path, message: `output "${parsed.name}" is not a declared output of run ${parsed.run}'s service` });
          else if (!parsed.pathOk) out.push({ path: n.path, message: `output reference "${n.ref}" is not <run>:<Output> followed by [index] or .column parts` });
          break;
        }
        const { name, pathOk } = parseOutputRef(n.ref);
        if (!outputs.has(name)) out.push({ path: n.path, message: `output "${name}" is not a declared workbook output` });
        else if (!pathOk) out.push({ path: n.path, message: `output reference "${n.ref}" is not a name followed by [index] or .column parts` });
        break;
      }
      case "constant":
        if (!constants.has(n.ref)) out.push({ path: n.path, message: `constant "${n.ref}" is not declared` });
        break;
      case "derivation":
        if (!derivations.has(n.ref)) out.push({ path: n.path, message: `derivation "${n.ref}" is not declared` });
        break;
      case "request":
        if (fields && !fields.has(n.ref)) out.push({ path: n.path, message: `request field "${n.ref}" is not in the request contract` });
        break;
      default:
        out.push({ path: n.path, message: `unknown source kind "${n.kind}"` });
    }
  }
  return out;
}

/** Problems with a product's constants and derivations lists. */
export function checkDeclarations(product: Pick<ProductDefinition, "constants" | "derivations">): CheckProblem[] {
  const out: CheckProblem[] = [];
  const seen = new Set<string>();
  const check = (list: "constants" | "derivations", name: unknown, reason: unknown, i: number) => {
    const path = `${list}[${i}]`;
    if (typeof name !== "string" || !NAME.test(name)) out.push({ path, message: `name ${JSON.stringify(name)} must match ${NAME.source}` });
    else if (seen.has(name)) out.push({ path, message: `name "${name}" is used twice across constants and derivations` });
    else seen.add(name);
    if (typeof reason !== "string" || reason.trim().length === 0) out.push({ path, message: "needs a reason" });
  };
  product.constants.forEach((c, i) => {
    check("constants", c.name, c.reason, i);
    if (c.value === undefined) out.push({ path: `constants[${i}]`, message: "needs a value" });
  });
  product.derivations.forEach((d, i) => {
    check("derivations", d.name, d.reason, i);
    if (typeof d.rule !== "string" || d.rule.trim().length === 0) out.push({ path: `derivations[${i}]`, message: "needs a rule" });
  });
  return out;
}
