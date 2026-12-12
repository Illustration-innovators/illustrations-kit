/* Renaming Coherent's outputs in the JSON answer: a product's optional
   response.ts and the outputNames it puts in release.json and
   contract.json.

   The portal returns Coherent's outputs to a JSON caller as Coherent sent
   them. A product may rename some of them, for that answer only, with a
   table in products/<key>/response.ts:

     export const outputNames = { "Ledger": "ledger", "Ledger.CV": "contractValue" };

   Runtime contract 1: one table, Record<string, string>. Runtime contract
   2: one table per service, Record<serviceName, Record<string, string>>,
   services without renames left out. An empty table ({}), or no file,
   means no renames and writes nothing, so the release stays the same.

   A table renames only. It never leaves an output out or changes a value.
   A value the release calculates is built in the model (data.ts) and
   returned only when response.ts lists it in its other table,
   responseData (src/response-data.ts). response.ts exports those two
   tables and nothing else. It is data read at build time: it is never
   bundled into logic.mjs, and the build refuses a logic.mjs that reaches
   it (src/release.ts, bundleLogic).

   The rules (docs/FORMAT.md, "Renaming outputs"; the portal checks the
   same ones when it reads a release):
   - response.ts exports outputNames, responseData or both, and nothing
     else; outputNames is a plain object (an object literal with a
     "__proto__" key whose value is an object sets its prototype instead of
     naming an output, and would read as an empty table; with a text value
     the line is ignored, so never use "__proto__" as a key);
   - a key is <Output> or <Output>.<Column>: <Output> a declared output of
     that workbook, <Column> everything after the first dot, not empty. A
     column key always uses Coherent's output name, also when that output
     is renamed in the same table;
   - a new name matches OUTPUT_NAME and differs from the name it replaces;
   - new output names are unique and may not equal a declared output that
     is not itself renamed; new column names are unique within one output
     and may not equal a column the same table renames in that output (no
     swaps or chains of columns: the portal refuses a row that already
     has the new name, so such a table could only fail);
   - 1 to 200 entries in each table written;
   - written next to "workbook" (on each operation for schemaVersion 1, on
     the service for schemaVersion 2), keys sorted, never empty.

   At request time the portal returns every output Coherent sent and
   refuses the request (500) when a new output name is an output in
   Coherent's answer that the table does not itself rename, or a new
   column name is already a key in a row. The kit has only the saved cases
   of Coherent's real answers, so it checks against those at build time: a
   renamed column must be in the rows of that output in at least one saved
   case; a new column name must not be another column the saved cases show
   for that output; and a new output name must not be another output the
   saved cases show that the table does not rename. These catch a table
   that could only fail, but only for what the saved cases hold: a product
   with a table must keep Coherent's full outputs in its saved cases,
   untrimmed. The build warns (savedCaseWarnings) when no saved case holds
   any output beyond the declared ones. */

import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { listCases, loadCase, loadCase2 } from "./fixtures.ts";
import { own, runOrderOf, runtimeContractOf } from "./runs.ts";
import type { AnyProductDefinition, ProductDefinition, ProductDefinition2 } from "./types.ts";
import { isObject } from "./json.ts";

/** The product file that holds the table. */
export const RESPONSE_FILE = "response.ts";

/** A new name: a letter, then letters, digits or underscores, 64 at most. */
export const OUTPUT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** Entries in one written table. */
export const MAX_OUTPUT_NAMES = 200;

/** One workbook's renames: key ("Ledger" or "Ledger.CV") to new name. */
export type OutputNameTable = Record<string, string>;

/** The tables to write, by operation (contract 1) or service (contract 2).
 *  Only non-empty tables, keys sorted. */
export type OutputNamesByWorkbook = Record<string, OutputNameTable>;

/** The table with its keys sorted, as it is written. */
export const sortedTable = (table: Readonly<Record<string, string>>): OutputNameTable =>
  Object.fromEntries(Object.keys(table).sort().map((k) => [k, table[k]!]));

