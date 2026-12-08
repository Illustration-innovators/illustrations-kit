/* Capturing saved cases from Coherent, through the Illustrata portal.

   `npx --no-install illustrations capture <productKey>` sends each saved case's request
   again and replaces its answer in fixtures/<case>.json; with
   `--new <folder>` it captures each <case>.request.json in that folder as a
   new saved case instead (it never replaces one that exists). Then it
   approves the product's models and page text, as approve-fixtures
   and approve-pages do, so the diff is ready to read.

   How a case is captured: the product's own prepare (from its TypeScript
   source, with fixtures/context.json's preparedOn) makes the workbook
   inputs, one set for a runtime contract 1 product or one per run for
   runtime contract 2. Each set is sent to the Illustrata portal
   (POST /api/<product>/cv-outputs), which passes it to the product's Coherent
   workbook with the portal's own connection and returns what came back.
   The fixture keeps the request, and for each call the inputs sent (contract
   2), response_data.outputs unchanged, and from response_meta the version,
   version_id and compiler_version (docs/WORKING.md, "Add or replace a saved
   case").

   Where to send, and the key, are local settings, never in the repository:
   environment variables, or the same names in a .env file at the
   repository root (git ignores .env; a variable already set in the
   terminal wins):
     ILLUSTRATA_API_URL     the portal's API address
     ILLUSTRATA_API_KEY     an API key linked to the products
     ILLUSTRATA_PRODUCT_<PRODUCT>   the product's slug in the portal, the
                            product key in capitals with _ for -
                            (ILLUSTRATA_PRODUCT_FIXED_ANNUITY)
     ILLUSTRATA_PRODUCT_<PRODUCT>_<SERVICE>   optional: another portal
                            product to use for one service of a runtime
                            contract 2 product. Needed only with several
                            services, before the first release is connected
   The key is sent only to that address, and is never printed or written. */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixturesDir, listCases, loadPreparedOn } from "./fixtures.ts";
import { isObject } from "./json.ts";
import { own, runtimeContractOf } from "./runs.ts";
import { fixtureOperation, loadProduct, loadSourceLogic, productDirFor } from "./release.ts";
import type { AnyProductDefinition, ProductDefinition2 } from "./types.ts";

/** Where one set of workbook inputs goes. */
export interface PortalTarget {
  /** The product's slug in the portal. */
  slug: string;
  /** Which of the connected release's services, when it has several. */
  service?: string;
}

export interface PortalConfig {
  /** Contract 1: the product. */
  target?: PortalTarget;
  /** Contract 2: each declared service. */
  services?: Record<string, PortalTarget>;
}

export interface PortalAnswer {
  outputs: unknown;
  responseMeta: { version: unknown; version_id: unknown; compiler_version: unknown };
  /** Coherent's errors and warnings, for the report only (not saved). */
  notes: string[];
}

/** Sends one set of workbook inputs. */
export type PortalCall = (target: PortalTarget, inputs: Record<string, unknown>) => Promise<PortalAnswer>;

/** Reads .env at the repository root into the environment, if there is
 *  one. A variable already set in the terminal is kept. */
export function loadLocalEnv(repoRoot: string): void {
  const path = join(repoRoot, ".env");
  if (existsSync(path)) process.loadEnvFile(path);
}

const envName = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();

const HOW_TO_SET = "in the terminal or in .env at the repository root";

/** Where to send a product's cases, from the environment. */
export function readPortalConfig(product: AnyProductDefinition, env: Record<string, string | undefined> = process.env): PortalConfig {
  const base = `ILLUSTRATA_PRODUCT_${envName(product.productKey)}`;
  const slugOf = (name: string): string => {
    const v = env[name];
    if (!v || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v)) throw new Error(`${name} is not set to the product's slug in the Illustrata portal (lower-case words joined by hyphens), ${HOW_TO_SET}`);
    return v;
  };
  if (runtimeContractOf(product) !== 2) return { target: { slug: slugOf(base) } };
  const names = Object.keys((product as ProductDefinition2).services);
  return {
    services: Object.fromEntries(
      names.map((n): [string, PortalTarget] => {
        const own = `${base}_${envName(n)}`;
        if (env[own]) return [n, { slug: slugOf(own) }];
        return [n, names.length === 1 ? { slug: slugOf(base) } : { slug: slugOf(base), service: n }];
      }),
    ),
  };
}

