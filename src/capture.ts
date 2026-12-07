/* Capturing saved cases from Coherent Spark.

   `npx --no-install illustrations capture <productKey>` sends each saved case's request
   again and replaces its answer in fixtures/<case>.json; with
   `--new <folder>` it captures each <case>.request.json in that folder as a
   new saved case instead (it never replaces one that exists). Then it
   approves the product's models and page text, as approve-fixtures
   and approve-pages do, so the diff is ready to read.

   How a case is captured: the product's own prepare (from its TypeScript
   source, with fixtures/context.json's preparedOn) makes the workbook
   inputs, one set for a runtime contract 1 product or one per run for
   runtime contract 2, and each set is sent to the product's Spark service.
   The fixture keeps the request, and for each call the inputs sent (contract
   2), Spark's response_data.outputs unchanged, and from response_meta the
   version, version_id and compiler_version (docs/WORKING.md, "Add or
   replace a saved case").

   Where to send, and the key, are local settings, never in the repository:
   environment variables, or the same names in a .env file at the
   repository root (git ignores .env; a variable already set in the
   terminal wins):
     SPARK_API_KEY          the key
     SPARK_TENANT           the Spark tenant
     SPARK_URL_<PRODUCT>    the service's execute URL, the product key in
                            capitals with _ for - (SPARK_URL_FIXED_ANNUITY)
     SPARK_URL_<PRODUCT>_<SERVICE>   for a runtime contract 2 product with
                            more than one service (SPARK_URL_X_RATES); with
                            one service SPARK_URL_<PRODUCT> is enough
   The key is sent only to those URLs, in the header SPARK_KEY_HEADER names
   (x-synthetic-key when not set), and is never printed or written. */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixturesDir, listCases, loadPreparedOn } from "./fixtures.ts";
import { isObject } from "./json.ts";
import { own, runtimeContractOf } from "./runs.ts";
import { fixtureOperation, loadProduct, loadSourceLogic, productDirFor } from "./release.ts";
import type { AnyProductDefinition, ProductDefinition2 } from "./types.ts";

export interface SparkConfig {
  tenant: string;
  /** Contract 1: the service's execute URL. */
  url?: string;
  /** Contract 2: each declared service's execute URL. */
  services?: Record<string, string>;
}

export interface SparkAnswer {
  outputs: unknown;
  responseMeta: { version: unknown; version_id: unknown; compiler_version: unknown };
  /** Spark's errors and warnings, for the report only (not saved). */
  notes: string[];
}

/** Sends one set of inputs to one Spark service. */
export type SparkCall = (url: string, inputs: Record<string, unknown>) => Promise<SparkAnswer>;

/** Reads .env at the repository root into the environment, if there is
 *  one. A variable already set in the terminal is kept. */
export function loadLocalEnv(repoRoot: string): void {
  const path = join(repoRoot, ".env");
  if (existsSync(path)) process.loadEnvFile(path);
}

const envName = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();

/** Where to send a product's cases, from the environment. */
export function readSparkConfig(product: AnyProductDefinition, env: Record<string, string | undefined> = process.env): SparkConfig {
  const isUrl = (v: unknown): v is string => typeof v === "string" && /^https:\/\/\S+\/execute$/.test(v);
  const tenant = env.SPARK_TENANT;
  if (!tenant) throw new Error("SPARK_TENANT is not set: the Spark tenant, in the terminal or in .env at the repository root");
  const base = `SPARK_URL_${envName(product.productKey)}`;
  const need = (name: string): string => {
    const v = env[name];
    if (!isUrl(v)) throw new Error(`${name} is not set to the service's https execute URL (Spark: the service, API Tester, Integration), in the terminal or in .env at the repository root`);
    return v;
  };
  if (runtimeContractOf(product) === 2) {
    const names = Object.keys((product as ProductDefinition2).services);
    if (names.length === 1) return { tenant, services: { [names[0]!]: need(env[`${base}_${envName(names[0]!)}`] ? `${base}_${envName(names[0]!)}` : base) } };
    return { tenant, services: Object.fromEntries(names.map((n) => [n, need(`${base}_${envName(n)}`)])) };
  }
  return { tenant, url: need(base) };
}

/** The key, from the environment (after loadLocalEnv). */
export function sparkKey(env: Record<string, string | undefined> = process.env): string {
  const key = env.SPARK_API_KEY;
  if (!key) {
    throw new Error('No Spark API key. Set it for this terminal ($env:SPARK_API_KEY = "<key>" in PowerShell, export SPARK_API_KEY=<key> in bash), or put the line SPARK_API_KEY=<key> in a .env file at the repository root (git ignores it).');
  }
  return key;
}

/** The real call: Spark's v3 execute API. */
export function sparkFetch(tenant: string, key: string, header = process.env.SPARK_KEY_HEADER || "x-synthetic-key"): SparkCall {
  return async (url, inputs) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-tenant-name": tenant, [header]: key },
      body: JSON.stringify({ request_data: { inputs }, request_meta: {} }),
    });
    const text = await res.text();
    let body: Record<string, any>;
    try {
      body = JSON.parse(text) as Record<string, any>;
    } catch {
      throw new Error(`Spark answered HTTP ${res.status}, not JSON: ${text.slice(0, 300)}`);
    }
    if (!res.ok || !isObject(body.response_data) || !("outputs" in body.response_data)) {
      throw new Error(`Spark answered HTTP ${res.status}: ${JSON.stringify(body.error ?? body.response_data?.errors ?? body).slice(0, 500)}`);
    }
    const notes: string[] = [];
    for (const kind of ["errors", "warnings"] as const) {
      const list = body.response_data[kind];
      if (Array.isArray(list) ? list.length : list) notes.push(`${kind}: ${JSON.stringify(list).slice(0, 500)}`);
    }
    const meta = isObject(body.response_meta) ? body.response_meta : {};
    return { outputs: body.response_data.outputs, responseMeta: { version: meta.version, version_id: meta.version_id, compiler_version: meta.compiler_version }, notes };
  };
}