/** The exports response.ts may have: this file's rename table and the
 *  returned-values table (src/response-data.ts). */
export const RESPONSE_EXPORTS = ["outputNames", "responseData"] as const;

/** Reads both tables from products/<key>/response.ts. No file, or a table
 *  the file does not export: {}. A file that exports neither is refused,
 *  and so is any other export, so a misspelt export cannot silently mean
 *  "nothing": the file holds the two tables and nothing else. */
export async function loadResponseExports(productDir: string): Promise<{ outputNames: unknown; responseData: unknown }> {
  const file = join(productDir, RESPONSE_FILE);
  if (!existsSync(file)) return { outputNames: {}, responseData: {} };
  const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  const names = Object.keys(mod).sort();
  const others = names.filter((n) => !(RESPONSE_EXPORTS as readonly string[]).includes(n));
  if (others.length) {
    throw new Error(
      `${RESPONSE_FILE} must export only outputNames and responseData; it also exports ${others.join(", ")}. A returned value is built in the model (data.ts) and listed in responseData`,
    );
  }
  if (names.length === 0) throw new Error(`${RESPONSE_FILE} must export outputNames, responseData or both ({} for none)`);
  return {
    outputNames: Object.hasOwn(mod, "outputNames") ? mod.outputNames : {},
    responseData: Object.hasOwn(mod, "responseData") ? mod.responseData : {},
  };
}

/** Reads outputNames from products/<key>/response.ts (loadResponseExports). */
export async function loadOutputNames(productDir: string): Promise<unknown> {
  return (await loadResponseExports(productDir)).outputNames;
}

/** A problem when a table is not a plain object: an object literal written
 *  with a "__proto__" key whose value is an object gets that value as its
 *  prototype, not as an entry, and the table would silently read as empty.
 *  (With a text value JavaScript ignores the line, so no check can see it.)
 *  `what` names one entry in the message: "an output" for outputNames,
 *  "an entry" for responseData (src/response-data.ts). */
export function prototypeProblem(where: string, table: object, what = "an output"): string | null {
  const proto = Object.getPrototypeOf(table);
  return proto === Object.prototype || proto === null
    ? null
    : `${where} must be a plain object: a "__proto__" key in an object literal sets the object's prototype instead of naming ${what}, so the table would read as empty`;
}

/** The output and column a key names: "Ledger.CV" -> Ledger, CV. */
export function splitKey(key: string): { output: string; column: string | null } {
  const dot = key.indexOf(".");
  return dot < 0 ? { output: key, column: null } : { output: key.slice(0, dot), column: key.slice(dot + 1) };
}

/** Problems with one table on its own: shape, size, key form, declared
 *  outputs, the new names' form, and the uniqueness rules. Used for
 *  response.ts at build time and for outputNames in a built release.json.
 *  `where` starts each message. */
