/* Services and runs: the rules for runtime contract 2 (release.json
   schemaVersion 2).

   A service is a Coherent workbook service the release calls: one address
   in the portal's connection, with the workbook inputs it takes and the
   outputs shape reads. A run is one call to one service with one set of
   inputs. Two runs may use the same service: an annuity illustrated under a
   current and a guaranteed scenario calls one contract values service
   twice, with a scenario input changed, and a rates service once. That is
   two services and three runs.

   The same rules apply to a product's declarations (product.ts) and to a
   built release.json, so both go through servicesAndRunsProblems.

   Declared order is the order product.ts writes services and runs in (the
   author's source keeps object key order). The build writes it into
   release.json and contract.json as explicit lists, serviceOrder and each
   operation's runOrder, because a manifest stored as PostgreSQL jsonb, or
   read back by other code, does not keep key order. Nothing that reads a
   manifest back may rely on its key order: orderProblems checks the lists,
   and they are what gives the order. */

import type { AnyProductDefinition } from "./types.ts";
import { isObject } from "./json.ts";

export const MAX_SERVICES = 4;
export const MAX_RUNS = 4;
export const LABEL_MAX = 60;

/** Service, run, operation, constant and derivation names. */
export const NAME = /^[a-z][A-Za-z0-9]*$/;

/** The runtime contract a product declares: 1 when it leaves it out. Any
 *  other value is refused by checkProduct. */
export const runtimeContractOf = (product: AnyProductDefinition): 1 | 2 => (product.runtimeContract === 2 ? 2 : 1);

/** obj[key] only when it is obj's own property: a name from product code, a
 *  case file or a manifest such as "constructor" or "toString" must never
 *  find a member every object inherits. */