export interface CaptureSource {
  name: string;
  request: unknown;
}

/** Each saved case's own request, or only the named ones. */
export function savedCaseSources(productDir: string, only?: string[]): CaptureSource[] {
  const names = listCases(productDir);
  for (const n of only ?? []) if (!names.includes(n)) throw new Error(`There is no saved case ${n} (fixtures/${n}.json)`);
  return names
    .filter((n) => !only?.length || only.includes(n))
    .map((name) => ({ name, request: (JSON.parse(readFileSync(join(fixturesDir(productDir), `${name}.json`), "utf8")) as { request: unknown }).request }));
}

/** Each <case>.request.json in a folder, as a new case; refuses names already saved. */
export function newCaseSources(productDir: string, folder: string): CaptureSource[] {
  const files = readdirSync(folder).filter((f) => f.endsWith(".request.json")).sort();
  if (!files.length) throw new Error(`${folder} has no <case>.request.json files`);
  return files.map((f) => {
    const name = f.slice(0, -".request.json".length);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw new Error(`${f}: a case name is lower-case words joined by hyphens`);
    if (existsSync(join(fixturesDir(productDir), `${name}.json`))) throw new Error(`fixtures/${name}.json already exists; recapture it without --new`);
    return { name, request: JSON.parse(readFileSync(join(folder, f), "utf8")) as unknown };
  });
}

export interface Captured {
  name: string;
  fixture: Record<string, unknown>;
  notes: string[];
}

/** Captures each source: prepare, then one Spark call per set of inputs. */
export async function captureCases(args: {
  productDir: string;
  product: AnyProductDefinition;
  logic: { operations: Record<string, { prepare: (request: unknown, context: any) => any }> };
  config: SparkConfig;
  sources: CaptureSource[];
  call: SparkCall;
  log?: (line: string) => void;
}): Promise<Captured[]> {
  const { product, config, call } = args;
  const log = args.log ?? (() => {});
  const operation = fixtureOperation(product);
  const op = own(args.logic.operations, operation);
  if (!op) throw new Error(`The logic has no operation "${operation}"`);
  const preparedOn = loadPreparedOn(args.productDir);
  const contract = runtimeContractOf(product);
  const captured: Captured[] = [];
  for (const { name, request } of args.sources) {
    const prepared = op.prepare(request, contract === 2 ? { preparedOn } : { preparedOn, workbookVersion: null });
    if (!prepared.ok) {
      throw new Error(`Case ${name}: prepare refused the request: ${(prepared.problems as { field: string; message: string }[]).map((p) => `${p.field}: ${p.message}`).join("; ")}`);
    }
    const notes: string[] = [];
    if (contract === 2) {
      const runs = own((product as ProductDefinition2).operations, operation)!.runs;
      const answers: Record<string, unknown> = {};
      for (const [run, { inputs }] of Object.entries(prepared.runs as Record<string, { inputs: Record<string, unknown> }>)) {
        const service = own(runs, run)?.service;
        if (!service) throw new Error(`Case ${name}: prepare returned run ${run}, which is not declared`);
        log(`${name}: run ${run}`);
        const a = await call(config.services![service]!, inputs);
        notes.push(...a.notes.map((n) => `${run} ${n}`));
        answers[run] = { inputs, outputs: a.outputs, responseMeta: a.responseMeta };
      }
      captured.push({ name, fixture: { request, answers }, notes });
    } else {
      log(name);
      const a = await call(config.url!, prepared.inputs as Record<string, unknown>);
      notes.push(...a.notes);
      captured.push({ name, fixture: { request, outputs: a.outputs, responseMeta: a.responseMeta }, notes });
    }
  }
  return captured;
}

export function writeCaptured(productDir: string, captured: Captured[]): void {
  for (const c of captured) writeFileSync(join(fixturesDir(productDir), `${c.name}.json`), JSON.stringify(c.fixture, null, 2) + "\n");
}

/** The capture command for one product. Writes nothing unless every case was captured. */
export async function captureCommand(repoRoot: string, productKey: string, opts: { newFolder?: string; only?: string[] }): Promise<string[]> {
  const productDir = productDirFor(repoRoot, productKey);
  const product = await loadProduct(repoRoot, productKey);
  loadLocalEnv(repoRoot);
  const config = readSparkConfig(product);
  const key = sparkKey();
  const logic = (await loadSourceLogic(repoRoot, productKey)) as unknown as Parameters<typeof captureCases>[0]["logic"];
  const sources = opts.newFolder ? newCaseSources(productDir, opts.newFolder) : savedCaseSources(productDir, opts.only);
  console.log(`${productKey}: capturing ${sources.length} case(s) from Spark`);
  const captured = await captureCases({ productDir, product, logic, config, sources, call: sparkFetch(config.tenant, key), log: (l) => console.log(`  ${l}`) });
  for (const c of captured) for (const n of c.notes) console.warn(`  ${c.name}: Spark ${n}`);
  writeCaptured(productDir, captured);
  const versions = new Set(captured.flatMap((c) => (c.fixture.answers ? Object.values(c.fixture.answers as Record<string, { responseMeta: { version: unknown } }>) : [c.fixture as { responseMeta: { version: unknown } }]).map((a) => String(a.responseMeta.version))));
  console.log(`${productKey}: wrote ${captured.length} saved case(s); workbook version ${[...versions].join(", ")}`);
  return captured.map((c) => c.name);
}
