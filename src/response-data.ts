/* Returning model values in the JSON answer: a product's optional
   responseData table in response.ts, written as responseData in
   release.json and contract.json.

   By default the portal's JSON answer is Coherent's response as sent plus a
   small `illustrata` header (request ID, release, versions, date, hashes).
   It carries no model data. A product that wants to return a value it
   calculates or prepares builds that value in its model (data.ts or
   model.ts) and lists it here, with a name and a path into the model:

     export const responseData = {
       issueAge: "summary.issueAge.value",
       ledger: "ledger",
     };

   The portal returns each listed value under illustrata.data.<name>,
   exactly as the model holds it at that path. A path ending in .value
   returns the plain number of a sourced figure; without .value the whole
   { value, display, source } object is returned. The table only picks
   values out of the model: it cannot change a Coherent value, and it
   cannot reach the model's top-level `document` key (page-only content).

   One table for the product, the same for runtime contracts 1 and 2: a
   request builds one model per operation, so the table is written on
   every operation, as a contract 1 outputNames table is. An empty table
   ({}), or none, writes nothing, so the release stays the same.

   The rules (docs/FORMAT.md, "Returning model values"; the portal checks
   the same ones when it reads a release):
   - a plain object (a "__proto__" key with an object value in an object
     literal sets the prototype instead of naming an entry, and would read
     as empty; with a text value the line is ignored, so never use
     "__proto__" as a name);
   - 1 to 200 entries in a table written, keys sorted, never empty;
   - a name matches RESPONSE_DATA_NAME;
   - a path is 1 to 200 characters: a key, then any number of .key or [n]
     steps. A key matches PATH_KEY and is not __proto__, constructor or
     prototype; n is 0 or a number without a leading zero, at most 6
     digits. The first key may not be `document`;
   - written as responseData on each operation: after workbook and
     outputNames for schemaVersion 1, after runs and runOrder for
     schemaVersion 2.

   At request time the portal walks each path with own properties only (a
   key step needs a plain object that has the key, an index step an array
   that has the index) and answers 500 response_data_missing when one does
   not resolve. So the build walks every path the same way in the model of
   every saved case, and refuses the release when any one does not resolve
   (savedCaseModelProblems). A null at the end of a path is returned as
   null and is accepted.

   That check proves a path only for the saved cases. An index step into a
   list whose length depends on the request, or a step through a value
   that is null for some requests, can pass here and fail at request time
   (docs/FORMAT.md, "Returning model values"). */

import { loadResponseExports, prototypeProblem as tableProtoProblem } from "./output-names.ts";
import type { AnyProductDefinition } from "./types.ts";
import { isObject } from "./json.ts";
import { DEFAULT_PRODUCTS_FOLDER } from "./layout.ts";

/** A returned name: a letter, then letters, digits or underscores, 64 at most. */
export const RESPONSE_DATA_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** One key of a path. */
export const PATH_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A whole path: a key, then .key or [n] steps. */
const PATH = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*|\[(?:0|[1-9][0-9]{0,5})\])*$/;

/** Keys a path may never name. */
export const FORBIDDEN_PATH_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

export const MAX_RESPONSE_DATA = 200;
export const MAX_PATH_LENGTH = 200;

/** The table as written: name to path, keys sorted. */
export type ResponseDataTable = Record<string, string>;

/** One step of a path: a key of a plain object or an index of an array. */
export type PathStep = { key: string } | { index: number };

/** Reads responseData from products/<key>/response.ts. No file, or a file
 *  that exports only outputNames: {}. */
export async function loadResponseData(productDir: string): Promise<unknown> {
  return (await loadResponseExports(productDir)).responseData;
}

/** A path's steps, or what is wrong with it. */
export function parsePath(path: unknown): { steps: PathStep[] } | { problem: string } {
  if (typeof path !== "string") return { problem: `the path ${JSON.stringify(path)} must be text` };
  if (path.length === 0 || path.length > MAX_PATH_LENGTH) return { problem: `the path must be 1 to ${MAX_PATH_LENGTH} characters (has ${path.length})` };
  if (!PATH.test(path)) {
    return { problem: "the path must be a key, then any number of .key or [n] steps (a key: a letter or underscore, then letters, digits or underscores; n: 0 or a number without a leading zero, at most 6 digits)" };
  }
  const steps: PathStep[] = [];
  for (const m of path.matchAll(/([A-Za-z_][A-Za-z0-9_]*)|\[(\d+)\]/g)) {
    steps.push(m[1] !== undefined ? { key: m[1] } : { index: Number(m[2]) });
  }
  const forbidden = steps.find((s): s is { key: string } => "key" in s && FORBIDDEN_PATH_KEYS.includes(s.key));
  if (forbidden) return { problem: `the path may not name "${forbidden.key}"` };
  const first = steps[0];
  if (first && "key" in first && first.key === "document") {
    return { problem: "the path may not start at document: the model's document key is page-only content and is never returned" };
  }
  return { steps };
}