export function tableProblems(where: string, table: unknown, declaredOutputs: readonly string[]): string[] {
  if (!isObject(table)) return [`${where} must be an object of names`];
  const proto = prototypeProblem(where, table);
  if (proto !== null) return [proto];
  const entries = Object.entries(table);
  const out: string[] = [];
  if (entries.length === 0) out.push(`${where} must not be empty (leave it out when nothing is renamed)`);
  if (entries.length > MAX_OUTPUT_NAMES) out.push(`${where} has ${entries.length} entries; at most ${MAX_OUTPUT_NAMES} are allowed`);
  const declared = new Set(declaredOutputs);
  const renamedOutputs = new Set(entries.map(([k]) => k).filter((k) => !k.includes(".")));
  // The columns the table renames, by output.
  const renamedColumns = new Map<string, Set<string>>();
  for (const [k] of entries) {
    const { output, column } = splitKey(k);
    if (column === null || column === "") continue;
    const set = renamedColumns.get(output) ?? new Set<string>();
    renamedColumns.set(output, set);
    set.add(column);
  }
  const newOutputNames = new Map<string, string>();
  const newColumnNames = new Map<string, Map<string, string>>();
  for (const [key, value] of entries) {
    const at = `${where} "${key}"`;
    const { output, column } = splitKey(key);
    if (!declared.has(output)) {
      out.push(
        `${at}: "${output}" is not a declared output of this workbook (${declaredOutputs.join(", ")})` +
          (column === null ? "" : "; a column key starts with Coherent's output name, also when that output is renamed"),
      );
    }
    if (column === "") out.push(`${at}: the column after the dot is empty`);
    if (typeof value !== "string" || !OUTPUT_NAME.test(value)) {
      out.push(`${at}: the new name ${JSON.stringify(value)} must match ${OUTPUT_NAME.source}`);
      continue;
    }
    if (value === (column ?? output)) out.push(`${at}: the new name is the same as the name it replaces`);
    if (column === null) {
      const earlier = newOutputNames.get(value);
      if (earlier !== undefined) out.push(`${at}: the new name "${value}" is also given to "${earlier}"`);
      else newOutputNames.set(value, key);
      if (declared.has(value) && !renamedOutputs.has(value)) out.push(`${at}: the new name "${value}" is a declared output that is not renamed`);
    } else if (column !== "") {
      const names = newColumnNames.get(output) ?? new Map<string, string>();
      newColumnNames.set(output, names);
      const earlier = names.get(value);
      if (earlier !== undefined) out.push(`${at}: the new column name "${value}" is also given to "${earlier}"`);
      else names.set(value, key);
      if (value !== column && renamedColumns.get(output)?.has(value)) {
        out.push(`${at}: the new column name "${value}" is a column this table also renames in ${output}; the portal refuses a row that already has the new name, so columns cannot swap or chain names`);
      }
    }
  }
  return out;
}

/** Problems with a table against what the saved cases show: each case's
 *  outputs object for this workbook. See the header. */
export function savedCaseProblems(where: string, table: OutputNameTable, caseOutputs: readonly unknown[]): string[] {
  const renamedOutputs = new Set(Object.keys(table).filter((k) => !k.includes(".")));
  const outputsSeen = new Set<string>();
  const columnsSeen = new Map<string, Set<string>>();
  for (const outputs of caseOutputs) {
    if (!isObject(outputs)) continue;
    for (const [name, value] of Object.entries(outputs)) {
      outputsSeen.add(name);
      if (!Array.isArray(value)) continue;
      const columns = columnsSeen.get(name) ?? new Set<string>();
      columnsSeen.set(name, columns);
      for (const row of value) if (isObject(row)) for (const k of Object.keys(row)) columns.add(k);
    }
  }
  const out: string[] = [];
  for (const [key, value] of Object.entries(table)) {
    const at = `${where} "${key}"`;
    const { output, column } = splitKey(key);
    const columns = columnsSeen.get(output) ?? new Set<string>();
    if (column === null) {
      if (outputsSeen.has(value) && !renamedOutputs.has(value)) {
        out.push(`${at}: the new name "${value}" is already an output in the saved cases' answers that the table does not rename`);
      }
      continue;
    }
    if (!columns.has(column)) out.push(`${at}: no saved case has a column "${column}" in the rows of ${output}`);
    if (columns.has(value)) out.push(`${at}: the new column name "${value}" is already a column of ${output} in the saved cases`);
  }
  return out;
}

/** A warning when no saved case holds an output beyond the declared ones
 *  for this workbook: the saved cases look trimmed, and the checks above
 *  cannot see an undeclared output Coherent sends. Null otherwise. */
export function savedCaseWarning(where: string, declaredOutputs: readonly string[], caseOutputs: readonly unknown[]): string | null {
  const declared = new Set(declaredOutputs);
  const beyond = caseOutputs.some((outputs) => isObject(outputs) && Object.keys(outputs).some((name) => !declared.has(name)));
  if (beyond) return null;
  return (
    `${where}: no saved case holds an output beyond the declared ones (${declaredOutputs.join(", ")}). ` +
    "The portal returns every output Coherent sends and refuses a request whose answer already has a new name; the build can check the names only against what the saved cases hold. " +
    "Keep Coherent's full outputs in the saved cases, untrimmed (the kit's docs/WORKING.md, \"Add or replace a saved case\")."
  );
}