/** The portal's address and the key, from the environment (after loadLocalEnv). */
export function readPortalAccess(env: Record<string, string | undefined> = process.env): { url: string; key: string } {
  const url = env.ILLUSTRATA_API_URL?.replace(/\/+$/, "");
  // Plain http only for a portal on this machine: the key travels with the call.
  if (!url || !/^(?:https:\/\/[^\s/?#@]+|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)$/.test(url)) {
    throw new Error(`ILLUSTRATA_API_URL is not set to the Illustrata portal's https API address, without a path, ${HOW_TO_SET}`);
  }
  const key = env.ILLUSTRATA_API_KEY;
  if (!key) throw new Error(`ILLUSTRATA_API_KEY is not set: an Illustrata API key linked to the product, ${HOW_TO_SET} (git ignores .env)`);
  return { url, key };
}

/** The real call: the portal's raw contract values route. */
export function portalFetch({ url, key }: { url: string; key: string }): PortalCall {
  return async ({ slug, service }, inputs) => {
    const path = `/api/${slug}/cv-outputs`;
    const res = await fetch(`${url}${path}${service ? `?service=${encodeURIComponent(service)}` : ""}`, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ inputs }),
    });
    const text = await res.text();
    let body: Record<string, any>;
    try {
      body = JSON.parse(text) as Record<string, any>;
    } catch {
      throw new Error(`The portal answered HTTP ${res.status} for ${path}, not JSON: ${text.slice(0, 300)}`);
    }
    if (!res.ok || !isObject(body.response_data) || !("outputs" in body.response_data)) {
      const why = typeof body.message === "string" ? `${body.message}${body.requestId ? ` (request ${body.requestId}, see the portal's request log)` : ""}` : JSON.stringify(body).slice(0, 500);
      throw new Error(`The portal answered HTTP ${res.status} for ${path}: ${why}`);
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

/** Captures each source: prepare, then one portal call per set of inputs. */
export async function captureCases(args: {
  productDir: string;
  product: AnyProductDefinition;
  logic: { operations: Record<string, { prepare: (request: unknown, context: any) => any }> };
  config: PortalConfig;
  sources: CaptureSource[];
  call: PortalCall;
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
      const a = await call(config.target!, prepared.inputs as Record<string, unknown>);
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
  const config = readPortalConfig(product);
  const access = readPortalAccess();
  const logic = (await loadSourceLogic(repoRoot, productKey)) as unknown as Parameters<typeof captureCases>[0]["logic"];
  const sources = opts.newFolder ? newCaseSources(productDir, opts.newFolder) : savedCaseSources(productDir, opts.only);
  console.log(`${productKey}: capturing ${sources.length} case(s) through ${access.url}`);
  const captured = await captureCases({ productDir, product, logic, config, sources, call: portalFetch(access), log: (l) => console.log(`  ${l}`) });
  for (const c of captured) for (const n of c.notes) console.warn(`  ${c.name}: Coherent ${n}`);
  writeCaptured(productDir, captured);
  const versions = new Set(captured.flatMap((c) => (c.fixture.answers ? Object.values(c.fixture.answers as Record<string, { responseMeta: { version: unknown } }>) : [c.fixture as { responseMeta: { version: unknown } }]).map((a) => String(a.responseMeta.version))));
  console.log(`${productKey}: wrote ${captured.length} saved case(s); workbook version ${[...versions].join(", ")}`);
  return captured.map((c) => c.name);
}