/** A problem when a table is not a plain object (see the header). */
const prototypeProblem = (where: string, table: object): string | null => tableProtoProblem(where, table, "an entry");

/** Problems with one table on its own: shape, size, names and paths. Used
 *  for response.ts at build time and for responseData in a built
 *  release.json. `where` starts each message. */
export function responseDataProblems(where: string, table: unknown): string[] {
  if (!isObject(table)) return [`${where} must be an object of names to paths`];
  const proto = prototypeProblem(where, table);
  if (proto !== null) return [proto];
  const entries = Object.entries(table);
  const out: string[] = [];
  if (entries.length === 0) out.push(`${where} must not be empty (leave it out when nothing is returned)`);
  if (entries.length > MAX_RESPONSE_DATA) out.push(`${where} has ${entries.length} entries; at most ${MAX_RESPONSE_DATA} are allowed`);
  for (const [name, path] of entries) {
    const at = `${where} "${name}"`;
    if (!RESPONSE_DATA_NAME.test(name)) out.push(`${at}: the name must match ${RESPONSE_DATA_NAME.source}`);
    const parsed = parsePath(path);
    if ("problem" in parsed) out.push(`${at}: ${parsed.problem}`);
  }
  return out;
}

/** Problems with responseData in a built release.json or contract.json:
 *  the rules above and the keys in sorted order (the kit writes them
 *  sorted, so the release ID is stable). */
export function writtenResponseDataProblems(where: string, table: unknown): string[] {
  const out = responseDataProblems(where, table);
  if (isObject(table)) {
    const keys = Object.keys(table);
    if (keys.join("\u0000") !== [...keys].sort().join("\u0000")) out.push(`${where} keys must be in sorted order`);
  }
  return out;
}

/** Walks a path through a model with own properties only, as the portal
 *  does. Returns null when it resolves, else where it stops. */
export function unresolvedAt(model: unknown, steps: readonly PathStep[]): string | null {
  let here: unknown = model;
  let walked = "";
  for (const step of steps) {
    if ("key" in step) {
      if (!isObject(here)) return `${walked || "the model"} is not an object, so it has no key "${step.key}"`;
      if (!Object.hasOwn(here, step.key)) return `${walked || "the model"} has no key "${step.key}"`;
      here = here[step.key];
      walked = walked ? `${walked}.${step.key}` : step.key;
    } else {
      if (!Array.isArray(here)) return `${walked} is not a list, so it has no item [${step.index}]`;
      if (!Object.hasOwn(here, step.index)) return `${walked} has no item [${step.index}] (it has ${here.length})`;
      here = here[step.index];
      walked = `${walked}[${step.index}]`;
    }
  }
  return null;
}

/** Problems when a path does not resolve in the model of a saved case:
 *  every path must resolve in every one, or the portal answers 500 for
 *  that request. */
export function savedCaseModelProblems(where: string, table: ResponseDataTable, models: readonly { name: string; model: unknown }[]): string[] {
  const out: string[] = [];
  for (const [name, path] of Object.entries(table)) {
    const parsed = parsePath(path);
    if ("problem" in parsed) continue;
    for (const { name: caseName, model } of models) {
      const stop = unresolvedAt(model, parsed.steps);
      if (stop !== null) out.push(`${where} "${name}": the path "${path}" does not resolve in saved case ${caseName}: ${stop}`);
    }
  }
  return out;
}

/** The table with its keys sorted, as it is written. */
export const sortedResponseData = (table: Readonly<Record<string, string>>): ResponseDataTable =>
  Object.fromEntries(Object.keys(table).sort().map((k) => [k, table[k]!]));

/** response.ts's responseData checked and turned into the table to write
 *  on every operation, or {} when empty. `models` are the saved cases'
 *  models (built the way the build already builds them); a non-empty table
 *  needs at least one, since its paths can only be checked against them. */
export function responseDataFor(
  product: AnyProductDefinition,
  raw: unknown,
  models: readonly { name: string; model: unknown }[],
  /** The products folder, for messages (src/layout.ts). */
  productsFolder = DEFAULT_PRODUCTS_FOLDER,
): { table: ResponseDataTable; problems: string[] } {
  const where = `${productsFolder}/${product.productKey}/response.ts: responseData`;
  if (!isObject(raw)) return { table: {}, problems: [`${where} must be an object of names to paths`] };
  const proto = prototypeProblem(where, raw);
  if (proto !== null) return { table: {}, problems: [proto] };
  if (Object.keys(raw).length === 0) return { table: {}, problems: [] };
  const problems = responseDataProblems(where, raw);
  if (problems.length === 0) {
    if (models.length === 0) problems.push(`${where}: the product has no saved cases, so the paths cannot be checked; add a saved case first`);
    else problems.push(...savedCaseModelProblems(where, raw as ResponseDataTable, models));
  }
  return { table: problems.length ? {} : sortedResponseData(raw as ResponseDataTable), problems };
}