export function own<T>(obj: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return obj !== undefined && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** "<where> has an unknown key ..." for each key of v not in allowed. */
export function unknownKeyProblems(where: string, v: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(v).filter((k) => !allowed.includes(k)).map((k) => `${where} has an unknown key "${k}"`);
}

/** The characters a label may not hold: controls, format characters (bidi
 *  overrides, zero-width space and joiners, the byte order mark, the soft
 *  hyphen) and line and paragraph separators. The portal's rule. */
export const LABEL_FORBIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** What is wrong with a service or run label, or null. The portal's rule: a
 *  string of 1 to 60 UTF-16 code units (JavaScript's length), equal to its
 *  own trim(), with no character LABEL_FORBIDDEN matches. */
export function labelProblem(label: unknown): string | null {
  if (typeof label !== "string") return "must be text";
  const length = label.length;
  if (length === 0) return "must not be empty";
  if (length > LABEL_MAX) return `must be at most ${LABEL_MAX} characters (has ${length} UTF-16 code units)`;
  if (label !== label.trim()) return "must not start or end with a space";
  if (LABEL_FORBIDDEN.test(label)) return "must be printable (no control or format characters)";
  return null;
}

/** Problems with one workbook's input and output lists: lists of names,
 *  neither empty, no name twice. */
export function workbookProblems(where: string, workbook: unknown): string[] {
  if (!isObject(workbook)) return [`${where}: workbook must be an object with inputs and outputs`];
  const out: string[] = unknownKeyProblems(`${where}: workbook`, workbook, ["inputs", "outputs"]);
  for (const list of ["inputs", "outputs"] as const) {
    const names = workbook[list];
    if (!Array.isArray(names) || !names.every((n) => typeof n === "string" && n.length > 0)) {
      out.push(`${where}: workbook ${list} must be a list of names`);
      continue;
    }
    if (names.length === 0) out.push(`${where}: workbook ${list} must not be empty`);
    if (new Set(names).size !== names.length) out.push(`${where}: workbook ${list} has a name twice`);
  }
  return out;
}

/** Problems with a contract 2 release's services and its operations' runs:
 *  1 to 4 services, each with a well-formed name and label and workbook
 *  lists; per operation 1 to 4 runs, each naming a declared service and
 *  with a label; every service used by at least one run. In a built
 *  manifest (inManifest) a service may also carry outputNames, written from
 *  response.ts and checked by the caller; product.ts never declares it. */
export function servicesAndRunsProblems(services: unknown, operations: unknown, inManifest = false): string[] {
  const out: string[] = [];
  if (!isObject(services)) return ["services must be an object"];
  const serviceNames = Object.keys(services);
  if (serviceNames.length === 0) out.push("a contract 2 release needs at least one service");
  if (serviceNames.length > MAX_SERVICES) out.push(`at most ${MAX_SERVICES} services are allowed (has ${serviceNames.length})`);
  for (const [name, service] of Object.entries(services)) {
    if (!NAME.test(name)) out.push(`service name "${name}" must match ${NAME.source}`);
    if (!isObject(service)) {
      out.push(`service ${name} must be an object with label and workbook`);
      continue;
    }
    out.push(...unknownKeyProblems(`service ${name}`, service, inManifest ? ["label", "workbook", "outputNames"] : ["label", "workbook"]));
    const label = labelProblem(service.label);
    if (label) out.push(`service ${name}: label ${label}`);
    out.push(...workbookProblems(`service ${name}`, service.workbook));
  }

  const used = new Set<string>();
  if (!isObject(operations)) return [...out, "operations must be an object"];
  for (const [op, operation] of Object.entries(operations)) {
    const runs = isObject(operation) ? operation.runs : undefined;
    if (!isObject(runs)) {
      out.push(`operation ${op}: runs must be an object`);
      continue;
    }
    const runNames = Object.keys(runs);
    if (runNames.length === 0) out.push(`operation ${op}: needs at least one run`);
    if (runNames.length > MAX_RUNS) out.push(`operation ${op}: at most ${MAX_RUNS} runs are allowed (has ${runNames.length})`);
    for (const [name, run] of Object.entries(runs)) {
      if (!NAME.test(name)) out.push(`operation ${op}: run name "${name}" must match ${NAME.source}`);
      if (!isObject(run)) {
        out.push(`operation ${op}: run ${name} must be an object with service and label`);
        continue;
      }
      out.push(...unknownKeyProblems(`operation ${op}: run ${name}`, run, ["service", "label"]));
      if (typeof run.service !== "string" || !Object.hasOwn(services, run.service)) {
        out.push(`operation ${op}: run ${name} names service ${JSON.stringify(run.service)}, which is not declared`);
      } else {
        used.add(run.service);
      }
      const label = labelProblem(run.label);
      if (label) out.push(`operation ${op}: run ${name}: label ${label}`);
    }
  }
  for (const name of serviceNames) if (!used.has(name)) out.push(`service ${name} is not used by any run`);
  return out;
}

/** Problems with an order list: a list of text naming exactly the keys of
 *  its object, each once. */
export function orderProblems(where: string, order: unknown, keys: readonly string[]): string[] {
  if (order === undefined) return [`${where} is missing`];
  if (!Array.isArray(order)) return [`${where} must be a list of names`];
  const out: string[] = [];
  const seen = new Set<string>();
  order.forEach((name, i) => {
    if (typeof name !== "string") {
      out.push(`${where}[${i}] must be text (is ${JSON.stringify(name)})`);
      return;
    }
    if (seen.has(name)) out.push(`${where} names "${name}" twice`);
    seen.add(name);
    if (!keys.includes(name)) out.push(`${where} names "${name}", which is not declared`);
  });
  for (const k of keys) if (!seen.has(k)) out.push(`${where} does not name "${k}"`);
  return out;
}

/** The declared order of a product's services (product.ts). */
export const serviceOrderOf = (services: Record<string, unknown>): string[] => Object.keys(services);

/** The declared order of an operation's runs (product.ts). */
export const runOrderOf = (runs: Record<string, unknown>): string[] => Object.keys(runs);

/** For each run of an operation, the outputs its service declares. */
export function runOutputs(
  services: Record<string, { workbook: { outputs: readonly string[] } }>,
  runs: Record<string, { service: string }>,
): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  for (const [run, { service }] of Object.entries(runs)) out[run] = own(services, service)?.workbook.outputs ?? [];
  return out;
}