/** response.ts's outputNames checked and turned into the tables to write,
 *  by operation (contract 1: the one table applies to each operation's
 *  workbook) or by service (contract 2). Saved cases are read from
 *  productDir. Problems name the product, the key and the rule. */
export function outputNamesFor(
  product: AnyProductDefinition,
  raw: unknown,
  productDir: string,
): { tables: OutputNamesByWorkbook; problems: string[]; warnings: string[] } {
  // The products folder is the one productDir is in (src/layout.ts).
  const file = `${basename(dirname(resolve(productDir)))}/${product.productKey}/${RESPONSE_FILE}`;
  if (!isObject(raw)) return { tables: {}, problems: [`${file}: outputNames must be an object`], warnings: [] };
  const proto = prototypeProblem(`${file}: outputNames`, raw);
  if (proto !== null) return { tables: {}, problems: [proto], warnings: [] };
  if (Object.keys(raw).length === 0) return { tables: {}, problems: [], warnings: [] };
  const cases = listCases(productDir);
  const tables: OutputNamesByWorkbook = {};
  const problems: string[] = [];
  const warnings: string[] = [];

  if (runtimeContractOf(product) === 1) {
    const p = product as ProductDefinition;
    const caseOutputs = cases.map((name) => loadCase(productDir, name).outputs);
    for (const [operation, op] of Object.entries(p.operations)) {
      const where = `${file}: outputNames${Object.keys(p.operations).length > 1 ? ` (operation ${operation})` : ""}`;
      const found = tableProblems(where, raw, op.workbook.outputs);
      if (found.length === 0) found.push(...savedCaseProblems(where, raw as OutputNameTable, caseOutputs));
      problems.push(...found);
      const warning = savedCaseWarning(where, op.workbook.outputs, caseOutputs);
      if (warning !== null) warnings.push(warning);
      tables[operation] = sortedTable(raw as OutputNameTable);
    }
    return { tables: problems.length ? {} : tables, problems, warnings };
  }

  const p = product as ProductDefinition2;
  for (const [service, table] of Object.entries(raw)) {
    const where = `${file}: outputNames.${service}`;
    const declared = own(p.services, service);
    if (!declared) {
      problems.push(`${where}: "${service}" is not a declared service (${Object.keys(p.services).join(", ")}); a contract 2 table is keyed by service`);
      continue;
    }
    const found = tableProblems(where, table, declared.workbook.outputs);
    if (found.length === 0) {
      // Every saved answer of every run of this service.
      const caseOutputs: unknown[] = [];
      for (const op of Object.values(p.operations)) {
        const runs = runOrderOf(op.runs);
        const ofService = runs.filter((run) => op.runs[run]!.service === service);
        if (ofService.length === 0) continue;
        for (const name of cases) {
          const c = loadCase2(productDir, name, runs);
          for (const run of ofService) caseOutputs.push(own(c.answers, run)?.outputs);
        }
      }
      found.push(...savedCaseProblems(where, table as OutputNameTable, caseOutputs));
      const warning = savedCaseWarning(where, declared.workbook.outputs, caseOutputs);
      if (warning !== null) warnings.push(warning);
    }
    problems.push(...found);
    tables[service] = sortedTable(table as OutputNameTable);
  }
  return { tables: problems.length ? {} : tables, problems, warnings };
}

/** Problems with outputNames in a built release.json or contract.json: the
 *  table rules above and the keys in sorted order (the kit writes them
 *  sorted, so the release ID is stable). */
export function writtenTableProblems(where: string, table: unknown, declaredOutputs: readonly string[]): string[] {
  const out = tableProblems(where, table, declaredOutputs);
  if (isObject(table)) {
    const keys = Object.keys(table);
    if (keys.join("\u0000") !== [...keys].sort().join("\u0000")) out.push(`${where} keys must be in sorted order`);
  }
  return out;
}
